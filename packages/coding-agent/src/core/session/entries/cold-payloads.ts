import type { CompactionEntry, SessionEntry } from "./entry-types.ts";

export const EVICTED_PAYLOAD_MARKER = "[evicted cold payload]";
export const DEFAULT_EVICT_COLD_MIN_BYTES = 65_536;

/** The entry with its bulky payload replaced by a marker, or null for kinds that carry none. */
export function evictEntryPayload(entry: SessionEntry): SessionEntry | null {
	switch (entry.type) {
		case "message": {
			const message = entry.message;
			switch (message.role) {
				case "toolResult":
					return {
						...entry,
						message: {
							...message,
							content: [{ type: "text", text: EVICTED_PAYLOAD_MARKER }],
							details: undefined,
						},
					};
				case "user":
					return {
						...entry,
						message: {
							...message,
							content: EVICTED_PAYLOAD_MARKER,
						},
					};
				case "assistant":
					return {
						...entry,
						message: {
							...message,
							content: [],
						},
					};
				case "bashExecution":
					return {
						...entry,
						message: {
							...message,
							output: EVICTED_PAYLOAD_MARKER,
						},
					};
				case "custom":
					return {
						...entry,
						message: {
							...message,
							content: EVICTED_PAYLOAD_MARKER,
							details: undefined,
						},
					};
				case "system":
					return {
						...entry,
						message: {
							...message,
							content: "",
							sections: undefined,
							toolsAdded: undefined,
							toolsRemoved: undefined,
						},
					};
				case "branchSummary":
				case "compactionSummary":
					return {
						...entry,
						message: {
							...message,
							summary: EVICTED_PAYLOAD_MARKER,
						},
					};
				default:
					return null;
			}
		}
		case "custom_message":
			return {
				...entry,
				content: EVICTED_PAYLOAD_MARKER,
				details: undefined,
			};
		case "custom":
			return {
				...entry,
				data: undefined,
			};
		case "compaction": {
			const { systemMessage: _systemMessage, ...rest } = entry;
			return { ...rest, summary: EVICTED_PAYLOAD_MARKER, details: undefined };
		}
		case "branch_summary":
			return {
				...entry,
				summary: EVICTED_PAYLOAD_MARKER,
				details: undefined,
			};
		default:
			return null;
	}
}

/**
 * Ids on `rawBranch` (root to leaf) whose payload may leave memory: entries strictly before the latest compaction's
 * `firstKeptEntryId`, and entries a `context_edit` targets.
 */
export function selectColdEntryIds(rawBranch: readonly SessionEntry[]): Set<string> {
	const coldIds = new Set<string>();

	let latestCompaction: CompactionEntry | undefined;
	for (const entry of rawBranch.toReversed()) {
		if (entry.type === "compaction") {
			latestCompaction = entry;
			break;
		}
	}
	if (latestCompaction) {
		const { firstKeptEntryId } = latestCompaction;
		const firstKeptIdx = rawBranch.findIndex((entry) => entry.id === firstKeptEntryId);
		if (firstKeptIdx > 0) {
			for (const entry of rawBranch.slice(0, firstKeptIdx)) coldIds.add(entry.id);
		}
	}

	for (const entry of rawBranch) {
		if (entry.type === "context_edit") coldIds.add(entry.targetId);
	}
	return coldIds;
}
