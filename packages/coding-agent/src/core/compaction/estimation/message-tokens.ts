/**
 * Character and token estimates for one message. Cut-point selection, pruning and the context breakdown all size
 * messages through `estimateTokens`, so there is a single rule for it.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { DEFAULT_CHARS_PER_TOKEN, estimateTokensCalibrated } from "../summary/algorithmic-summary.ts";

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateTextAndImageContentChars(content: string | ReadonlyArray<{ type: string; text?: string }>): number {
	if (typeof content === "string") {
		return content.length;
	}

	let chars = 0;
	for (const block of content) {
		if (block.type === "text" && block.text) {
			chars += block.text.length;
		} else if (block.type === "image") {
			chars += ESTIMATED_IMAGE_CHARS;
		}
	}
	return chars;
}

/** Estimate total character length contributed by a message for token budgeting and calibration. */
export function estimateMessageChars(message: AgentMessage): number {
	switch (message.role) {
		case "system": {
			let chars = estimateTextAndImageContentChars(message.content);
			if (message.sections) {
				for (const section of Object.values(message.sections)) {
					if (section) chars += section.length;
				}
			}
			if (message.toolsAdded) chars += JSON.stringify(message.toolsAdded).length;
			return chars;
		}
		case "user":
			return estimateTextAndImageContentChars(message.content);
		case "assistant": {
			let chars = 0;
			for (const block of message.content) {
				if (block.type === "text") {
					chars += block.text.length;
				} else if (block.type === "thinking") {
					chars += block.thinking.length;
				} else if (block.type === "toolCall") {
					chars += block.name.length + (JSON.stringify(block.arguments ?? {}) ?? "{}").length;
				}
			}
			return chars;
		}
		case "custom":
		case "toolResult":
			return estimateTextAndImageContentChars(message.content);
		case "bashExecution":
			// !! output is excluded from the LLM context (see convertToLlm)
			if (message.excludeFromContext) return 0;
			return message.command.length + message.output.length;
		case "branchSummary":
		case "compactionSummary":
			return message.summary.length;
	}

	return 0;
}

/**
 * Estimate token count for a message using `chars / charsPerToken` (defaults to 4).
 * When calibrated against observed provider usage, `charsPerToken` is clamped to `[2, 6]`.
 */
export function estimateTokens(message: AgentMessage, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
	const chars = estimateMessageChars(message);
	if (chars === 0) return 0;
	return estimateTokensCalibrated(chars, charsPerToken);
}
