// Messages, a model and scripted provider responses shared by the agent-loop and tool-call tests.

import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Message,
	type Model,
	type Usage,
	type UserMessage,
} from "@nycode/ai";
import { agentLoop } from "../../src/index.ts";
import type { AgentContext, AgentEvent, AgentLoopConfig, AgentMessage, AgentTool, StreamFn } from "../../src/types.ts";

export function createUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

export function createModel(): Model<"openai-responses"> {
	return {
		id: "mock",
		name: "mock",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 2048,
	};
}

export function createAssistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage: createUsage(),
		stopReason,
		timestamp: Date.now(),
	};
}

export function createUserMessage(text: string): UserMessage {
	return {
		role: "user",
		content: text,
		timestamp: Date.now(),
	};
}

/** Passes the standard LLM messages through and drops everything else. */
export function identityConverter(messages: AgentMessage[]): Message[] {
	return messages.filter(
		(m) => m.role === "system" || m.role === "user" || m.role === "assistant" || m.role === "toolResult",
	);
}

/** A stream function that answers request N with `responses[N]`; the last response repeats. */
export function scriptedStreamFn(responses: readonly AssistantMessage[]): StreamFn {
	let request = 0;
	return () => {
		const message = responses[Math.min(request, responses.length - 1)];
		if (!message) throw new Error("scriptedStreamFn needs at least one response");
		request++;
		const reason = message.stopReason;
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			if (reason === "stop" || reason === "length" || reason === "toolUse") {
				stream.push({ type: "done", reason, message });
			} else if (reason === "error" || reason === "aborted") {
				stream.push({ type: "error", reason, error: message });
			} else {
				throw new Error(`scriptedStreamFn cannot end a response with stopReason ${reason}`);
			}
		});
		return stream;
	};
}

/** Run one turn whose assistant message calls `tool` three times, then a final aborted turn. */
export async function runToolBatch(
	tool: AgentTool,
	config: Partial<AgentLoopConfig>,
	signal: AbortSignal,
): Promise<{ events: AgentEvent[]; messages: AgentMessage[] }> {
	const context: AgentContext = { messages: [], tools: [tool] };
	const stream = agentLoop(
		[createUserMessage("run three")],
		context,
		{ model: createModel(), convertToLlm: identityConverter, ...config },
		signal,
		scriptedStreamFn([
			createAssistantMessage(
				["first", "second", "third"].map((value, index) => ({
					type: "toolCall" as const,
					id: `tool-${index + 1}`,
					name: tool.name,
					arguments: { value },
				})),
				"toolUse",
			),
			createAssistantMessage([], "aborted"),
		]),
	);
	const events: AgentEvent[] = [];
	for await (const event of stream) events.push(event);
	return { events, messages: await stream.result() };
}

export function toolResultTexts(messages: AgentMessage[]): Array<[string, string]> {
	return messages.flatMap(
		(message): Array<[string, string]> =>
			message.role === "toolResult"
				? [[message.toolCallId, message.content.map((block) => (block.type === "text" ? block.text : "")).join("")]]
				: [],
	);
}

export function toolEventIds(events: AgentEvent[], type: "tool_execution_start" | "tool_execution_end"): string[] {
	return events.flatMap((event) => (event.type === type ? [event.toolCallId] : []));
}
