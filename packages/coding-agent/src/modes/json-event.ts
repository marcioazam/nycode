import type { AssistantMessage, Usage } from "@nycode/ai";
import type { AgentSessionEvent } from "../core/agent-session/agent-session-types.ts";

export type { SessionWritesLostEvent } from "../core/session/store/types.ts";

type WithoutPartial<T> = T extends { partial: unknown } ? Omit<T, "partial"> : T;

type ToJsonAssistantMessageEvent<T> = T extends { type: "toolcall_start"; partial: unknown }
	? WithoutPartial<T> & { id: string; toolName: string }
	: WithoutPartial<T>;

type MessageUpdateEvent = Extract<AgentSessionEvent, { type: "message_update" }>;
type JsonMessageUpdateEvent = {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: ToJsonAssistantMessageEvent<MessageUpdateEvent["assistantMessageEvent"]>;
};

/** Output format for headless `-p` / print mode. */
export type OutputFormat = "text" | "json" | "stream-json";

/** Forwarded subagent text/thinking delta emitted in `stream-json` mode when `--forward-subagent-text` is active. */
export interface SubagentMessageDeltaEvent {
	type: "subagent_message_delta";
	runId: string;
	agent: string;
	textDelta: string;
	parentToolUseId?: string;
	depth?: number;
}

/** Hook lifecycle events emitted in `stream-json` mode when `--include-hook-events` is active. */
export interface HookStartedEvent {
	type: "hook_started";
	hookEvent: string;
	matcher?: string;
}

export interface HookResponseEvent {
	type: "hook_response";
	hookEvent: string;
	matcher?: string;
	durationMs: number;
	outcome: string;
}

export type HookLifecycleEvent = HookStartedEvent | HookResponseEvent;

/** Single consolidated JSON result object emitted by `--output-format json` (and final structured result). */
export interface PrintJsonResult {
	type: "result";
	subtype: "success" | "error" | "error_max_turns" | "error_max_budget_usd" | "error_max_structured_output_retries";
	is_error: boolean;
	session_id?: string;
	result: string;
	structured_output?: unknown;
	structured_output_errors?: string[];
	num_turns: number;
	duration_ms: number;
	usage: {
		input_tokens: number;
		output_tokens: number;
		cache_read_input_tokens: number;
		cache_creation_input_tokens: number;
	};
	total_cost_usd: number;
	terminal_reason?: string;
}

/** Session event shape emitted by the JSON and RPC stdout protocols. */
export type JsonAgentSessionEvent = Exclude<AgentSessionEvent, { type: "message_update" }> | JsonMessageUpdateEvent;

export type HeadlessStreamEvent =
	| JsonAgentSessionEvent
	| SubagentMessageDeltaEvent
	| HookLifecycleEvent
	| PrintJsonResult;

type HeadlessEventHub = {
	subagentListeners: Set<(event: SubagentMessageDeltaEvent) => void>;
	hookListeners: Set<(event: HookLifecycleEvent) => void>;
};

const HEADLESS_HUB_KEY = Symbol.for("nycode.headless.stream.hub");

function getHeadlessEventHub(): HeadlessEventHub {
	const holder = globalThis as Record<symbol, HeadlessEventHub | undefined>;
	let hub = holder[HEADLESS_HUB_KEY];
	if (!hub) {
		hub = { subagentListeners: new Set(), hookListeners: new Set() };
		holder[HEADLESS_HUB_KEY] = hub;
	}
	return hub;
}

/** Publish a subagent text delta to active `--forward-subagent-text` stream subscribers (zero-cost no-op when none). */
export function emitSubagentTextDelta(event: Omit<SubagentMessageDeltaEvent, "type">): void {
	const listeners = getHeadlessEventHub().subagentListeners;
	if (listeners.size === 0) return;
	const full: SubagentMessageDeltaEvent = { type: "subagent_message_delta", ...event };
	for (const listener of listeners) {
		try {
			listener(full);
		} catch {
			// Observer failure must never break subagent execution.
		}
	}
}

/** Subscribe to forwarded subagent text deltas. Returns unsubscribe callback. */
export function onSubagentTextDelta(listener: (event: SubagentMessageDeltaEvent) => void): () => void {
	const listeners = getHeadlessEventHub().subagentListeners;
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Publish a hook lifecycle event (`hook_started` or `hook_response`) to active `--include-hook-events` subscribers. */
export function emitHookLifecycleEvent(event: HookLifecycleEvent): void {
	const listeners = getHeadlessEventHub().hookListeners;
	if (listeners.size === 0) return;
	for (const listener of listeners) {
		try {
			listener(event);
		} catch {
			// Observer failure must never break hook execution.
		}
	}
}

/** Subscribe to hook lifecycle events. Returns unsubscribe callback. */
export function onHookLifecycleEvent(listener: (event: HookLifecycleEvent) => void): () => void {
	const listeners = getHeadlessEventHub().hookListeners;
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Extract concatenated text from an assistant message. */
export function extractAssistantText(message: AssistantMessage | undefined): string {
	if (!message) return "";
	return message.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

/** Build the single consolidated `PrintJsonResult` summary from session messages and run outcome. */
export function buildPrintJsonResult(input: {
	messages: ReadonlyArray<{
		role?: string;
		usage?: Usage;
		stopReason?: string;
		errorMessage?: string;
		content?: unknown;
	}>;
	subtype: PrintJsonResult["subtype"];
	isError: boolean;
	// Optional inputs may be undefined (ADR-0037): each is read with a truthiness or `!== undefined` check.
	sessionId?: string | undefined;
	durationMs: number;
	structuredOutput?: unknown;
	structuredOutputErrors?: string[] | undefined;
	terminalReason?: string | undefined;
	resultText?: string | undefined;
}): PrintJsonResult {
	let inputTokens = 0;
	let outputTokens = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let totalCostUsd = 0;
	let numTurns = 0;
	let lastAssistant: AssistantMessage | undefined;

	for (const msg of input.messages) {
		if (msg.role !== "assistant") continue;
		numTurns++;
		lastAssistant = msg as AssistantMessage;
		const u = msg.usage;
		if (u) {
			inputTokens += u.input || 0;
			outputTokens += u.output || 0;
			cacheRead += u.cacheRead || 0;
			cacheWrite += u.cacheWrite || 0;
			totalCostUsd += u.cost?.total || 0;
		}
	}

	const result = input.resultText ?? extractAssistantText(lastAssistant);
	return {
		type: "result",
		subtype: input.subtype,
		is_error: input.isError,
		...(input.sessionId ? { session_id: input.sessionId } : {}),
		result,
		...(input.structuredOutput !== undefined ? { structured_output: input.structuredOutput } : {}),
		...(input.structuredOutputErrors && input.structuredOutputErrors.length > 0
			? { structured_output_errors: input.structuredOutputErrors }
			: {}),
		num_turns: numTurns,
		duration_ms: Math.max(0, Math.round(input.durationMs)),
		usage: {
			input_tokens: inputTokens,
			output_tokens: outputTokens,
			cache_read_input_tokens: cacheRead,
			cache_creation_input_tokens: cacheWrite,
		},
		total_cost_usd: totalCostUsd,
		...(input.terminalReason ? { terminal_reason: input.terminalReason } : {}),
	};
}

function toJsonAssistantMessageEvent(
	event: MessageUpdateEvent["assistantMessageEvent"],
): JsonMessageUpdateEvent["assistantMessageEvent"] {
	if (event.type === "toolcall_start") {
		const toolCall = event.partial.content[event.contentIndex];
		if (toolCall?.type !== "toolCall") {
			throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
		}
		const { partial: _partial, ...deltaEvent } = event;
		return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
	}

	if (!("partial" in event)) {
		return event;
	}

	const { partial: _partial, ...deltaEvent } = event;
	return deltaEvent;
}

/**
 * Remove cumulative assistant snapshots from streaming wire events.
 * `message_start` provides the initial message, deltas build it, and
 * `message_end` provides the final authoritative message. Cumulative usage,
 * tool-call ids, and tool names remain available because their size is constant.
 */
export function toJsonEvent(event: MessageUpdateEvent): JsonMessageUpdateEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent {
	if (event.type === "session_writes_lost") {
		return {
			type: "session_writes_lost",
			key: {
				projectKey: event.key.projectKey,
				sessionId: event.key.sessionId,
				...(event.key.subpath !== undefined ? { subpath: event.key.subpath } : {}),
			},
			droppedCount: event.droppedCount,
			error: event.error,
			timestamp: event.timestamp,
		};
	}
	if (event.type !== "message_update") {
		return event;
	}
	if (event.message.role !== "assistant") {
		throw new Error("message_update message is not an assistant message");
	}

	return {
		type: "message_update",
		usage: event.message.usage,
		assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
	};
}
