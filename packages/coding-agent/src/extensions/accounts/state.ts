// Pool state shared across nycode processes: account cooldowns and per-session sticky pins in
// <agentDir>/multi-accounts-state.json, written under a lock file. Spec: docs/specs/0012-accounts.md
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";

/** cooldowns: account id -> epoch ms it is usable again; sticky: session id -> account and when it was pinned. */
export type PoolState = { cooldowns: Record<string, number>; sticky: Record<string, { id: string; at: number }> };

export const DEFAULT_COOLDOWN_MS = 15 * 60_000;
export const MAX_COOLDOWN_MS = 6 * 3_600_000;
const STICKY_TTL_MS = 7 * 86_400_000;
const LOCK_WAIT_MS = 2_000;
const LOCK_STALE_MS = 10_000;

export const statePath = (): string => join(getAgentDir(), "multi-accounts-state.json");

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The state without expired cooldowns and old pins; an absent or corrupt file is an empty state (it is only a cache). */
export function readState(path: string, now: number): PoolState {
	const state: PoolState = { cooldowns: {}, sticky: {} };
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf-8"));
	} catch {
		return state;
	}
	if (!isRecord(raw)) return state;
	if (isRecord(raw.cooldowns)) {
		for (const [id, until] of Object.entries(raw.cooldowns)) {
			if (!FORBIDDEN_KEYS.has(id) && typeof until === "number" && Number.isFinite(until) && until > now) {
				state.cooldowns[id] = until;
			}
		}
	}
	if (isRecord(raw.sticky)) {
		for (const [session, entry] of Object.entries(raw.sticky)) {
			if (
				!FORBIDDEN_KEYS.has(session) &&
				isRecord(entry) &&
				typeof entry.id === "string" &&
				typeof entry.at === "number" &&
				Number.isFinite(entry.at) &&
				now - entry.at < STICKY_TTL_MS
			) {
				state.sticky[session] = { id: entry.id, at: entry.at };
			}
		}
	}
	return state;
}

/** Read, change and write under `<path>.lock`, so two processes never drop each other's entries. A lock older than
 * LOCK_STALE_MS belongs to a dead writer and is taken over. */
export function updateState(path: string, change: (state: PoolState) => void, now: number): PoolState {
	mkdirSync(dirname(path), { recursive: true });
	const lock = `${path}.lock`;
	const deadline = Date.now() + LOCK_WAIT_MS;
	let fd: number | undefined;
	while (fd === undefined) {
		try {
			fd = openSync(lock, "wx");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				const stat = lstatSync(lock);
				if (stat.isSymbolicLink() || Date.now() - stat.mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
			} catch {
				// Lock disappeared concurrently; retry acquiring it.
			}
			if (Date.now() > deadline) throw new Error(`multi-accounts: ${lock} is held by another process`);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
		}
	}
	try {
		const state = readState(path, now);
		change(state);
		atomicWriteFileSync(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
		return state;
	} finally {
		closeSync(fd);
		try {
			unlinkSync(lock);
		} catch {
			// A writer stalled past LOCK_STALE_MS may lose its lock to another; state is advisory, never data.
		}
	}
}

/** Cooldown for `id` until `until`; a longer cooldown already set by another process wins. */
export const markCooldown = (path: string, id: string, until: number, now: number): void => {
	updateState(
		path,
		(s) => {
			s.cooldowns[id] = Math.max(s.cooldowns[id] ?? 0, until);
		},
		now,
	);
};

export const pin = (path: string, session: string, id: string, now: number): void => {
	updateState(
		path,
		(s) => {
			s.sticky[session] = { id, at: now };
		},
		now,
	);
};

const epochMs = (v: string | undefined): number | undefined => {
	const t = v?.trim();
	if (!t) return undefined;
	const ms = /^\d+(\.\d+)?$/.test(t) ? Number(t) * 1000 : Date.parse(t);
	return Number.isFinite(ms) ? ms : undefined;
};

/**
 * When an account that just failed is usable again (epoch ms), from the 429 headers, else the error text, else
 * DEFAULT_COOLDOWN_MS; never past MAX_COOLDOWN_MS. Header names as in the Core's auto-resume `limitReset`.
 */
export function resetAt(headers: Record<string, string> | undefined, text: string, now: number): number {
	const normalizedHeaders = headers
		? new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
		: undefined;
	const h = (k: string) => normalizedHeaders?.get(k.toLowerCase());
	const retryAfter = h("retry-after")?.trim();
	const rejected = ["5h", "7d", "7d_opus", "7d_sonnet"]
		.filter((w) => h(`anthropic-ratelimit-unified-${w}-status`) === "rejected")
		.map((w) => epochMs(h(`anthropic-ratelimit-unified-${w}-reset`)));
	const serverDelay = /Server requested (\d+)s retry delay/.exec(text);
	const inMinutes = /reset(?:s)? in (\d+) ?min/i.exec(text);
	const atUtc = /\(at (\d{1,2}):(\d{2}) UTC\)/i.exec(text);
	let clock: number | undefined;
	if (atUtc) {
		const hour = Number(atUtc[1]);
		const minute = Number(atUtc[2]);
		if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
			const d = new Date(now);
			d.setUTCHours(hour, minute, 0, 0);
			if (d.getTime() <= now) d.setTime(d.getTime() + 86_400_000);
			clock = d.getTime();
		}
	}
	const candidates = [
		Math.max(...rejected.filter((x): x is number => x !== undefined), -Infinity),
		epochMs(h("anthropic-ratelimit-unified-reset")),
		retryAfter && /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : epochMs(retryAfter),
		serverDelay ? now + Number(serverDelay[1]) * 1000 : undefined,
		inMinutes ? now + Number(inMinutes[1]) * 60_000 : undefined,
		clock,
	];
	const found = candidates.find((x) => x !== undefined && Number.isFinite(x) && x > now);
	return Math.min(found ?? now + DEFAULT_COOLDOWN_MS, now + MAX_COOLDOWN_MS);
}
