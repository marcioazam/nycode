/**
 * Stage-1 threshold-triggered deterministic tool-result clearing.
 *
 * Runs only once context has already crossed the compaction threshold (preserving 100% prompt-cache
 * stability on normal turns). Replaces stale, oversized toolResult bodies strictly older than
 * `keepRecentTokens` with compact non-destructive `ContextEditEntry` stubs; if clearing recovers
 * sufficient headroom, full LLM summarization is skipped.
 */

import { contentText } from "@nycode/ai";
import { buildSessionProjection, type ContextEditEntry, type SessionEntry } from "../session/session-manager.ts";
import type { CompactionSettings } from "./compaction.ts";
import { estimateProjectedContextTokens } from "./estimation/context-tokens.ts";
import { estimateTokens } from "./estimation/message-tokens.ts";

export interface ToolResultClearEdit {
	targetId: string;
	toolName: string;
	originalChars: number;
	replacement: NonNullable<ContextEditEntry["replacement"]>;
}

export interface ToolResultClearingPlan {
	edits: ToolResultClearEdit[];
	tokensBefore: number;
	reclaimedTokens: number;
	projectedTokensAfter: number;
	shouldApply: boolean;
}

export interface ToolResultClearingOptions {
	/** Minimum text length of a toolResult before it is eligible for clearing. Default: 2000 chars. */
	minResultChars?: number;
	/** Minimum fraction of threshold that must be reclaimed to skip LLM compaction. Default: 0.15. */
	minReclaimRatio?: number;
	/** Post-clearing projected tokens must land at or below `threshold * maxAfterRatio`. Default: 0.85. */
	maxAfterRatio?: number;
}

const CLEARED_PREFIX = "[Tool result cleared before compaction:";

function formatBytesApprox(chars: number): string {
	return chars >= 1024 ? `${(chars / 1024).toFixed(1)}KB` : `${chars} chars`;
}

/**
 * Plan deterministic non-destructive clearing of stale oversized tool results before full compaction.
 */
export function planToolResultClearing(
	pathEntries: SessionEntry[],
	settings: CompactionSettings,
	thresholdTokens: number,
	options: ToolResultClearingOptions = {},
): ToolResultClearingPlan {
	const minResultChars = options.minResultChars ?? 2000;
	const minReclaimRatio = options.minReclaimRatio ?? 0.15;
	const maxAfterRatio = options.maxAfterRatio ?? 0.85;

	const projection = buildSessionProjection(pathEntries);
	const tokensBefore = estimateProjectedContextTokens(projection, pathEntries).tokens;
	const projectedEntries = projection.entries;

	// Locate the boundary protecting the most recent `keepRecentTokens` of messages.
	let recentTokens = 0;
	let protectedFromIndex = projectedEntries.length;
	for (let i = projectedEntries.length - 1; i >= 0; i--) {
		const projectedEntry = projectedEntries[i];
		if (!projectedEntry) continue;
		const entryTokens = projectedEntry.messages.reduce((sum, msg) => sum + estimateTokens(msg), 0);
		if (entryTokens === 0) continue;
		recentTokens += entryTokens;
		protectedFromIndex = i;
		if (recentTokens >= settings.keepRecentTokens) break;
	}

	const edits: ToolResultClearEdit[] = [];
	let reclaimedTokens = 0;

	for (let i = 0; i < protectedFromIndex; i++) {
		const projected = projectedEntries[i];
		if (!projected) continue;
		const source = projected.sourceEntry;
		if (source.type !== "message" || source.message.role !== "toolResult") continue;
		const currentMsg = projected.messages[0];
		if (projected.messages.length !== 1 || !currentMsg || currentMsg.role !== "toolResult") continue;
		// Preserve error results so failure context is not lost before resolution.
		if (currentMsg.isError) continue;
		const text = contentText(currentMsg.content, "");
		if (text.length < minResultChars || text.startsWith(CLEARED_PREFIX)) continue;

		const details: unknown = currentMsg.details;
		const fullOutputPath = isRecord(details) ? details.fullOutputPath : undefined;
		const pathHint =
			typeof fullOutputPath === "string" && fullOutputPath.length > 0 ? ` Full output: ${fullOutputPath}.` : "";
		const stubText = `${CLEARED_PREFIX} ${currentMsg.toolName} (${formatBytesApprox(text.length)}).${pathHint} Re-run if needed.]`;
		const beforeEst = estimateTokens(currentMsg);
		const afterEst = Math.ceil(stubText.length / 4);
		const saved = Math.max(0, beforeEst - afterEst);
		if (saved === 0) continue;

		edits.push({
			targetId: source.id,
			toolName: currentMsg.toolName,
			originalChars: text.length,
			replacement: { content: [{ type: "text", text: stubText }] },
		});
		reclaimedTokens += saved;
	}

	const projectedTokensAfter = Math.max(0, tokensBefore - reclaimedTokens);
	const effectiveThreshold = Math.max(1, thresholdTokens);
	const shouldApply =
		edits.length > 0 &&
		reclaimedTokens >= effectiveThreshold * minReclaimRatio &&
		projectedTokensAfter <= effectiveThreshold * maxAfterRatio;

	return {
		edits,
		tokensBefore,
		reclaimedTokens,
		projectedTokensAfter,
		shouldApply,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
