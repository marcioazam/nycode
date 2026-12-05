/**
 * Eval-gated turn guards (docs/audits/dsh-vs-nycode/backlog.md, class B; each one is off unless its
 * `experimental.*` setting is on):
 * - empty-response retry (Achado 11): a turn that stops with no text, thinking or tool call is retried;
 * - consecutive identical tool call reminder (Achado 11): at the 3rd, 5th and 8th identical call in a row;
 * - image offload on context overflow (Achado 09): the oldest images are replaced by a text stub.
 * Pure helpers, so agent-session.ts only wires them in.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { AssistantMessage, ImageContent, TextContent } from "@nycode/ai";
import type { ContextEditableContent, SessionProjection } from "../../session/session-manager.ts";

export const EMPTY_RESPONSE_MAX_RETRIES = 2;
export const LOOP_REMINDER_COUNTS: readonly number[] = [3, 5, 8];
export const IMAGE_OFFLOAD_STUB = "[image omitted to fit the context window; ask the user to resend it if needed]";

/** A completed turn that carries nothing: no tool call and only blank text or thinking. */
export function isEmptyAssistantResponse(message: AssistantMessage): boolean {
	if (message.stopReason !== "stop") return false;
	return message.content.every(
		(block) =>
			(block.type === "text" && block.text.trim() === "") ||
			(block.type === "thinking" && block.thinking.trim() === ""),
	);
}

/** JSON with object keys sorted at every depth, so argument order does not change identity. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** Counts consecutive identical (tool, canonical arguments) calls and names the reminder points. */
export class ToolLoopGuard {
	private lastKey: string | undefined;
	private count = 0;

	reset(): void {
		this.lastKey = undefined;
		this.count = 0;
	}

	/** Record one call; returns the reminder text when this call reaches a reminder count. */
	record(toolName: string, args: unknown): string | undefined {
		const key = `${toolName}\0${canonicalJson(args)}`;
		this.count = key === this.lastKey ? this.count + 1 : 1;
		this.lastKey = key;
		if (!LOOP_REMINDER_COUNTS.includes(this.count)) return undefined;
		return `[Note: this is the ${this.count}th consecutive identical ${toolName} call with the same arguments. The result is unlikely to change; try a different approach or finish.]`;
	}
}

export interface ImageOffloadEdit {
	targetId: string;
	content: ContextEditableContent;
}

function hasImage(message: AgentMessage): boolean {
	if (message.role !== "user" && message.role !== "toolResult" && message.role !== "custom") return false;
	return Array.isArray(message.content) && message.content.some((block) => block.type === "image");
}

/**
 * Context edits that replace the images of every image-bearing entry except the newest one with a text
 * stub. Empty when fewer than two entries carry images (nothing older to drop).
 */
export function planImageOffload(projection: SessionProjection): ImageOffloadEdit[] {
	const carriers = projection.entries.filter(
		(entry) =>
			(entry.sourceEntry.type === "message" || entry.sourceEntry.type === "custom_message") &&
			entry.messages.some(hasImage),
	);
	if (carriers.length < 2) return [];
	const edits: ImageOffloadEdit[] = [];
	for (const entry of carriers.slice(0, -1)) {
		const message = entry.messages.find(hasImage);
		if (!message || (message.role !== "user" && message.role !== "toolResult" && message.role !== "custom")) continue;
		const blocks = message.content as Array<TextContent | ImageContent>;
		const content = blocks.map((block): TextContent | ImageContent =>
			block.type === "image" ? { type: "text", text: IMAGE_OFFLOAD_STUB } : block,
		);
		edits.push({ targetId: entry.sourceEntry.id, content });
	}
	return edits;
}
