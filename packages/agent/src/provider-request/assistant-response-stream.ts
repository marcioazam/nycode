// One provider request of the agent loop: AgentMessage[] becomes Message[] here and nowhere else.

import {
	type AssistantMessage,
	type ClientIdentity,
	mergeClientIdentity,
	NYCODE_ATTRIBUTION,
	normalizeContext,
} from "@nycode/ai";
import type { AgentContext, AgentEventSink, AgentLoopConfig, StreamFn } from "../types.ts";
import { filterProviderReplayMessages } from "./replay-policy.ts";

/**
 * Request identity of agent loops: nycode-ai's defaults with provider attribution to Nycode. `AgentLoopConfig.identity`
 * overrides it field by field.
 */
export const DEFAULT_AGENT_IDENTITY: ClientIdentity = { attribution: NYCODE_ATTRIBUTION };

/**
 * Stream one assistant response into `context.messages`, emitting its message events.
 * The partial message is in the context while it streams and is replaced by the final one.
 */
export async function streamAssistantResponse(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
): Promise<AssistantMessage> {
	const messages = config.transformContext
		? await config.transformContext(context.messages, signal)
		: context.messages;
	const llmContext = normalizeContext({ messages: filterProviderReplayMessages(await config.convertToLlm(messages)) });

	// Resolved per request: OAuth tokens can expire during a long tool phase.
	const apiKey = (config.getApiKey ? await config.getApiKey(config.model.provider) : undefined) || config.apiKey;
	const identity = mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity);
	// The run's own signal is the only one a request honors, so a `signal` in the config is left out.
	const { signal: _configSignal, ...streamOptions } = config;
	const response = await streamFunction(config.model, llmContext, {
		...streamOptions,
		...(apiKey === undefined ? {} : { apiKey }),
		...(identity === undefined ? {} : { identity }),
		...(signal === undefined ? {} : { signal }),
	});

	let started = false;
	for await (const event of response) {
		if (event.type === "done" || event.type === "error") break;
		if (event.type === "start") {
			started = true;
			context.messages.push(event.partial);
			await emit({ type: "message_start", message: { ...event.partial } });
		} else if (started) {
			// A delta before `start` has no message to update.
			context.messages[context.messages.length - 1] = event.partial;
			await emit({ type: "message_update", assistantMessageEvent: event, message: { ...event.partial } });
		}
	}

	// Record the requested level, whichever stream function answered.
	const finalMessage = Object.assign(await response.result(), { thinkingLevel: config.reasoning ?? "off" });
	if (started) {
		context.messages[context.messages.length - 1] = finalMessage;
	} else {
		context.messages.push(finalMessage);
		await emit({ type: "message_start", message: { ...finalMessage } });
	}
	await emit({ type: "message_end", message: finalMessage });
	return finalMessage;
}
