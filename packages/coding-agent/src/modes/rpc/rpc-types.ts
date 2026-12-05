/**
 * RPC protocol types for headless operation (v1 + additive v2 bidirectional control plane).
 *
 * Commands and control responses are sent as JSON lines on stdin.
 * Responses, events, UI requests, and control requests are emitted as JSON lines on stdout.
 */

import type { AgentMessage, ThinkingLevel } from "@nycode/agent-core";
import type { Api, ImageContent, Model } from "@nycode/ai";
import type {
	PromptDisposition,
	QueuedInputDisposition,
	SessionStats,
} from "../../core/agent-session/agent-session-types.ts";
import type { CompactionResult } from "../../core/compaction/index.ts";
import type { BashResult } from "../../core/exec/bash-executor.ts";
import type { SourceInfo } from "../../core/resources/source-info.ts";
import type { SessionEntry, SessionTreeNode } from "../../core/session/session-manager.ts";
import type { RewindFilesResult } from "../../extensions/_shared/seams/rewind-files.ts";

// ============================================================================
// RPC v2 Control Plane Types (tagged unions with explicit `kind` field)
// ============================================================================

export type RpcHookEvent = "PreToolUse" | "PostToolUse" | "SessionStart" | "SessionEnd" | "Stop";

export interface RpcHookRegistration {
	readonly callbackId: string;
	readonly event: RpcHookEvent;
	/** Optional regex or exact tool name filter for tool hooks. */
	readonly matcher?: string;
	/** When `"block"`, host callback failure/timeout fails closed and blocks execution. */
	readonly onFailure?: "ignore" | "block";
	/** Per-callback timeout in milliseconds (defaults to 30_000). */
	readonly timeoutMs?: number;
}

export interface RpcInitializeCapabilities {
	readonly canUseTool?: boolean;
	readonly hooks?: readonly RpcHookRegistration[];
}

export interface RpcInitializeData {
	readonly protocolVersion: 2;
	readonly capabilities: readonly string[];
	readonly hookOnFailureSupported: boolean;
	readonly sessionId: string;
	readonly model?: Model<Api>;
	readonly commands: readonly RpcSlashCommand[];
	readonly activeTools: readonly string[];
}

export interface RpcMcpServerStatus {
	readonly name: string;
	readonly enabled: boolean;
	readonly status: string;
	readonly transport?: string;
	readonly toolCount?: number;
	readonly error?: string;
}

export interface RpcMcpReconnectResult {
	readonly serverName: string;
	readonly reconnected: boolean;
	readonly status?: string;
	readonly error?: string;
}

export interface RpcMcpToggleResult {
	readonly serverName: string;
	readonly enabled: boolean;
}

export interface RpcStopTaskResult {
	readonly taskId: string;
	readonly stopped: boolean;
	readonly status: "stopped" | "not_running" | "not_found";
}

export interface RpcPermissionModeResult {
	readonly mode: string;
	readonly bypass: boolean;
}

export interface RpcContextUsageBreakdown {
	readonly totalTokens: number | null;
	readonly maxTokens: number;
	readonly percentage: number | null;
	readonly categories: {
		readonly system: number;
		readonly tools: number;
		readonly projectContext: number;
		readonly skills: number;
		readonly messages: number;
		readonly toolResults: number;
	};
	readonly autoCompactThreshold: number | null;
	readonly autoCompactEnabled: boolean;
}

/** Control request payload sent from CLI to host (stdout). */
export type RpcControlRequestPayload =
	| {
			readonly kind: "can_use_tool";
			readonly toolName: string;
			readonly input: Record<string, unknown>;
			readonly toolCallId: string;
			readonly reason: string;
			readonly blockedPath?: string;
	  }
	| {
			readonly kind: "hook_callback";
			readonly callbackId: string;
			readonly event: RpcHookEvent;
			readonly toolName?: string;
			readonly toolCallId?: string;
			readonly input?: Record<string, unknown>;
			readonly output?: unknown;
			readonly isError?: boolean;
	  };

/** Envelope sent from CLI to host when invoking a host control callback. */
export interface RpcControlRequest {
	readonly type: "control_request";
	readonly request_id: string;
	readonly request: RpcControlRequestPayload;
}

/** Control response payload sent from host to CLI (stdin). */
export type RpcControlResponsePayload =
	| {
			readonly kind: "allow";
			readonly updatedInput?: Record<string, unknown>;
			readonly additionalContext?: string;
	  }
	| {
			readonly kind: "deny";
			readonly message: string;
			readonly interrupt?: boolean;
	  }
	| {
			readonly kind: "hook_result";
			readonly block?: boolean;
			readonly reason?: string;
			readonly updatedInput?: Record<string, unknown>;
			readonly additionalContext?: string;
			readonly suppressOutput?: boolean;
	  }
	| {
			readonly kind: "error";
			readonly error: string;
	  };

/** Envelope sent from host to CLI replying to an `RpcControlRequest`. */
export interface RpcControlResponse {
	readonly type: "control_response";
	readonly request_id: string;
	readonly response: RpcControlResponsePayload;
}

/** Bidirectional cancellation signal for an in-flight UI or control request. */
export interface RpcControlCancelRequest {
	readonly id?: string;
	readonly type: "control_cancel_request";
	readonly request_id: string;
}

/** Event emitted when an accepted prompt fails asynchronously after preflight succeeded. */
export interface RpcPromptErrorEvent {
	readonly type: "prompt_error";
	readonly id?: string;
	readonly error: string;
}

// ============================================================================
// RPC Commands (stdin)
// ============================================================================

export type RpcCommand =
	// Handshake & control plane (v2)
	| { id?: string; type: "initialize"; capabilities?: RpcInitializeCapabilities }
	| { id?: string; type: "control_cancel_request"; request_id: string }
	| { id?: string; type: "set_permission_mode"; mode: string; bypass?: boolean }
	| { id?: string; type: "mcp_status" }
	| { id?: string; type: "mcp_reconnect"; serverName: string }
	| { id?: string; type: "mcp_toggle"; serverName: string; enabled: boolean }
	| { id?: string; type: "stop_task"; taskId: string }
	| { id?: string; type: "get_context_usage" }

	// Prompting
	| {
			id?: string;
			type: "prompt";
			message: string;
			images?: ImageContent[];
			streamingBehavior?: "steer" | "followUp";
			verbatim?: boolean;
			/** Idempotency key (ADR-0030): a repeat of an accepted `promptId` replays the response and runs nothing. */
			promptId?: string;
	  }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[]; promptId?: string }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[]; promptId?: string }
	/** Respond when the current run ends or an interaction is pending, at most `min(timeoutMs ?? 60000, 60000)` ms. */
	| { id?: string; type: "wait"; timeoutMs?: number }
	| { id?: string; type: "abort" }
	| { id?: string; type: "clear_queue" }
	| { id?: string; type: "new_session"; parentSession?: string }

	// State
	| { id?: string; type: "get_state" }

	// Model
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "cycle_model" }
	| { id?: string; type: "get_available_models" }

	// Thinking
	| { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
	| { id?: string; type: "cycle_thinking_level" }
	| { id?: string; type: "get_available_thinking_levels" }

	// Queue modes
	| { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
	/** Cap event frames at `maxBytes` (>= 16 KiB); `null` removes the cap. Responses are never cut. */
	| { id?: string; type: "set_frame_limit"; maxBytes: number | null }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }

	// Compaction
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }

	// Retry
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }

	// Bash
	| { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
	| { id?: string; type: "abort_bash" }

	// Session
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "export_html"; outputPath?: string }
	| { id?: string; type: "switch_session"; sessionPath: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree" }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string }
	| { id?: string; type: "rewind_files"; entryId?: string; userMessageId?: string; dryRun?: boolean }

	// Messages
	| { id?: string; type: "get_messages" }

	// Commands (available for invocation via prompt)
	| { id?: string; type: "get_commands" };

// ============================================================================
// RPC Slash Command (for get_commands response)
// ============================================================================

/** A command available for invocation via prompt */
export interface RpcSlashCommand {
	/** Command name (without leading slash) */
	name: string;
	/** Human-readable description */
	description?: string;
	/** What kind of command this is */
	source: "extension" | "prompt" | "skill";
	/** Source metadata for the owning resource */
	sourceInfo: SourceInfo;
}

// ============================================================================
// RPC State
// ============================================================================

export interface RpcSessionState {
	model?: Model<Api>;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
}

// ============================================================================
// RPC Responses (stdout)
// ============================================================================

export type RpcResponse =
	// Handshake & control plane (v2)
	| { id?: string; type: "response"; command: "initialize"; success: true; data: RpcInitializeData }
	| {
			id?: string;
			type: "response";
			command: "control_cancel_request";
			success: true;
			data: { cancelled: boolean };
	  }
	| {
			id?: string;
			type: "response";
			command: "set_permission_mode";
			success: true;
			data: RpcPermissionModeResult;
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_status";
			success: true;
			data: { servers: RpcMcpServerStatus[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_reconnect";
			success: true;
			data: RpcMcpReconnectResult;
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_toggle";
			success: true;
			data: RpcMcpToggleResult;
	  }
	| {
			id?: string;
			type: "response";
			command: "stop_task";
			success: true;
			data: RpcStopTaskResult;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_context_usage";
			success: true;
			data: RpcContextUsageBreakdown | null;
	  }

	// Prompting
	| {
			id?: string;
			type: "response";
			command: "prompt";
			success: true;
			data: { disposition: PromptDisposition };
			replayed?: true;
	  }
	| {
			id?: string;
			type: "response";
			command: "steer";
			success: true;
			data: { disposition: QueuedInputDisposition };
			replayed?: true;
	  }
	| {
			id?: string;
			type: "response";
			command: "follow_up";
			success: true;
			data: { disposition: QueuedInputDisposition };
			replayed?: true;
	  }
	| { id?: string; type: "response"; command: "wait"; success: true; data: { timedOut: boolean } }
	| { id?: string; type: "response"; command: "abort"; success: true }
	| {
			id?: string;
			type: "response";
			command: "clear_queue";
			success: true;
			data: { steering: string[]; followUp: string[] };
	  }
	| { id?: string; type: "response"; command: "new_session"; success: true; data: { cancelled: boolean } }

	// State
	| { id?: string; type: "response"; command: "get_state"; success: true; data: RpcSessionState }

	// Model
	| {
			id?: string;
			type: "response";
			command: "set_model";
			success: true;
			data: Model<Api>;
	  }
	| {
			id?: string;
			type: "response";
			command: "cycle_model";
			success: true;
			data: { model: Model<Api>; thinkingLevel: ThinkingLevel; isScoped: boolean } | null;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_available_models";
			success: true;
			data: { models: Model<Api>[] };
	  }

	// Thinking
	| { id?: string; type: "response"; command: "set_thinking_level"; success: true }
	| {
			id?: string;
			type: "response";
			command: "cycle_thinking_level";
			success: true;
			data: { level: ThinkingLevel } | null;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_available_thinking_levels";
			success: true;
			data: { levels: ThinkingLevel[] };
	  }

	// Queue modes
	| { id?: string; type: "response"; command: "set_steering_mode"; success: true }
	| { id?: string; type: "response"; command: "set_frame_limit"; success: true }
	| { id?: string; type: "response"; command: "set_follow_up_mode"; success: true }

	// Compaction
	| { id?: string; type: "response"; command: "compact"; success: true; data: CompactionResult }
	| { id?: string; type: "response"; command: "set_auto_compaction"; success: true }

	// Retry
	| { id?: string; type: "response"; command: "set_auto_retry"; success: true }
	| { id?: string; type: "response"; command: "abort_retry"; success: true }

	// Bash
	| { id?: string; type: "response"; command: "bash"; success: true; data: BashResult }
	| { id?: string; type: "response"; command: "abort_bash"; success: true }

	// Session
	| { id?: string; type: "response"; command: "get_session_stats"; success: true; data: SessionStats }
	| { id?: string; type: "response"; command: "export_html"; success: true; data: { path: string } }
	| { id?: string; type: "response"; command: "switch_session"; success: true; data: { cancelled: boolean } }
	| { id?: string; type: "response"; command: "fork"; success: true; data: { text: string; cancelled: boolean } }
	| { id?: string; type: "response"; command: "clone"; success: true; data: { cancelled: boolean } }
	| {
			id?: string;
			type: "response";
			command: "get_fork_messages";
			success: true;
			data: { messages: Array<{ entryId: string; text: string }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_entries";
			success: true;
			data: { entries: SessionEntry[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_tree";
			success: true;
			data: { tree: SessionTreeNode[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_last_assistant_text";
			success: true;
			data: { text: string | null };
	  }
	| { id?: string; type: "response"; command: "set_session_name"; success: true }
	| { id?: string; type: "response"; command: "rewind_files"; success: true; data: RewindFilesResult }

	// Messages
	| { id?: string; type: "response"; command: "get_messages"; success: true; data: { messages: AgentMessage[] } }

	// Commands
	| {
			id?: string;
			type: "response";
			command: "get_commands";
			success: true;
			data: { commands: RpcSlashCommand[] };
	  }

	// Error response (any command can fail)
	| { id?: string; type: "response"; command: string; success: false; error: string };

// ============================================================================
// Extension UI Events (stdout)
// ============================================================================

/** Emitted when an extension needs user input */
export type RpcExtensionUIRequest =
	| { type: "extension_ui_request"; id: string; method: "select"; title: string; options: string[]; timeout?: number }
	| { type: "extension_ui_request"; id: string; method: "confirm"; title: string; message: string; timeout?: number }
	| {
			type: "extension_ui_request";
			id: string;
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
	  }
	| { type: "extension_ui_request"; id: string; method: "editor"; title: string; prefill?: string; timeout?: number }
	| {
			type: "extension_ui_request";
			id: string;
			method: "notify";
			message: string;
			notifyType?: "info" | "warning" | "error";
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setStatus";
			statusKey: string;
			statusText: string | undefined;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setWidget";
			widgetKey: string;
			widgetLines: string[] | undefined;
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
	| { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string };

// ============================================================================
// Extension UI Commands (stdin)
// ============================================================================

/**
 * Response to an extension UI request (v1 wire format preserved for compatibility).
 */
export type RpcExtensionUIResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| { type: "extension_ui_response"; id: string; confirmed: boolean }
	| { type: "extension_ui_response"; id: string; cancelled: true };

// ============================================================================
// Helper type for extracting command types
// ============================================================================

export type RpcCommandType = RpcCommand["type"];
