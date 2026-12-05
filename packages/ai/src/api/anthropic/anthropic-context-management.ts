// Anthropic server-side context management: request edits, applied-edit extraction and the per-session rejection memory.

import type Anthropic from "@anthropic-ai/sdk";
import type {
	BetaClearThinking20251015Edit,
	BetaClearToolUses20250919Edit,
	BetaCompact20260112Edit,
	BetaContextManagementConfig,
	BetaContextManagementResponse,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { registerSessionResourceCleanup } from "../../session-resources.ts";
import type {
	AnthropicContextManagementAppliedEdit,
	AnthropicContextManagementConfig,
} from "../../types/anthropic-context-management.ts";

export const CONTEXT_MANAGEMENT_BETA = "context-management-2025-06-27";

export const COMPACT_BETA_V1 = "compact-2026-01-12";

/** Sessions whose endpoint rejected `context_management` with HTTP 400 (proxies/gateways). */
const disabledContextManagementSessions = new Map<string, true>();

const MAX_DISABLED_CONTEXT_MANAGEMENT_SESSIONS = 10_000;

export function markContextManagementDisabled(sessionId: string | undefined): void {
	if (!sessionId) return;
	disabledContextManagementSessions.delete(sessionId);
	disabledContextManagementSessions.set(sessionId, true);
	if (disabledContextManagementSessions.size > MAX_DISABLED_CONTEXT_MANAGEMENT_SESSIONS) {
		const oldest = disabledContextManagementSessions.keys().next().value;
		if (oldest !== undefined) disabledContextManagementSessions.delete(oldest);
	}
}

/** Whether server-side `context_management` was rejected by the endpoint for this session. */
export function isContextManagementDisabledForSession(sessionId: string | undefined): boolean {
	return sessionId !== undefined && disabledContextManagementSessions.has(sessionId);
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId) disabledContextManagementSessions.delete(sessionId);
	else disabledContextManagementSessions.clear();
});

export function isContextManagementRejection(error: InstanceType<typeof Anthropic.APIError>): boolean {
	if (error.status !== 400) return false;
	const msg = error.message.toLowerCase();
	return (
		msg.includes("context_management") ||
		msg.includes(CONTEXT_MANAGEMENT_BETA) ||
		msg.includes("clear_tool_uses_20250919") ||
		msg.includes("clear_thinking_20251015") ||
		msg.includes(COMPACT_BETA_V1) ||
		msg.includes("compact_20260112")
	);
}

export function buildContextManagementParam(config: AnthropicContextManagementConfig | undefined): {
	param: BetaContextManagementConfig;
	needsContextManagementBeta: boolean;
	needsCompactBeta: boolean;
} | null {
	if (!config) return null;
	const edits: Array<BetaClearToolUses20250919Edit | BetaClearThinking20251015Edit | BetaCompact20260112Edit> = [];
	let needsContextManagementBeta = false;
	let needsCompactBeta = false;

	// Anthropic requires clear_thinking_20251015 before clear_tool_uses_20250919 when both are set.
	if (config.clearThinking) {
		edits.push({
			type: "clear_thinking_20251015",
			keep:
				config.clearThinking.keepTurns === "all"
					? "all"
					: { type: "thinking_turns", value: config.clearThinking.keepTurns },
		});
		needsContextManagementBeta = true;
	}
	if (config.clearToolUses) {
		const edit: BetaClearToolUses20250919Edit = {
			type: "clear_tool_uses_20250919",
			trigger: { type: "input_tokens", value: config.clearToolUses.triggerTokens },
			keep: { type: "tool_uses", value: config.clearToolUses.keepToolUses },
			...(config.clearToolUses.clearAtLeastTokens !== undefined
				? { clear_at_least: { type: "input_tokens", value: config.clearToolUses.clearAtLeastTokens } }
				: {}),
			...(config.clearToolUses.excludeTools && config.clearToolUses.excludeTools.length > 0
				? { exclude_tools: config.clearToolUses.excludeTools }
				: {}),
			...(config.clearToolUses.clearToolInputs !== undefined
				? { clear_tool_inputs: config.clearToolUses.clearToolInputs }
				: {}),
		};
		edits.push(edit);
		needsContextManagementBeta = true;
	}
	if (config.compact) {
		const compactEdit: BetaCompact20260112Edit = {
			type: "compact_20260112",
			...(config.compact.triggerTokens !== undefined
				? { trigger: { type: "input_tokens", value: config.compact.triggerTokens } }
				: {}),
			...(config.compact.pauseAfterCompaction !== undefined
				? { pause_after_compaction: config.compact.pauseAfterCompaction }
				: {}),
			...(config.compact.instructions !== undefined ? { instructions: config.compact.instructions } : {}),
		};
		edits.push(compactEdit);
		needsCompactBeta = true;
	}

	if (edits.length === 0) return null;
	return { param: { edits }, needsContextManagementBeta, needsCompactBeta };
}

export function extractContextManagementAppliedEdits(
	response: BetaContextManagementResponse | null | undefined,
): AnthropicContextManagementAppliedEdit[] | undefined {
	if (!response || !Array.isArray(response.applied_edits) || response.applied_edits.length === 0) {
		return undefined;
	}
	return response.applied_edits.map((edit): AnthropicContextManagementAppliedEdit => {
		if (edit.type === "clear_tool_uses_20250919") {
			return {
				type: edit.type,
				clearedToolUses: edit.cleared_tool_uses,
				clearedInputTokens: edit.cleared_input_tokens,
			};
		}
		if (edit.type === "clear_thinking_20251015") {
			return {
				type: edit.type,
				clearedThinkingTurns: edit.cleared_thinking_turns,
				clearedInputTokens: edit.cleared_input_tokens,
			};
		}
		const unknownEdit = edit as { type: string; cleared_input_tokens?: number };
		return {
			type: unknownEdit.type,
			clearedInputTokens: unknownEdit.cleared_input_tokens ?? 0,
		};
	});
}
