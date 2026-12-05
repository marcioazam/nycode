import type { AssistantMessageDiagnostic } from "../utils/errors/diagnostics.ts";

/** Server-side Anthropic context editing configuration (`context-management-2025-06-27`). */
export interface AnthropicContextManagementClearToolUses {
	triggerTokens: number;
	keepToolUses: number;
	clearAtLeastTokens?: number;
	excludeTools?: string[];
	clearToolInputs?: boolean | string[];
}

export interface AnthropicContextManagementClearThinking {
	keepTurns: number | "all";
}

export interface AnthropicContextManagementCompact {
	triggerTokens?: number;
	pauseAfterCompaction?: boolean;
	instructions?: string;
}

export interface AnthropicContextManagementConfig {
	clearToolUses?: AnthropicContextManagementClearToolUses;
	clearThinking?: AnthropicContextManagementClearThinking;
	/** Opt-in server-side compaction (`compact-2026-01-12`). */
	compact?: AnthropicContextManagementCompact;
}

/** One server-side context edit applied by Anthropic (`context_management.applied_edits`). */
export interface AnthropicContextManagementAppliedEdit {
	type: string;
	clearedToolUses?: number;
	clearedThinkingTurns?: number;
	clearedInputTokens: number;
}

export interface AnthropicContextManagementDiagnostic extends AssistantMessageDiagnostic {
	type: "anthropic_context_management";
	appliedEdits: AnthropicContextManagementAppliedEdit[];
}

export type AssistantDiagnostic = AssistantMessageDiagnostic | AnthropicContextManagementDiagnostic;
