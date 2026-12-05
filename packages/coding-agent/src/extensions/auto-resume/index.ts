/**
 * Auto-resume: resumes the session by itself when the provider fails with a transient error AFTER Nycode's internal
 * retries are exhausted (settings retry.maxRetries=10, ~6 min). Reason: the 2026-11-13 503 incidents (Anthropic
 * outage) left sessions stopped mid-work, in the main session and in `subagent` children (NYCODE_SUBAGENT=1), so it
 * applies to both.
 *
 * Mechanism: `agent_before_settle` looks at the last assistant message; if it ended in a retryable error (not a context
 * overflow), it waits 30s/90s/3/5/10 min (abortable, with ±20% jitter) and returns an `auto-resume` `custom_message`
 * with `continue: true`. Limit: 5 consecutive attempts (counted by the `auto-resume` messages after the last reply
 * without error or user message); then it gives up with a warning. `harness.autoResume` (NYCODE_AUTO_RESUME wins)
 * switches it off. Fails open: any exception releases the session.
 *
 * What counts as transient or as an overflow is decided by @nycode/ai (isRetryableAssistantError, isContextOverflow).
 *
 * Account limit: the 429 "would exceed your account's rate limit" is not transient. `message_end` marks the error with
 * "quota exceeded" (a non-retryable pattern), so the 10 internal retries are not spent; the settle waits until the
 * reset (+1 min) and resumes by itself. The time comes from the 429 headers (`anthropic-ratelimit-unified-*reset`,
 * `retry-after`), else from the HUD cache (usage-cache.json, the same source as "resets in 41m"; it describes only the
 * `anthropic` account, so other providers such as anthropic2/anthropic3 skip it), else 15 min. At most
 * 3 waits in a row. Children (NYCODE_SUBAGENT) and sessions without UI (`-p`, `ctx.hasUI` false) fail fast (give_up,
 * warning on stderr); the main session with a UI waits.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AssistantMessage, isContextOverflow, isRetryableAssistantError } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext, SessionBoundaryDraft } from "../../core/extensions/types.ts";
import { resolveNycodeSettings } from "../../core/settings/settings-nycode.ts";
import { sanitizeInline } from "../../core/tools/renderers/format.ts";
import { userConfigDir } from "../_shared/settings/config-dir.ts";
import { barraOitavos } from "../transcript-rendering/motion/motion.ts";

export interface BranchMessage {
	role: string;
	stopReason?: string | undefined;
	errorMessage?: string | undefined;
	provider?: string | undefined;
}

export interface BranchEntry {
	type: string;
	message?: BranchMessage | undefined;
	customType?: string | undefined;
}

export interface DecideResumeOptions {
	now: number;
	// Widened with `| undefined`: callers forward `limitReset(...)` directly and readers check `=== undefined`.
	resetAt?: number | undefined;
	hasUI?: boolean | undefined;
}

export type Decision =
	| { action: "none" }
	| { action: "resume"; attempt: number; delayMs: number; message: string; kind?: "limit" }
	| { action: "give_up"; message: string };

// ~20 min beyond the ~6 min of internal retries: covers a long network/provider outage; a failure is not billed.
export const DELAYS_MS = [30_000, 90_000, 180_000, 300_000, 600_000] as const;
const MAX_ERR = 200;
const MAX_SET_TIMEOUT_MS = 2_147_483_647;

/** Whether an assistant message that ended in an error is a transient one worth resuming: the classifier of
 * @nycode/ai, with a context overflow (which resuming cannot fix) excluded first, as that function documents. */
function retryable(message: AssistantMessage): boolean {
	return !isContextOverflow(message) && isRetryableAssistantError(message);
}

const ACCOUNT_LIMIT = /exceed your account'?s rate limit|hit your (?:usage )?limit|usage limit (?:reached|exceeded)/i;
const LIMIT_MARK = "quota exceeded (account usage limit; auto-resume waits for the reset)";
export const LIMIT_WAITS = 3;
/** Invisible marker read by the core notices module (neutralBox): warning-background box like the model-lock notice. */
const WARNING_BOX_MARKER = "\u2063\u2063";
const LIMIT_MARGIN_MS = 60_000;
const LIMIT_UNKNOWN_MS = 15 * 60_000;
// The longest window is 7 days; a later reset is bogus and would overflow setTimeout (fires at once past ~24.8 days).
const LIMIT_MAX_AHEAD_MS = 8 * 86_400_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeErrorSnippet(error: string): string {
	return sanitizeInline(error).slice(0, MAX_ERR);
}

/** The account-limit error rewritten so the retry logic treats it as non-retryable; undefined for anything else. */
export function markLimit(error: string): string | undefined {
	return ACCOUNT_LIMIT.test(error) && !error.startsWith(LIMIT_MARK) ? `${LIMIT_MARK}: ${error}` : undefined;
}

const epochMs = (v: unknown): number | undefined => {
	if (typeof v === "number") return Number.isFinite(v) ? v * 1000 : undefined;
	if (typeof v !== "string" || !v.trim()) return undefined;
	const ms = /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) * 1000 : Date.parse(v);
	return Number.isFinite(ms) ? ms : undefined;
};

/** When the exhausted window resets (epoch ms): 429 headers first, then the HUD's usage cache; future times only. */
export function limitReset(headers: Record<string, string>, cache: unknown, now: number): number | undefined {
	const future = (xs: Array<number | undefined>) =>
		xs.filter((x): x is number => x !== undefined && x > now && x <= now + LIMIT_MAX_AHEAD_MS);
	const retryAfter = headers["retry-after"]?.trim() ?? "";
	const h = (k: string) => headers[`anthropic-ratelimit-unified-${k}`];
	const windows = ["5h", "7d", "7d_opus", "7d_sonnet"].map((w) => ({
		rejected: h(`${w}-status`) === "rejected",
		at: epochMs(h(`${w}-reset`)),
	}));
	const fromHeaders = [
		future([epochMs(h("reset"))])[0],
		Math.max(...future(windows.filter((w) => w.rejected).map((w) => w.at)), -Infinity),
		future([/^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter)])[0],
		Math.min(...future(windows.map((w) => w.at)), Infinity),
	].find((x) => x !== undefined && Number.isFinite(x));
	if (fromHeaders !== undefined) return fromHeaders;
	const rateLimits = isRecord(cache) && isRecord(cache.rate_limits) ? cache.rate_limits : undefined;
	if (!rateLimits) return undefined;
	const wins = Object.values(rateLimits).filter(isRecord);
	const full = future(
		wins
			.filter((w) => (typeof w.used_percentage === "number" ? w.used_percentage : 0) >= 95)
			.map((w) => epochMs(w.resets_at)),
	);
	if (full.length > 0) return Math.max(...full);
	const any = future(wins.map((w) => epochMs(w.resets_at)));
	return any.length > 0 ? Math.min(...any) : undefined;
}

/** Delay for display: minutes only when exact (90s stays `90s`, not `2 min`). */
export const delayText = (ms: number): string =>
	ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)}s`;

const clock = (ms: number) =>
	new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const LIMIT_CARD_SYMBOL = Symbol.for("nycode:cartao-limite");
const RETRY_CANCELLED_SYMBOL = Symbol.for("nycode:retry-cancelado");
const minutesRemaining = (ms: number) => Math.ceil(Math.max(0, ms) / 60_000);
type CardTheme = { fg: (color: string, text: string) => string; bold: (text: string) => string };

/**
 * Rendered by the notices module directly in the chat container (never in prompt history or model context).
 * Property names (`erro`, `hora`, `redesenhar`, `encerrado`, `linhas`) follow the `nycode:cartao-limite` contract.
 */
function createLimitCard(erro: string, start: number, delayMs: number, now: () => number) {
	const ascii = process.env.NYCODE_ASCII_ICONS === "1" || /^(?:dumb|linux)$/.test(process.env.TERM ?? "");
	const end = start + delayMs;
	const providerMatch = ACCOUNT_LIMIT.exec(erro.slice(LIMIT_MARK.length))?.[0];
	const progress = (t: number) => (delayMs <= 0 ? 1 : Math.max(0, Math.min(1, (t - start) / delayMs)));
	let signature = "";
	let finalState: { resumed: boolean; at: number } | undefined;
	return {
		erro,
		redesenhar: undefined as (() => void) | undefined,
		encerrado: () => finalState !== undefined,
		linhas(t: CardTheme) {
			const title = "Limite de uso da conta";
			const hint = "/model troca de modelo";
			if (finalState?.resumed)
				return [
					t.fg("success", t.bold(`${title} · retomou às ${clock(finalState.at)}`)),
					t.fg("dim", `esperou ${minutesRemaining(finalState.at - start)} min`),
				];
			if (finalState)
				return [
					t.fg("dim", `${title} · espera cancelada`),
					t.fg("dim", `${ascii ? "cima" : "↑"} traz o pedido de volta · ${hint}`),
				];
			const currentTime = now();
			const bar = barraOitavos(progress(currentTime), 6, {
				ascii,
				ok: (s) => t.fg("warning", s),
				resto: (s) => t.fg("borderMuted", s),
			});
			return [
				t.fg("warning", t.bold(title)),
				`${bar} retoma às ${clock(end)} · faltam ${minutesRemaining(end - currentTime)} min`,
				t.fg("dim", `esc cancela · ${hint}`),
				...(providerMatch ? [t.fg("dim", `provedor: ${providerMatch}`)] : []),
			];
		},
		hora: clock(start),
		atualizar() {
			if (finalState || !this.redesenhar) return;
			const t = now();
			const nextSignature = `${Math.round(progress(t) * (ascii ? 6 : 48))}/${minutesRemaining(end - t)}`;
			if (nextSignature === signature) return;
			signature = nextSignature;
			this.redesenhar();
		},
		terminar(resumed: boolean) {
			finalState = { resumed, at: now() };
			this.redesenhar?.();
			this.redesenhar = undefined;
		},
	};
}

function decideLimit(
	branch: readonly BranchEntry[],
	last: number,
	error: string,
	env: Record<string, string | undefined>,
	opts: DecideResumeOptions,
): Decision {
	if (env.NYCODE_SUBAGENT) return { action: "none" };
	const safeError = sanitizeErrorSnippet(error);
	// No UI (-p): nobody can see or cancel a long wait (gate #28: 600 s lost to a headless 429); end now.
	if (opts.hasUI === false)
		return {
			action: "give_up",
			message: `Auto-resume: account usage limit reached in a session without a UI; not waiting for the reset ("${safeError}").`,
		};
	let prior = 0;
	for (let i = last; i >= 0; i--) {
		const e = branch[i];
		if (!e) continue;
		if (e.type === "message" && e.message?.role === "assistant" && e.message.stopReason !== "error") break;
		if (e.type === "message" && e.message?.role === "user") break; // New user prompt resets the wait count.
		if (e.type === "custom_message" && e.customType === "auto-resume-limit") prior++;
	}
	if (prior >= LIMIT_WAITS)
		return {
			action: "give_up",
			message: `Retomada automática desistiu após ${prior} esperas pelo limite de uso da conta ("${safeError}").`,
		};
	const until = opts.resetAt === undefined ? opts.now + LIMIT_UNKNOWN_MS : opts.resetAt + LIMIT_MARGIN_MS;
	const delayMs = Math.max(1_000, until - opts.now);
	return {
		action: "resume",
		kind: "limit",
		attempt: prior + 1,
		delayMs,
		message:
			`Auto-resume after the account usage limit (wait ${prior + 1}/${LIMIT_WAITS}, resumed at ${clock(opts.now + delayMs)}${opts.resetAt === undefined ? ", reset time unknown" : ""}). ` +
			"Continue exactly where you stopped; do not repeat completed tool calls or side effects — check current state first if unsure.",
	};
}

export function decideResume(
	branch: readonly BranchEntry[],
	env: Record<string, string | undefined> = process.env,
	opts: DecideResumeOptions = { now: Date.now() },
): Decision {
	let last = -1;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry?.type === "message" && entry.message?.role === "assistant") {
			last = i;
			break;
		}
	}
	if (last < 0) return { action: "none" };
	const msg = branch[last]?.message;
	if (!msg) return { action: "none" };
	const error = String(msg.errorMessage ?? "");
	if (msg.stopReason === "error" && error.startsWith(LIMIT_MARK)) return decideLimit(branch, last, error, env, opts);
	if (!retryable(msg as AssistantMessage)) return { action: "none" };

	let prior = 0;
	for (let i = last; i >= 0; i--) {
		const e = branch[i];
		if (!e) continue;
		if (e.type === "message" && e.message?.role === "assistant" && e.message.stopReason !== "error") break;
		if (e.type === "message" && e.message?.role === "user") break; // New user prompt resets the attempt count.
		if (e.type === "custom_message" && e.customType === "auto-resume") prior++;
	}
	const delayMs = DELAYS_MS[prior];
	const safeError = sanitizeErrorSnippet(error);
	if (delayMs === undefined) {
		return {
			action: "give_up",
			message: `Retomada automática desistiu após ${prior} tentativas; o provedor continua falhando ("${safeError}").`,
		};
	}
	const attempt = prior + 1;
	return {
		action: "resume",
		attempt,
		delayMs,
		message:
			`Auto-resume ${attempt}/${DELAYS_MS.length}: the previous request failed with a transient provider error ("${safeError}"). ` +
			"Continue exactly where you stopped; do not repeat completed tool calls or side effects — check current state first if unsure.",
	};
}

/** Delay with ±20% jitter (rand in [0,1)): keeps N children that failed together from coming back at the same instant. */
export const jitter = (ms: number, rand: () => number = Math.random): number => Math.round(ms * (0.8 + 0.4 * rand()));

/** Waits `ms`; returns false if aborted first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	const clampedMs = Number.isFinite(ms) ? Math.max(0, Math.min(ms, MAX_SET_TIMEOUT_MS)) : 0;
	return new Promise((resolve) => {
		const done = (ok: boolean) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(ok);
		};
		const onAbort = () => done(false);
		const timer = setTimeout(() => done(true), clampedMs);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

// Esc and Ctrl+C (raw and Kitty protocol). Caps/Num lock change the Kitty modifier and do not match here;
// queued messages and send-now still wake the wait.
const CANCEL_KEY_RE = /^(?:\x1b|\x03|\x1b\[27(?:;1)?(?::[12])?u|\x1b\[99;5(?::[12])?u)$/;
const QUEUE_POLL_MS = 250;

type AutoResumeGlobal = typeof globalThis & { __piAutoResumeCancel?: () => void };

/**
 * Own abort signal for the settle wait. In `agent_before_settle` the agent run has ended so `ctx.signal` is undefined
 * and the core abort does not wake the wait. Wakes on: `ctx.signal`, Esc/Ctrl+C, queued user messages, and send-now
 * (`globalThis.__piAutoResumeCancel`).
 */
function createCancellableWait(
	ctx: Partial<ExtensionContext>,
	onTick?: () => void,
): { signal: AbortSignal; cancel: () => void; release: () => void } {
	const own = new AbortController();
	const cancel = () => own.abort();
	if (ctx.signal?.aborted) cancel();
	else ctx.signal?.addEventListener?.("abort", cancel, { once: true });
	let off: (() => void) | undefined;
	try {
		off = ctx.ui?.onTerminalInput?.((data: string) => {
			if (CANCEL_KEY_RE.test(data)) cancel();
			return undefined; // Forward the key to Nycode.
		});
	} catch {
		off = undefined; // Non-interactive UI.
	}
	const poll = setInterval(() => {
		try {
			if (ctx.hasPendingMessages?.()) cancel();
			else onTick?.();
		} catch {
			// Context closed: the timer will end the wait.
		}
	}, QUEUE_POLL_MS);
	const host = globalThis as AutoResumeGlobal;
	host.__piAutoResumeCancel = cancel;
	return {
		signal: own.signal,
		cancel,
		release() {
			clearInterval(poll);
			ctx.signal?.removeEventListener?.("abort", cancel);
			if (host.__piAutoResumeCancel === cancel) delete host.__piAutoResumeCancel;
			try {
				off?.();
			} catch {
				// Listener already detached.
			}
		},
	};
}

function readHudCache(): unknown {
	try {
		return JSON.parse(readFileSync(join(userConfigDir(), "plugins", "claude-hud", "usage-cache.json"), "utf8"));
	} catch {
		return undefined;
	}
}

export default function autoResumeExtension(
	nycode: ExtensionAPI,
	wait: typeof sleep = sleep,
	now: () => number = Date.now,
	rand: () => number = Math.random,
) {
	// Headers of the last 429: they carry the reset time; a later 200 does not clear them (the settle reads them),
	// a successful assistant reply does (the limit it described has passed).
	let limitHeaders: Record<string, string> = {};
	let cancelActiveWait: (() => void) | undefined;
	nycode.on("session_shutdown", () => cancelActiveWait?.());
	nycode.on("after_provider_response", (event) => {
		if (event?.status !== 429) return;
		limitHeaders = Object.fromEntries(
			Object.entries(event.headers ?? {})
				.filter((entry): entry is [string, string] => typeof entry[1] === "string")
				.map(([k, v]) => [k.toLowerCase(), v]),
		);
	});
	nycode.on("message_end", (event) => {
		const m = event?.message;
		// Headers only describe the account limit: drop them on a success or on any error that is not that limit.
		if (m?.role === "assistant" && (m.stopReason !== "error" || !ACCOUNT_LIMIT.test(String(m.errorMessage ?? ""))))
			limitHeaders = {};
		const marked =
			m?.role === "assistant" && m.stopReason === "error" ? markLimit(String(m.errorMessage ?? "")) : undefined;
		return marked ? { message: { ...m, errorMessage: marked } } : undefined;
	});
	nycode.on("agent_before_settle", async (event, ctx) => {
		try {
			if (!resolveNycodeSettings(nycode.getSettings(), process.env).harness.autoResume) return;
			const t = now();
			const branch = ctx.sessionManager.getBranch() as readonly BranchEntry[];
			const hasUI = Boolean(ctx.hasUI);
			let d = decideResume(branch, process.env, { now: t, hasUI });
			// The HUD cache (file read + parse) only matters for the wait on the account limit.
			if (d.action === "resume" && d.kind === "limit") {
				const provider = branch.findLast((e) => e.type === "message" && e.message?.role === "assistant")?.message
					?.provider;
				const cache = provider === "anthropic" ? readHudCache() : undefined;
				const resetAt = limitReset(limitHeaders, cache, t);
				d = decideResume(branch, process.env, { now: t, ...(resetAt !== undefined ? { resetAt } : {}), hasUI });
			}
			if (d.action === "none") return;
			if (d.action === "give_up") {
				if (ctx.ui?.notify) ctx.ui.notify(d.message, "warning");
				else process.stderr.write(`${d.message}\n`);
				return;
			}
			let card: ReturnType<typeof createLimitCard> | undefined;
			let showStatus = false;
			if (d.kind === "limit") {
				limitHeaders = {}; // After cancelling, the next 429 must supply fresh headers.
				const errorText = branch.findLast((e) => e.type === "message" && e.message?.role === "assistant")?.message
					?.errorMessage;
				card = createLimitCard(String(errorText ?? ""), t, d.delayMs, now);
				const at = clock(t + d.delayMs);
				const bridge = globalThis as Record<symbol, unknown>;
				bridge[LIMIT_CARD_SYMBOL] = card;
				try {
					ctx.ui?.notify?.(
						`${WARNING_BOX_MARKER}Limite de uso da conta atingido\na conversa retoma sozinha às ${at} · esc cancela`,
						"info",
					);
				} finally {
					delete bridge[LIMIT_CARD_SYMBOL];
				}
				showStatus = !card.redesenhar; // Without notices patch, keep legacy status indicator.
				if (showStatus)
					ctx.ui?.setStatus?.("auto-resume", `⏸ limite de uso da conta · retoma sozinho às ${at} · esc cancela`);
				else card.atualizar();
			} else {
				showStatus = true;
				ctx.ui?.setStatus?.(
					"auto-resume",
					`↻ nova tentativa em ${delayText(d.delayMs)} · ${d.attempt} de ${DELAYS_MS.length} · esc cancela`,
				);
			}
			let ok = false;
			const waitHandle = createCancellableWait(ctx, card ? () => card.atualizar() : undefined);
			cancelActiveWait = waitHandle.cancel;
			try {
				ok = await wait(d.kind === "limit" ? d.delayMs : jitter(d.delayMs, rand), waitHandle.signal);
			} finally {
				if (cancelActiveWait === waitHandle.cancel) cancelActiveWait = undefined;
				waitHandle.release();
				if (showStatus) ctx.ui?.setStatus?.("auto-resume", undefined);
				card?.terminar(ok);
			}
			if (!ok) {
				// Settle does not always mark Esc as aborted; suppress error notification after a cancelled wait.
				if (d.kind === "limit") (globalThis as Record<symbol, unknown>)[RETRY_CANCELLED_SYMBOL] = now();
				return;
			}
			const entries: SessionBoundaryDraft[] = [
				...event.entries,
				{
					type: "custom_message",
					customType: d.kind === "limit" ? "auto-resume-limit" : "auto-resume",
					content: d.message,
					display: showStatus,
				},
			];
			return { entries, continue: true };
		} catch {
			return; // fail open: never traps the session
		}
	});
}
