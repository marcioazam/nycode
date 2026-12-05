/**
 * Tool result pruner (Achado 07, stage 1; eval-gated by `experimental.pruneToolResults`): before a threshold
 * compaction asks a model for a summary, cut old large tool results down to their head and tail through
 * append-only context edits. When that alone brings the context under the threshold, no summary call is made.
 * The recent tail (`keepRecentTokens`) is never touched, and results that carry images are left alone.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { ContextEditableContent, SessionProjection } from "../../session/session-manager.ts";
import { sliceHead, sliceTail } from "../../tools/truncate.ts";
import { estimateTokens } from "../estimation/message-tokens.ts";

export const PRUNE_THRESHOLD_CHARS = 8192;
export const PRUNE_HEAD_CHARS = 4096;
export const PRUNE_TAIL_CHARS = 1024;

export interface ToolResultPruneEdit {
	targetId: string;
	content: ContextEditableContent;
	savedChars: number;
}

function textOnlyToolResult(message: AgentMessage): string | undefined {
	if (message.role !== "toolResult") return undefined;
	if (message.content.some((block) => block.type !== "text")) return undefined;
	return message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/** Head and tail of `text` around a marker naming how much was cut. */
export function pruneText(text: string): string {
	if (text.length <= PRUNE_HEAD_CHARS + PRUNE_TAIL_CHARS) return text;
	const head = sliceHead(text, PRUNE_HEAD_CHARS);
	const tail = sliceTail(text, PRUNE_TAIL_CHARS);
	const cut = text.length - head.length - tail.length;
	return `${head}\n[... ${cut} characters of this old tool result were pruned to save context ...]\n${tail}`;
}

/** Edits for every text-only tool result over the threshold that lies before the protected recent tail. */
export function planToolResultPrune(projection: SessionProjection, keepRecentTokens: number): ToolResultPruneEdit[] {
	let recentTokens = 0;
	let protectedFrom = projection.entries.length;
	// Walk back from the newest entry; the entry that crosses the budget is still protected, so the
	// recent tail holds at least `keepRecentTokens` and the newest result is never cut.
	for (let i = projection.entries.length - 1; i >= 0; i--) {
		const entry = projection.entries[i];
		if (!entry) continue;
		protectedFrom = i;
		for (const message of entry.messages) {
			if (message.role !== "system") recentTokens += estimateTokens(message);
		}
		if (recentTokens >= keepRecentTokens) break;
	}
	const edits: ToolResultPruneEdit[] = [];
	for (const entry of projection.entries.slice(0, protectedFrom)) {
		if (entry.sourceEntry.type !== "message") continue;
		for (const message of entry.messages) {
			const text = textOnlyToolResult(message);
			if (text === undefined || text.length <= PRUNE_THRESHOLD_CHARS) continue;
			const pruned = pruneText(text);
			edits.push({
				targetId: entry.sourceEntry.id,
				content: [{ type: "text", text: pruned }],
				savedChars: text.length - pruned.length,
			});
		}
	}
	return edits;
}
