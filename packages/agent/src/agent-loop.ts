/**
 * Agent loop that works with AgentMessage throughout.
 * Transforms to Message[] only at the LLM call boundary.
 */

import { EventStream, type ToolResultMessage } from "@nycode/ai";
import { getDefaultStreamFn } from "./default-stream-fn.ts";
import { streamAssistantResponse } from "./provider-request/assistant-response-stream.ts";
import { declareToolChanges } from "./provider-request/tool-declaration-changes.ts";
import { RepeatedToolCallMonitor } from "./tool-calls/repeated-tool-call-warning.ts";
import { executeToolCalls, failToolCallsFromTruncatedMessage } from "./tool-calls/tool-call-batch.ts";
import { collectExistingToolCallIds, ensureUniqueToolCallIds } from "./tool-calls/tool-call-ids.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentEventSink,
	AgentLoopConfig,
	AgentLoopTurnUpdate,
	AgentMessage,
	PrepareNextTurnContext,
	StreamFn,
} from "./types.ts";

/** Automatic continuations after a `length` stop when `NYCODE_OUTPUT_TOKEN_CONTINUE=1` and the config sets no cap. */
export const DEFAULT_OUTPUT_CONTINUATIONS = 2;
export const OUTPUT_TOKEN_CONTINUE_PROMPT =
	"Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.";

/**
 * Start an agent loop with a new prompt message.
 * The prompt is added to the context and events are emitted for it.
 */
export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentStream();

	void runAgentLoop(
		prompts,
		context,
		config,
		async (event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});

	return stream;
}

/**
 * Continue an agent loop from the current context without adding a new message.
 * Used for retries - context already has user message or tool results.
 *
 * **Important:** The last message in context must convert to a `user` or `toolResult` message
 * via `convertToLlm`. If it doesn't, the LLM provider will reject the request.
 * This cannot be validated here since `convertToLlm` is only called once per turn.
 */
export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	// Checked here too, so the caller gets a synchronous throw instead of a stream that never ends.
	assertCanContinue(context);

	const stream = createAgentStream();

	void runAgentLoopContinue(
		context,
		config,
		async (event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});

	return stream;
}

export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	const initialMessages = declareToolChanges(context, prompts);
	const newMessages: AgentMessage[] = [...initialMessages];
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages, ...initialMessages],
	};

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
	for (const message of initialMessages) {
		await emit({ type: "message_start", message });
		await emit({ type: "message_end", message });
	}

	// Callers compiled before `streamFn` became required may omit it: the host's default answers them (#6915).
	await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn());
	return newMessages;
}

export async function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	assertCanContinue(context);

	const newMessages: AgentMessage[] = [];
	const currentContext: AgentContext = { ...context };

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });

	// Callers compiled before `streamFn` became required may omit it: the host's default answers them (#6915).
	await runLoop(currentContext, newMessages, config, signal, emit, streamFn ?? getDefaultStreamFn());
	return newMessages;
}

function assertCanContinue(context: AgentContext): void {
	const lastMessage = context.messages.at(-1);
	if (!lastMessage) {
		throw new Error("Cannot continue: no messages in context");
	}
	if (lastMessage.role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}
}

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
	return new EventStream<AgentEvent, AgentMessage[]>(
		(event: AgentEvent) => event.type === "agent_end",
		(event: AgentEvent) => (event.type === "agent_end" ? event.messages : []),
	);
}

/** The config with a hook's model and thinking level applied; `"off"` clears the reasoning option. */
function withRuntimeUpdate(
	config: AgentLoopConfig,
	update: Pick<AgentLoopTurnUpdate, "model" | "thinkingLevel">,
): AgentLoopConfig {
	const { reasoning: currentReasoning, ...rest } = config;
	const reasoning =
		update.thinkingLevel === undefined
			? currentReasoning
			: update.thinkingLevel === "off"
				? undefined
				: update.thinkingLevel;
	return {
		...rest,
		model: update.model ?? config.model,
		...(reasoning === undefined ? {} : { reasoning }),
	};
}

/**
 * Main loop logic shared by agentLoop and agentLoopContinue.
 */
async function runLoop(
	initialContext: AgentContext,
	newMessages: AgentMessage[],
	initialConfig: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
): Promise<void> {
	let currentContext = initialContext;
	let config = initialConfig;
	let lastCompletedTurn: PrepareNextTurnContext | undefined;
	let explicitContinuation = false;
	let outputContinuationsUsed = 0;
	const loopWarningEnabled = config.enableLoopWarning ?? envFlag("NYCODE_DISABLE_LOOP_WARNING") !== "1";
	const repeatedToolCalls = loopWarningEnabled ? new RepeatedToolCallMonitor(config) : undefined;
	const dispatchedToolCallIds = collectExistingToolCallIds(initialContext.messages);
	// Check for steering messages at start (user may have typed while waiting)
	let pendingMessages: AgentMessage[] = (await config.getSteeringMessages?.()) ?? [];

	// Outer loop: continues when queued follow-up messages arrive after agent would stop
	while (true) {
		let hasMoreToolCalls = true;

		// Inner loop: process tool calls and steering messages
		while (hasMoreToolCalls || pendingMessages.length > 0) {
			let preparedMessages: AgentMessage[] = [];
			if (lastCompletedTurn) {
				const nextTurnSnapshot = await config.prepareNextTurn?.(lastCompletedTurn);
				if (nextTurnSnapshot) {
					currentContext = nextTurnSnapshot.context ?? currentContext;
					preparedMessages = nextTurnSnapshot.messages ?? [];
					config = withRuntimeUpdate(config, nextTurnSnapshot);
				}
				// Preparation can be long-running (for example, compaction). Pick up steering
				// queued while it ran. Only poll again if the earlier poll returned nothing;
				// otherwise one-at-a-time mode would deliver two messages in this turn.
				if (pendingMessages.length === 0) {
					pendingMessages = (await config.getSteeringMessages?.()) ?? [];
				}
				await emit({ type: "turn_start" });
			}

			// Process prepared and queued messages before the next assistant response.
			for (const message of declareToolChanges(currentContext, [...preparedMessages, ...pendingMessages])) {
				await emit({ type: "message_start", message });
				await emit({ type: "message_end", message });
				currentContext.messages.push(message);
				newMessages.push(message);
			}
			pendingMessages = [];

			const requestUpdate = await config.prepareRequest?.(
				{
					context: currentContext,
					model: config.model,
					thinkingLevel: config.reasoning ?? "off",
				},
				signal,
			);
			if (requestUpdate) {
				currentContext = requestUpdate.context ?? currentContext;
				config = withRuntimeUpdate(config, requestUpdate);
			}

			// Stream assistant response
			// `toolChoice` applies to this request only, unlike the model and thinking level.
			const requestConfig =
				requestUpdate?.toolChoice === undefined ? config : { ...config, toolChoice: requestUpdate.toolChoice };
			const streamedMessage = await streamAssistantResponse(
				currentContext,
				requestConfig,
				signal,
				emit,
				streamFunction,
			);
			const message =
				streamedMessage.stopReason === "error" || streamedMessage.stopReason === "aborted"
					? streamedMessage
					: ensureUniqueToolCallIds(streamedMessage, dispatchedToolCallIds);
			if (
				message !== streamedMessage &&
				currentContext.messages[currentContext.messages.length - 1] === streamedMessage
			) {
				currentContext.messages[currentContext.messages.length - 1] = message;
			}
			newMessages.push(message);

			if (message.stopReason === "error" || message.stopReason === "aborted") {
				lastCompletedTurn = {
					message,
					toolResults: [],
					context: currentContext,
					newMessages,
				};
				await config.finishTurn?.(lastCompletedTurn, signal);
				await emit({ type: "turn_end", message, toolResults: [] });
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			// Check for tool calls
			const toolCalls = message.content.filter((c) => c.type === "toolCall");

			const toolResults: ToolResultMessage[] = [];
			hasMoreToolCalls = false;
			// Only consecutive `length` stops count toward the continuation cap.
			if (message.stopReason !== "length") outputContinuationsUsed = 0;
			if (toolCalls.length > 0) {
				// A "length" stop means the output was cut off by the token limit, so
				// every tool call in the message may carry truncated arguments. Fail
				// them all instead of executing potentially borked calls.
				const executedToolBatch =
					message.stopReason === "length"
						? await failToolCallsFromTruncatedMessage(toolCalls, emit)
						: await executeToolCalls(
								currentContext,
								message,
								config,
								signal,
								emit,
								repeatedToolCalls?.observe(toolCalls) ?? new Map<string, string>(),
							);
				toolResults.push(...executedToolBatch.messages);
				hasMoreToolCalls = !executedToolBatch.terminate;

				for (const result of toolResults) {
					currentContext.messages.push(result);
					newMessages.push(result);
				}
			}

			lastCompletedTurn = {
				message,
				toolResults,
				context: currentContext,
				newMessages,
			};
			const decision = await config.finishTurn?.(lastCompletedTurn, signal);
			await emit({ type: "turn_end", message, toolResults });

			if (decision?.action === "end") {
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			explicitContinuation = decision?.action === "continue";
			pendingMessages = (await config.getSteeringMessages?.()) ?? [];
			const maxContinuations =
				config.maxOutputTokenContinuations ??
				(envFlag("NYCODE_OUTPUT_TOKEN_CONTINUE") === "1" ? DEFAULT_OUTPUT_CONTINUATIONS : 0);
			const truncatedText =
				message.stopReason === "length" && toolCalls.length === 0 && pendingMessages.length === 0;
			if (truncatedText && maxContinuations > 0 && outputContinuationsUsed >= maxContinuations) {
				// At the cap the run ends with a cut-off answer; say so on the message. It was already streamed,
				// persisted and sent in `turn_end` without the text, so it is set in place: holders of the message
				// and `agent_end` see it.
				message.errorMessage = `Response still truncated after ${maxContinuations} output token limit continuations`;
			}
			if (truncatedText && outputContinuationsUsed < maxContinuations) {
				outputContinuationsUsed++;
				pendingMessages = [
					{
						role: "user",
						content: [{ type: "text", text: OUTPUT_TOKEN_CONTINUE_PROMPT }],
						timestamp: Date.now(),
					},
				];
			}
			if (hasMoreToolCalls || pendingMessages.length > 0) {
				explicitContinuation = false;
			}
		}

		// Agent would stop here. Check for follow-up messages.
		const followUpMessages = (await config.getFollowUpMessages?.()) ?? [];
		if (followUpMessages.length > 0) {
			// Set as pending so inner loop processes them
			explicitContinuation = false;
			pendingMessages = followUpMessages;
			continue;
		}

		// No natural request was selected, so fulfill the continuation decision with one context-only turn.
		if (explicitContinuation) {
			explicitContinuation = false;
			continue;
		}

		// No more messages, exit
		break;
	}

	await emit({ type: "agent_end", messages: newMessages });
}

/** An environment flag, or undefined where there is no `process` (browsers, workers). */
function envFlag(name: string): string | undefined {
	return typeof process === "undefined" ? undefined : process.env[name];
}
