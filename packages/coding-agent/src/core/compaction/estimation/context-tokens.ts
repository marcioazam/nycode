/**
 * Context size from provider-reported usage plus estimates for what the provider has not seen yet.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { getCurrentSystemMessage } from "@nycode/ai";
import type { Usage } from "@nycode/ai/compat";
import { buildSessionProjection, type SessionEntry, type SessionProjection } from "../../session/session-manager.ts";
import { estimateTokens } from "./message-tokens.ts";

/**
 * Calculate total context tokens from usage.
 * Uses the native totalTokens field when available, falls back to computing from components.
 */
export function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * Get usage from an assistant message if available.
 * Skips aborted, error, and all-zero usage messages as they don't have valid usage data.
 */
function getAssistantUsage(msg: AgentMessage): Usage | undefined {
	if (msg.role !== "assistant") return undefined;
	if (msg.stopReason !== "aborted" && msg.stopReason !== "error" && calculateContextTokens(msg.usage) > 0) {
		return msg.usage;
	}
	return undefined;
}

/**
 * Find the last valid assistant message usage from session entries.
 */
export function getLastAssistantUsage(entries: SessionEntry[]): Usage | undefined {
	for (const entry of entries.toReversed()) {
		if (entry.type === "message") {
			const usage = getAssistantUsage(entry.message);
			if (usage) return usage;
		}
	}
	return undefined;
}

export interface ContextUsageEstimate {
	tokens: number;
	usageTokens: number;
	trailingTokens: number;
	lastUsageIndex: number | null;
}

function getLastAssistantUsageInfo(messages: AgentMessage[]): { usage: Usage; index: number } | undefined {
	for (const [index, message] of [...messages.entries()].reverse()) {
		const usage = getAssistantUsage(message);
		if (usage) return { usage, index };
	}
	return undefined;
}

/**
 * Estimate context tokens from messages, using the last assistant usage when available.
 * If there are messages after the last usage, estimate their tokens with estimateTokens.
 */
export function estimateContextTokens(messages: AgentMessage[]): ContextUsageEstimate {
	const usageInfo = getLastAssistantUsageInfo(messages);

	if (!usageInfo) {
		let estimated = 0;
		for (const message of messages) {
			estimated += estimateTokens(message);
		}
		return {
			tokens: estimated,
			usageTokens: 0,
			trailingTokens: estimated,
			lastUsageIndex: null,
		};
	}

	const usageTokens = calculateContextTokens(usageInfo.usage);
	let trailingTokens = 0;
	for (const message of messages.slice(usageInfo.index + 1)) {
		trailingTokens += estimateTokens(message);
	}

	return {
		tokens: usageTokens + trailingTokens,
		usageTokens,
		trailingTokens,
		lastUsageIndex: usageInfo.index,
	};
}

/** Pure size estimate of a projection: the current system message plus every non-system message. */
function estimateProjectionMessages(messages: AgentMessage[]): number {
	const currentSystem = getCurrentSystemMessage(messages);
	let tokens = currentSystem ? estimateTokens(currentSystem) : 0;
	for (const message of messages) {
		if (message.role !== "system") tokens += estimateTokens(message);
	}
	return tokens;
}

/**
 * Anchor on the last provider-reported usage on the branch, even when a later compaction or context edit
 * invalidated it, and add the signed estimate delta between the projection the provider saw then and the
 * projection now. A compaction that shrank the context by ~N estimated tokens moves the figure down by ~N
 * instead of switching to a raw estimate with a different bias. Undefined when the branch has no usage.
 */
export function estimateAnchoredContextTokens(
	projection: SessionProjection,
	branchEntries: SessionEntry[],
): ContextUsageEstimate | undefined {
	for (const entry of branchEntries.toReversed()) {
		if (entry.type !== "message") continue;
		const usage = getAssistantUsage(entry.message);
		if (!usage) continue;
		const usageTokens = calculateContextTokens(usage);
		const atUsage = buildSessionProjection(branchEntries, entry.id);
		const delta = estimateProjectionMessages(projection.messages) - estimateProjectionMessages(atUsage.messages);
		return { tokens: Math.max(0, usageTokens + delta), usageTokens, trailingTokens: delta, lastUsageIndex: null };
	}
	return undefined;
}

/** Estimate projected context without trusting usage captured before a later edit or compaction. */
export function estimateProjectedContextTokens(
	projection: SessionProjection,
	branchEntries: SessionEntry[],
	options: { anchored?: boolean } = {},
): ContextUsageEstimate {
	const estimate = estimateContextTokens(projection.messages);
	if (estimate.lastUsageIndex !== null) {
		let projectedMessageIndex = 0;
		let usageEntryId: string | undefined;
		for (const entry of projection.entries) {
			const nextMessageIndex = projectedMessageIndex + entry.messages.length;
			if (estimate.lastUsageIndex < nextMessageIndex) {
				usageEntryId = entry.sourceEntry.id;
				break;
			}
			projectedMessageIndex = nextMessageIndex;
		}

		const usageEntryIndex = usageEntryId ? branchEntries.findIndex((entry) => entry.id === usageEntryId) : -1;
		const latestInvalidatingEntryIndex = branchEntries.findLastIndex(
			(entry) => entry.type === "context_edit" || entry.type === "compaction",
		);
		if (usageEntryIndex > latestInvalidatingEntryIndex) return estimate;
	}

	if (options.anchored) {
		const anchored = estimateAnchoredContextTokens(projection, branchEntries);
		if (anchored) return anchored;
	}
	const tokens = estimateProjectionMessages(projection.messages);
	return { tokens, usageTokens: 0, trailingTokens: tokens, lastUsageIndex: null };
}
