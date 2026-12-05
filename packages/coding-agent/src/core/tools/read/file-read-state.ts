/**
 * Per-session record of what the model has seen of files, shared by the read, edit, write and bash tools.
 *
 * Two uses, each behind a flag that stays off until evaluated:
 * - Read dedup (`NYCODE_READ_DEDUP=1`, ZCode audit finding 09): a repeat read of the same path and range whose
 *   file has the same mtime and size gets a short stub, but only while the earlier result is still in the active
 *   context. The read tool decides it; edit, write and every shell command drop the recorded reads.
 * - Read before edit (`NYCODE_READ_BEFORE_EDIT=1`, ZCode audit finding 24): edit and write refuse an existing file
 *   that was not read in this session or changed on disk since the model last saw it.
 *
 * State is keyed by the session manager the tool context carries, so it lives as long as the session does, and it
 * starts over when that manager switches to another session id.
 *
 * The settings-driven tracker (`FileReadState`, `tools.edit.requireReadBeforeEdit`, Claude Code audit finding 25)
 * lives below as well; it and `NYCODE_READ_BEFORE_EDIT` are two gates over the same rule until they are unified.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { ReadonlySessionManager } from "../../session/session-manager.ts";

/** What identifies a version of a file on disk for these checks. */
export interface FileStamp {
	mtimeMs: number;
	size: number;
}

/** A read result the model may be pointed back to. */
interface ReadView {
	offset: number | undefined;
	limit: number | undefined;
	stamp: FileStamp;
	toolCallId: string;
}

interface SessionFileState {
	sessionId: string;
	/** Last stamp the model saw per absolute path: from a read, or from its own edit or write. */
	seen: Map<string, FileStamp>;
	/** Read results per absolute path that a repeat read may point back to. */
	views: Map<string, ReadView[]>;
}

const states = new WeakMap<ReadonlySessionManager, SessionFileState>();

/** Whether edit and write require a current read of an existing file (`NYCODE_READ_BEFORE_EDIT=1`). */
export function readBeforeEditEnabled(): boolean {
	return process.env.NYCODE_READ_BEFORE_EDIT === "1";
}

/** Record that the model saw `path` at `stamp`, and, with `view`, the read result a repeat read may point back to. */
export function recordRead(
	sessionManager: ReadonlySessionManager,
	path: string,
	stamp: FileStamp,
	view: { offset: number | undefined; limit: number | undefined; toolCallId: string } | undefined,
): void {
	const state = stateFor(sessionManager);
	state.seen.set(path, stamp);
	if (!view) return;
	const others = (state.views.get(path) ?? []).filter(
		(existing) => existing.offset !== view.offset || existing.limit !== view.limit,
	);
	state.views.set(path, [...others, { ...view, stamp }]);
}

/**
 * Whether the same range of `path` was read at the same stamp and that result is still in the model's active
 * context: on the current branch, not summarized away by compaction, and not replaced or omitted by a context edit.
 */
export function hasVisibleUnchangedRead(
	sessionManager: ReadonlySessionManager,
	path: string,
	offset: number | undefined,
	limit: number | undefined,
	stamp: FileStamp,
): boolean {
	const view = existingState(sessionManager)
		?.views.get(path)
		?.find((candidate) => candidate.offset === offset && candidate.limit === limit);
	if (!view || view.stamp.mtimeMs !== stamp.mtimeMs || view.stamp.size !== stamp.size) return false;
	return isToolResultVisible(sessionManager, view.toolCallId);
}

/** Whether the result of `toolCallId` is in the compaction-aware context of the current leaf, unedited. */
function isToolResultVisible(sessionManager: ReadonlySessionManager, toolCallId: string): boolean {
	const entries = sessionManager.buildContextEntries();
	const resultEntry = entries.find(
		(entry) =>
			entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolCallId === toolCallId,
	);
	if (!resultEntry) return false;
	return !entries.some((entry) => entry.type === "context_edit" && entry.targetId === resultEntry.id);
}

/**
 * Record that the model's own edit or write changed `path`: recorded reads of it no longer describe the file, and
 * with `stamp` the model has seen the new version, so a following edit needs no read.
 */
export function recordWrite(sessionManager: ReadonlySessionManager, path: string, stamp: FileStamp | undefined): void {
	if (stamp) {
		const state = stateFor(sessionManager);
		state.views.delete(path);
		state.seen.set(path, stamp);
		return;
	}
	existingState(sessionManager)?.views.delete(path);
}

/** Drop every recorded read result: a shell command may have changed any file, possibly within one mtime tick. */
export function forgetReads(sessionManager: ReadonlySessionManager): void {
	existingState(sessionManager)?.views.clear();
}

/** Why editing `path` at `stamp` must wait for a read, or undefined when the model has seen this version. */
export function staleReadReason(
	sessionManager: ReadonlySessionManager,
	path: string,
	stamp: FileStamp,
): string | undefined {
	const seen = existingState(sessionManager)?.seen.get(path);
	if (!seen) return "it has not been read in this session. Read it first, then retry";
	if (seen.mtimeMs !== stamp.mtimeMs || seen.size !== stamp.size) {
		return "it changed on disk since it was last read. Read it again, then retry";
	}
	return undefined;
}

/** The state of the manager's current session, created when missing. */
function stateFor(sessionManager: ReadonlySessionManager): SessionFileState {
	const existing = existingState(sessionManager);
	if (existing) return existing;
	const state: SessionFileState = { sessionId: sessionManager.getSessionId(), seen: new Map(), views: new Map() };
	states.set(sessionManager, state);
	return state;
}

/** The state of the manager's current session; one left from an earlier session id does not count. */
function existingState(sessionManager: ReadonlySessionManager): SessionFileState | undefined {
	const state = states.get(sessionManager);
	return state && state.sessionId === sessionManager.getSessionId() ? state : undefined;
}

export type ReadBeforeEditMode = "strict" | "mtime-only" | "off";

export type ValidateBeforeEditResult = { ok: true } | { ok: false; reason: "unread" | "stale"; message: string };

interface FileReadRecord {
	mtimeMs: number;
	fullRead: boolean;
	updatedAt: number;
}

const MTIME_TOLERANCE_MS = 0.001;

function canonicalKey(absolutePath: string): string {
	const resolved = resolve(absolutePath);
	try {
		return realpathSync(resolved);
	} catch {
		return resolved;
	}
}

export class FileReadState {
	readonly #records = new Map<string, FileReadRecord>();

	recordRead(absolutePath: string, mtimeMs: number, fullRead: boolean): void {
		const key = canonicalKey(absolutePath);
		const existing = this.#records.get(key);
		const preserveFull = Boolean(existing?.fullRead && Math.abs(existing.mtimeMs - mtimeMs) <= MTIME_TOLERANCE_MS);
		this.#records.set(key, {
			mtimeMs,
			fullRead: fullRead || preserveFull,
			updatedAt: Date.now(),
		});
	}

	recordWrite(absolutePath: string, mtimeMs: number): void {
		const key = canonicalKey(absolutePath);
		this.#records.set(key, {
			mtimeMs,
			fullRead: true,
			updatedAt: Date.now(),
		});
	}

	has(absolutePath: string): boolean {
		return this.#records.has(canonicalKey(absolutePath));
	}

	clear(): void {
		this.#records.clear();
	}

	validateBeforeEdit(
		absolutePath: string,
		currentMtimeMs: number,
		mode: ReadBeforeEditMode,
	): ValidateBeforeEditResult {
		if (mode === "off") {
			return { ok: true };
		}

		const key = canonicalKey(absolutePath);
		const record = this.#records.get(key);
		if (!record) {
			if (mode === "strict") {
				return {
					ok: false,
					reason: "unread",
					message: `File has not been read yet: ${absolutePath}. Read it with the read tool before editing.`,
				};
			}
			return { ok: true };
		}

		if (Math.abs(currentMtimeMs - record.mtimeMs) > MTIME_TOLERANCE_MS) {
			return {
				ok: false,
				reason: "stale",
				message: `File was modified externally since last read: ${absolutePath}. Read it again before editing.`,
			};
		}

		return { ok: true };
	}
}
