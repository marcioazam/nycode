import type { PrRef } from "../../worktree/pr-ref.ts";
import type { FileEntry, SessionHeader, SessionNameSource } from "./entry-types.ts";

// These scan the entry list directly: the footer reads the session name on every frame, and a copy of the
// whole session per frame is what they avoid.

export function findSessionHeader(entries: readonly FileEntry[]): SessionHeader | undefined {
	return entries.find((e) => e.type === "session");
}

/** A new session file is only worth creating once the session holds a user or assistant message. */
export function hasConversation(entries: readonly FileEntry[]): boolean {
	return entries.some((e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"));
}

/** The latest PR/MR reference, from the newest `session_info` entry that has one or else the header. */
export function latestPrRef(entries: readonly FileEntry[]): PrRef | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if ((entry?.type === "session_info" || entry?.type === "session") && entry.prRef !== undefined) {
			return entry.prRef;
		}
	}
	return undefined;
}

/** The name of the latest `session_info` entry that sets one; an empty name explicitly clears the title. */
export function latestSessionName(entries: readonly FileEntry[]): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry?.type === "session_info" && entry.name !== undefined) {
			return entry.name.trim() || undefined;
		}
	}
	return undefined;
}

/** Origin of the active name; legacy entries without a source count as "user". */
export function latestSessionNameSource(entries: readonly FileEntry[]): SessionNameSource | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry?.type === "session_info") {
			if (!entry.name?.trim()) return undefined;
			return entry.source ?? "user";
		}
	}
	return undefined;
}
