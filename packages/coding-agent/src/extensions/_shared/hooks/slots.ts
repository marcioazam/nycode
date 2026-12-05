// Process-wide seams the hooks extension fills for core (permission gate, worktree manager, bash) and other
// extensions: each is a shared slot (see seams/shared-slot.ts), set when the hooks extension registers.
import { sharedSlot } from "../seams/shared-slot.ts";

export interface DeferredToolCallPayload {
	type: "deferred_tool_call";
	toolCallId: string;
	toolName: string;
	input: unknown;
	sessionId: string;
	resumeFlag: string;
	reason?: string;
}

export const deferredToolCallSlot = sharedSlot<(payload: DeferredToolCallPayload) => void>("deferred-tool-call");

export type WorktreeCreateResult =
	| { kind: "created"; worktreePath: string }
	| { kind: "error"; error: string }
	| undefined;

export type WorktreeRemoveResult = { kind: "removed" } | { kind: "error"; error: string } | undefined;

export interface WorktreeHookHandlers {
	create: (opts: { repoCwd: string; agentName: string }) => Promise<WorktreeCreateResult>;
	remove: (opts: { repoCwd: string; worktreePath: string; branch?: string }) => Promise<WorktreeRemoveResult>;
}

export const worktreeHooksSlot = sharedSlot<WorktreeHookHandlers>("worktree-hooks");

export interface PermissionDeniedResult {
	retry: boolean;
	additionalContext?: string;
}

export type PermissionDeniedHookRunner = (opts: {
	toolName: string;
	toolInput: unknown;
	reason?: string;
}) => Promise<PermissionDeniedResult>;

export const permissionDeniedHookSlot = sharedSlot<PermissionDeniedHookRunner>("permission-denied-hook");

export interface ElicitationHookHandlers {
	onElicitation: (payload: Record<string, unknown>) => Promise<{ blocked: boolean; reason?: string }>;
	onElicitationResult: (payload: Record<string, unknown>) => Promise<void>;
}

export const elicitationHooksSlot = sharedSlot<ElicitationHookHandlers>("elicitation-hooks");

/**
 * Session env delta from hook env files (`string` = set, `null` = unset). Only `recordSessionEnvDelta`
 * (claude-hooks/bridge/env-file.ts) writes it, and it records accepted keys only.
 */
export const sessionEnvDeltaSlot = sharedSlot<Map<string, string | null>>("session-env-delta");

/** Merge the session env delta into a child process environment before spawning bash/powershell. */
export function applySessionEnvDelta(env: NodeJS.ProcessEnv): void {
	const map = sessionEnvDeltaSlot.get();
	if (!map) return;
	for (const [key, value] of map.entries()) {
		if (value === null) delete env[key];
		else env[key] = value;
	}
}
