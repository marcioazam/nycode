/**
 * Pluggable SessionStore v1 contract for external / stateless session persistence.
 */

import type { FileEntry } from "../entries/entry-types.ts";

/** Composite key identifying a session transcript or a subagent/auxiliary subkey under it. */
export interface SessionKey {
	readonly projectKey: string;
	readonly sessionId: string;
	/** Optional subpath isolating subagent or auxiliary transcripts (e.g. `"subagents/agent-1"`). */
	readonly subpath?: string;
}

/** Opaque JSONL v3 transcript entry stored in append order. */
export type SessionStoreEntry = FileEntry;

/** Lightweight session listing item returned by `SessionStore.listSessions`. */
export interface SessionListItem {
	readonly sessionId: string;
	/** Last modification timestamp in epoch milliseconds (`> 1e12`). */
	readonly mtime: number;
}

/** Folded session metadata stored opaquely alongside a transcript for O(1) listing. */
export interface SessionSummaryData {
	readonly cwd: string;
	readonly name?: string;
	readonly firstMessage: string;
	readonly messageCount: number;
	readonly createdAtMs?: number;
	readonly lastActivityMs: number;
	readonly parentSession?: string;
}

/** O(1) session summary record returned by `SessionStore.listSessionSummaries`. */
export interface SessionSummaryRecord {
	readonly sessionId: string;
	readonly projectKey: string;
	/** Modification timestamp in epoch milliseconds, on the same clock as `listSessions()`. */
	readonly mtime: number;
	readonly data: SessionSummaryData;
}

/** Flush policy for `TranscriptMirrorBatcher`. */
export type SessionStoreFlushMode = "batched" | "eager";

/** Structured event emitted when mirrored session writes are definitively lost after retries/timeout. */
export interface SessionWritesLostEvent {
	readonly type: "session_writes_lost";
	readonly key: SessionKey;
	readonly droppedCount: number;
	readonly error: string;
	readonly timestamp: number;
}

/**
 * Pluggable persistence backend for session transcripts.
 *
 * Implementations must provide `append` and `load`, and may optionally implement
 * listing, summary fast-paths, deletion, and subkey enumeration.
 */
export interface SessionStore {
	/** Append entries to `key` in order. Appending an empty array is a no-op. */
	append(key: SessionKey, entries: readonly SessionStoreEntry[]): Promise<void>;

	/** Load all entries for `key` in append order, or `null` if `key` does not exist. */
	load(key: SessionKey): Promise<SessionStoreEntry[] | null>;

	/** List main sessions (excluding `subpath` entries) in `projectKey` with epoch-ms `mtime`. */
	listSessions?(projectKey: string): Promise<SessionListItem[]>;

	/** O(1) summary listing for main sessions in `projectKey` using `foldSessionSummary`. */
	listSessionSummaries?(projectKey: string): Promise<SessionSummaryRecord[]>;

	/**
	 * Delete a transcript. When `key.subpath` is omitted, deletes the main transcript,
	 * its summary, and all subkeys in cascade. When `key.subpath` is set, deletes only that subkey.
	 * Must be idempotent.
	 */
	delete?(key: SessionKey): Promise<void>;

	/** List all `subpath` keys stored under `(key.projectKey, key.sessionId)`, excluding the main transcript. */
	listSubkeys?(key: SessionKey): Promise<string[]>;
}
