/**
 * Pure incremental session summary folding over JSONL v3 transcript entries.
 */

import type { TextContent } from "@nycode/ai";
import type { SessionMessageEntry } from "../entries/entry-types.ts";
import type { SessionKey, SessionStore, SessionStoreEntry, SessionSummaryData, SessionSummaryRecord } from "./types.ts";

function extractMessageText(message: SessionMessageEntry["message"]): string {
	if (message.role !== "user" && message.role !== "assistant") {
		return "";
	}
	const { content } = message;
	if (typeof content === "string") {
		return content;
	}
	return content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join(" ");
}

function getMessageActivityMs(entry: SessionMessageEntry): number | undefined {
	const { message } = entry;
	if (message.role !== "user" && message.role !== "assistant") {
		return undefined;
	}
	if (typeof message.timestamp === "number" && Number.isFinite(message.timestamp)) {
		return message.timestamp;
	}
	const parsed = Date.parse(entry.timestamp);
	return Number.isNaN(parsed) ? undefined : parsed;
}

function parseEntryTimestampMs(timestamp: string): number | undefined {
	const parsed = Date.parse(timestamp);
	return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Purely and incrementally fold new JSONL v3 `entries` into a `SessionSummaryRecord`.
 * Does not mutate `prev` or `entries`.
 */
export function foldSessionSummary(
	prev: SessionSummaryRecord | undefined,
	key: SessionKey,
	entries: readonly SessionStoreEntry[],
	mtimeMs?: number,
): SessionSummaryRecord {
	let cwd = prev?.data.cwd ?? "";
	let name = prev?.data.name;
	let firstMessage = prev?.data.firstMessage ?? "";
	let messageCount = prev?.data.messageCount ?? 0;
	let createdAtMs = prev?.data.createdAtMs;
	let lastActivityMs = prev?.data.lastActivityMs ?? 0;
	let parentSession = prev?.data.parentSession;

	for (const entry of entries) {
		switch (entry.type) {
			case "session": {
				if (entry.cwd) {
					cwd = entry.cwd;
				}
				if (entry.parentSession !== undefined) {
					parentSession = entry.parentSession;
				}
				const headerTime = parseEntryTimestampMs(entry.timestamp);
				if (headerTime !== undefined) {
					if (createdAtMs === undefined) {
						createdAtMs = headerTime;
					}
					if (headerTime > lastActivityMs) {
						lastActivityMs = headerTime;
					}
				}
				break;
			}
			case "session_info": {
				const trimmed = entry.name?.trim();
				name = trimmed ? trimmed : undefined;
				const infoTime = parseEntryTimestampMs(entry.timestamp);
				if (infoTime !== undefined && infoTime > lastActivityMs) {
					lastActivityMs = infoTime;
				}
				break;
			}
			case "message": {
				messageCount += 1;
				const activityMs = getMessageActivityMs(entry);
				if (activityMs !== undefined && activityMs > lastActivityMs) {
					lastActivityMs = activityMs;
				}
				if (!firstMessage && entry.message.role === "user") {
					const text = extractMessageText(entry.message);
					if (text) {
						firstMessage = text;
					}
				}
				break;
			}
			default: {
				const entryTime = parseEntryTimestampMs(entry.timestamp);
				if (entryTime !== undefined && entryTime > lastActivityMs) {
					lastActivityMs = entryTime;
				}
				break;
			}
		}
	}

	const resolvedMtime = mtimeMs ?? Date.now();
	const effectiveLastActivity = lastActivityMs > 0 ? lastActivityMs : resolvedMtime;

	const data: SessionSummaryData = {
		cwd,
		...(name !== undefined ? { name } : {}),
		firstMessage,
		messageCount,
		...(createdAtMs !== undefined ? { createdAtMs } : {}),
		lastActivityMs: effectiveLastActivity,
		...(parentSession !== undefined ? { parentSession } : {}),
	};

	return {
		sessionId: key.sessionId,
		projectKey: key.projectKey,
		mtime: resolvedMtime,
		data,
	};
}

/**
 * Summaries for `projectKey` from a `SessionStore`, newest first. Uses `listSessionSummaries()` when implemented,
 * falling back to `listSessions()` + `load()` + `foldSessionSummary()`.
 */
export async function listSessionSummariesFromStore(
	store: SessionStore,
	projectKey: string,
): Promise<SessionSummaryRecord[]> {
	if (store.listSessionSummaries) {
		const summaries = await store.listSessionSummaries(projectKey);
		return [...summaries].sort((a, b) => b.mtime - a.mtime);
	}
	if (store.listSessions) {
		const items = await store.listSessions(projectKey);
		const records: SessionSummaryRecord[] = [];
		for (const item of items) {
			const key: SessionKey = { projectKey, sessionId: item.sessionId };
			const entries = await store.load(key);
			if (!entries) continue;
			records.push(foldSessionSummary(undefined, key, entries, item.mtime));
		}
		return records.sort((a, b) => b.mtime - a.mtime);
	}
	return [];
}
