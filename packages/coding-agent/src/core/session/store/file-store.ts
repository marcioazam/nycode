/**
 * Local filesystem `SessionStore` implementation with JSONL transcripts and
 * atomic `.summary.json` sidecars for O(1) session listing.
 */

import * as crypto from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseSessionEntries } from "../entries/entry-parsing.ts";
import { foldSessionSummary } from "./summary.ts";
import type { SessionKey, SessionListItem, SessionStore, SessionStoreEntry, SessionSummaryRecord } from "./types.ts";

const JSONL_SUFFIX = ".jsonl";
const SUMMARY_SUFFIX = ".summary.json";
const SUBKEYS_SUFFIX = ".subkeys";

/**
 * Bijective, filesystem-safe key segment encoding.
 * Encodes `.` as `%2E` and `/` as `%2F` so path traversal (`..`, `/`, `\`) is impossible.
 */
function encodeSegment(segment: string): string {
	if (!segment) {
		throw new Error("SessionStore key segment must not be empty");
	}
	return encodeURIComponent(segment).replaceAll(".", "%2E");
}

function decodeSegment(encoded: string): string | undefined {
	try {
		return decodeURIComponent(encoded);
	} catch {
		return undefined;
	}
}

function isErrnoCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code;
}

function serializeJsonlEntries(entries: readonly SessionStoreEntry[]): string {
	let output = "";
	for (const entry of entries) {
		output += `${JSON.stringify(entry)}\n`;
	}
	return output;
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
	const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
	const payload = JSON.stringify(value);
	try {
		await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
		await rename(tmpPath, filePath);
	} catch (error) {
		await rm(tmpPath, { force: true }).catch(() => {});
		throw error;
	}
}

/** The sidecar is a derived cache read back from disk: a record of the wrong shape counts as absent. */
function isSummaryRecord(value: unknown): value is SessionSummaryRecord {
	if (typeof value !== "object" || value === null) return false;
	const { sessionId, projectKey, mtime, data } = value as Record<string, unknown>;
	if (typeof sessionId !== "string" || typeof projectKey !== "string") return false;
	if (typeof mtime !== "number" || !Number.isFinite(mtime)) return false;
	if (typeof data !== "object" || data === null) return false;
	const { cwd, firstMessage, messageCount, lastActivityMs } = data as Record<string, unknown>;
	return (
		typeof cwd === "string" &&
		typeof firstMessage === "string" &&
		typeof messageCount === "number" &&
		typeof lastActivityMs === "number"
	);
}

async function readSummarySidecar(filePath: string): Promise<SessionSummaryRecord | undefined> {
	try {
		const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
		return isSummaryRecord(parsed) ? parsed : undefined;
	} catch {
		// Missing, unreadable or corrupt: the sidecar is rebuilt from the transcript.
		return undefined;
	}
}

/** True when `filePath` is missing, empty or ends with a newline, so a new line can start at its end. */
async function endsOnLineBoundary(filePath: string): Promise<boolean> {
	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(filePath, "r");
	} catch (error) {
		if (isErrnoCode(error, "ENOENT")) return true;
		throw error;
	}
	try {
		const { size } = await handle.stat();
		if (size === 0) return true;
		const last = Buffer.alloc(1);
		await handle.read(last, 0, 1, size - 1);
		return last[0] === 0x0a;
	} finally {
		await handle.close();
	}
}

export interface LocalFileSessionStoreOptions {
	/** Root directory under which `<projectKey>/` directories are stored. */
	readonly baseDir: string;
}

export class LocalFileSessionStore implements Required<SessionStore> {
	private readonly baseDir: string;

	constructor(options: LocalFileSessionStoreOptions) {
		this.baseDir = options.baseDir;
	}

	private projectDir(projectKey: string): string {
		return join(this.baseDir, encodeSegment(projectKey));
	}

	private mainTranscriptPath(projectKey: string, sessionId: string): string {
		return join(this.projectDir(projectKey), `${encodeSegment(sessionId)}${JSONL_SUFFIX}`);
	}

	private summaryPath(projectKey: string, sessionId: string): string {
		return join(this.projectDir(projectKey), `${encodeSegment(sessionId)}${SUMMARY_SUFFIX}`);
	}

	private subkeysDir(projectKey: string, sessionId: string): string {
		return join(this.projectDir(projectKey), `${encodeSegment(sessionId)}${SUBKEYS_SUFFIX}`);
	}

	private subkeyTranscriptPath(projectKey: string, sessionId: string, subpath: string): string {
		return join(this.subkeysDir(projectKey, sessionId), `${encodeSegment(subpath)}${JSONL_SUFFIX}`);
	}

	async append(key: SessionKey, entries: readonly SessionStoreEntry[]): Promise<void> {
		if (entries.length === 0) {
			return;
		}
		const serialized = serializeJsonlEntries(entries);

		if (key.subpath !== undefined) {
			const dir = this.subkeysDir(key.projectKey, key.sessionId);
			await mkdir(dir, { recursive: true, mode: 0o700 });
			const filePath = this.subkeyTranscriptPath(key.projectKey, key.sessionId, key.subpath);
			await appendFile(filePath, (await endsOnLineBoundary(filePath)) ? serialized : `\n${serialized}`, {
				encoding: "utf8",
				mode: 0o600,
			});
			return;
		}

		const dir = this.projectDir(key.projectKey);
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const transcriptPath = this.mainTranscriptPath(key.projectKey, key.sessionId);
		// A crash can leave a torn last line without its newline; starting on a fresh line keeps it from swallowing this batch.
		const payload = (await endsOnLineBoundary(transcriptPath)) ? serialized : `\n${serialized}`;
		await appendFile(transcriptPath, payload, { encoding: "utf8", mode: 0o600 });

		// Use the transcript file's filesystem mtime so summary.mtime stays on the exact same clock as listSessions().
		const fileStats = await stat(transcriptPath);
		const mtimeMs = Math.floor(fileStats.mtimeMs);
		const sidecarPath = this.summaryPath(key.projectKey, key.sessionId);
		const prev = await readSummarySidecar(sidecarPath);
		const summaryMtime = Math.max(mtimeMs, prev?.mtime ?? 0);
		// No sidecar but entries before this batch: fold the whole transcript, or the summary would count only this batch.
		const foldEntries =
			prev === undefined && fileStats.size > Buffer.byteLength(payload)
				? ((await this.load(key)) ?? entries)
				: entries;
		const nextSummary = foldSessionSummary(prev, key, foldEntries, summaryMtime);
		await atomicWriteJson(sidecarPath, nextSummary);
	}

	async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
		const filePath =
			key.subpath !== undefined
				? this.subkeyTranscriptPath(key.projectKey, key.sessionId, key.subpath)
				: this.mainTranscriptPath(key.projectKey, key.sessionId);
		try {
			const raw = await readFile(filePath, "utf8");
			return parseSessionEntries(raw);
		} catch (error) {
			if (isErrnoCode(error, "ENOENT")) {
				return null;
			}
			throw error;
		}
	}

	async listSessions(projectKey: string): Promise<SessionListItem[]> {
		const dir = this.projectDir(projectKey);
		let names: string[];
		try {
			names = await readdir(dir);
		} catch (error) {
			if (isErrnoCode(error, "ENOENT")) {
				return [];
			}
			throw error;
		}

		const items: SessionListItem[] = [];
		for (const name of names) {
			if (!name.endsWith(JSONL_SUFFIX)) continue;
			const encodedId = name.slice(0, -JSONL_SUFFIX.length);
			const sessionId = decodeSegment(encodedId);
			if (!sessionId) continue;
			try {
				const fileStats = await stat(join(dir, name));
				items.push({ sessionId, mtime: Math.floor(fileStats.mtimeMs) });
			} catch (error) {
				if (isErrnoCode(error, "ENOENT")) continue;
				throw error;
			}
		}
		return items;
	}

	async listSessionSummaries(projectKey: string): Promise<SessionSummaryRecord[]> {
		const dir = this.projectDir(projectKey);
		let names: string[];
		try {
			names = await readdir(dir);
		} catch (error) {
			if (isErrnoCode(error, "ENOENT")) {
				return [];
			}
			throw error;
		}

		const summariesById = new Map<string, SessionSummaryRecord>();
		for (const name of names) {
			if (!name.endsWith(SUMMARY_SUFFIX)) continue;
			const encodedId = name.slice(0, -SUMMARY_SUFFIX.length);
			const sessionId = decodeSegment(encodedId);
			if (!sessionId) continue;
			const sidecar = await readSummarySidecar(join(dir, name));
			if (sidecar) {
				summariesById.set(sessionId, sidecar);
			}
		}

		// Backfill any JSONL transcript that does not yet have a summary sidecar.
		for (const name of names) {
			if (!name.endsWith(JSONL_SUFFIX)) continue;
			const encodedId = name.slice(0, -JSONL_SUFFIX.length);
			const sessionId = decodeSegment(encodedId);
			if (!sessionId || summariesById.has(sessionId)) continue;
			const transcriptPath = join(dir, name);
			try {
				const [raw, fileStats] = await Promise.all([readFile(transcriptPath, "utf8"), stat(transcriptPath)]);
				const entries = parseSessionEntries(raw);
				const summary = foldSessionSummary(
					undefined,
					{ projectKey, sessionId },
					entries,
					Math.floor(fileStats.mtimeMs),
				);
				await atomicWriteJson(this.summaryPath(projectKey, sessionId), summary);
				summariesById.set(sessionId, summary);
			} catch (error) {
				if (isErrnoCode(error, "ENOENT")) continue;
				throw error;
			}
		}

		return [...summariesById.values()];
	}

	async delete(key: SessionKey): Promise<void> {
		if (key.subpath !== undefined) {
			const subkeyPath = this.subkeyTranscriptPath(key.projectKey, key.sessionId, key.subpath);
			await rm(subkeyPath, { force: true });
			return;
		}
		await Promise.all([
			rm(this.mainTranscriptPath(key.projectKey, key.sessionId), { force: true }),
			rm(this.summaryPath(key.projectKey, key.sessionId), { force: true }),
			rm(this.subkeysDir(key.projectKey, key.sessionId), { recursive: true, force: true }),
		]);
	}

	async listSubkeys(key: SessionKey): Promise<string[]> {
		const dir = this.subkeysDir(key.projectKey, key.sessionId);
		let names: string[];
		try {
			names = await readdir(dir);
		} catch (error) {
			if (isErrnoCode(error, "ENOENT")) {
				return [];
			}
			throw error;
		}
		const subkeys: string[] = [];
		for (const name of names) {
			if (!name.endsWith(JSONL_SUFFIX)) continue;
			const decoded = decodeSegment(name.slice(0, -JSONL_SUFFIX.length));
			if (decoded) {
				subkeys.push(decoded);
			}
		}
		return subkeys;
	}
}
