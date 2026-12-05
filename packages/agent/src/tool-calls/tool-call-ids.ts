// Tool call ids: providers may repeat or omit them, and tool results are matched to calls by id.

import type { AssistantMessage } from "@nycode/ai";
import type { AgentMessage } from "../types.ts";

export const MAX_TOOL_CALL_ID_LENGTH = 40;

let mintedToolCallCounter = 0;

function mintToolCallId(): string {
	mintedToolCallCounter += 1;
	return `call_${Date.now().toString(36)}_${mintedToolCallCounter.toString(36)}`.slice(0, MAX_TOOL_CALL_ID_LENGTH);
}

/** `id` plus `suffix` within the length limit, with the characters some providers reject replaced. */
function appendDuplicateSuffix(id: string, suffix: string): string {
	const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
	return `${safeId.slice(0, Math.max(1, MAX_TOOL_CALL_ID_LENGTH - suffix.length))}${suffix}`;
}

/** The ids of every tool call already in the transcript. */
export function collectExistingToolCallIds(messages: readonly AgentMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		// A transcript restored from disk is not schema-checked: tolerate an assistant message without content.
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type === "toolCall" && block.id.trim().length > 0) {
				ids.add(block.id);
			}
		}
	}
	return ids;
}

/**
 * Ensure every `toolCall` in `message` has a non-empty ID that does not collide within
 * the batch or with any `dispatchedIds` from earlier turns, keeping IDs `<= 40` chars
 * when minting or appending `_dupN`. Leaves well-formed unique IDs completely untouched.
 */
export function ensureUniqueToolCallIds(message: AssistantMessage, dispatchedIds: Set<string>): AssistantMessage {
	const reservedInBatch = new Set<string>();
	for (const block of message.content) {
		if (block.type === "toolCall" && block.id.trim().length > 0) {
			reservedInBatch.add(block.id);
		}
	}
	const seen = new Set<string>();
	const isTaken = (id: string) => seen.has(id) || reservedInBatch.has(id) || dispatchedIds.has(id);
	let changed = false;
	const nextContent = message.content.map((block) => {
		if (block.type !== "toolCall") return block;
		const trimmed = block.id.trim();
		if (trimmed.length > 0 && !seen.has(trimmed) && !dispatchedIds.has(trimmed)) {
			seen.add(trimmed);
			dispatchedIds.add(trimmed);
			if (trimmed === block.id) return block;
			changed = true;
			return { ...block, id: trimmed };
		}
		changed = true;
		let candidate: string;
		if (trimmed.length > 0) {
			let suffixNumber = 1;
			candidate = appendDuplicateSuffix(trimmed, `_dup${suffixNumber}`);
			while (isTaken(candidate)) {
				suffixNumber += 1;
				candidate = appendDuplicateSuffix(trimmed, `_dup${suffixNumber}`);
			}
		} else {
			do {
				candidate = mintToolCallId();
			} while (isTaken(candidate));
		}
		seen.add(candidate);
		dispatchedIds.add(candidate);
		return { ...block, id: candidate };
	});
	return changed ? { ...message, content: nextContent } : message;
}
