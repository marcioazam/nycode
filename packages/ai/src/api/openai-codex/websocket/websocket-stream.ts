// One Codex request over a pooled WebSocket.

import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import type { AssistantMessage } from "../../../types/messages.ts";
import type { Model } from "../../../types/model-types.ts";
import type { AssistantMessageEventStream } from "../../../utils/stream/event-stream.ts";
import { normalizeContext } from "../../../utils/transcript.ts";
import { convertResponsesMessages } from "../../openai/responses/convert-messages.ts";
import { processResponsesStream } from "../../openai/responses/process-stream.ts";
import { orderResponsesRequestPayload } from "../../openai/responses/request-payload.ts";
import type { OpenAICodexResponsesOptions, RequestBody } from "../codex-types.ts";
import { CODEX_TOOL_CALL_PROVIDERS } from "../request/request-body.ts";
import { mapCodexEvents } from "../response/codex-events.ts";
import { notifyCodexRateLimitHeaders } from "../response/rate-limits.ts";
import { applyServiceTierPricing, resolveCodexServiceTier } from "../response/service-tier.ts";
import { buildCachedWebSocketRequestBody } from "./websocket-continuation.ts";
import { getOrCreateWebSocketDebugStats } from "./websocket-debug-stats.ts";
import { parseWebSocket } from "./websocket-message-stream.ts";
import { acquireWebSocket } from "./websocket-session-pool.ts";

async function* startWebSocketOutputOnFirstEvent(
	events: AsyncIterable<ResponseStreamEvent>,
	onStart: () => void,
): AsyncGenerator<ResponseStreamEvent> {
	let started = false;
	for await (const event of events) {
		if (!started) {
			started = true;
			onStart();
		}
		yield event;
	}
}

export async function processWebSocketStream(
	url: string,
	body: RequestBody,
	headers: Headers,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<"openai-codex-responses">,
	onStart: () => void,
	idleTimeoutMs: number | undefined,
	websocketConnectTimeoutMs: number | undefined,
	cacheSessionId: string | undefined,
	accountId: string,
	authRevision: string,
	grammarToolInputProperties: ReadonlyMap<string, string>,
	options?: OpenAICodexResponsesOptions,
	onTurnStateHeaders?: (headers: Headers | Readonly<Record<string, unknown>> | undefined) => void,
): Promise<void> {
	const { socket, handshakeHeaders, entry, reused, release } = await acquireWebSocket(
		url,
		headers,
		cacheSessionId,
		accountId,
		authRevision,
		options?.signal,
		websocketConnectTimeoutMs,
		options?.env,
		options?.dispatcher,
	);
	let keepConnection = true;
	const useCachedContext = options?.transport === "websocket-cached" || options?.transport === "auto";
	// ChatGPT Codex Responses rejects `store: true` ("Store must be set to false").
	// WebSocket continuation still works via connection-scoped previous_response_id state.
	const fullBody = body;
	const requestBody = orderResponsesRequestPayload(
		useCachedContext && entry ? buildCachedWebSocketRequestBody(entry, fullBody) : fullBody,
	);
	const stats = cacheSessionId ? getOrCreateWebSocketDebugStats(cacheSessionId) : undefined;
	if (stats) {
		stats.requests++;
		if (reused) stats.connectionsReused++;
		else stats.connectionsCreated++;
		if (useCachedContext) stats.cachedContextRequests++;
		if (requestBody.store === true) stats.storeTrueRequests++;
		stats.lastInputItems = requestBody.input?.length ?? 0;
		if (requestBody.previous_response_id) {
			stats.deltaRequests++;
			stats.lastDeltaInputItems = requestBody.input?.length ?? 0;
			stats.lastPreviousResponseId = requestBody.previous_response_id;
		} else {
			stats.fullContextRequests++;
			delete stats.lastDeltaInputItems;
			delete stats.lastPreviousResponseId;
		}
	}
	try {
		// Inside the try so a throwing callback still releases the socket: an acquired pool entry stays busy otherwise.
		if (handshakeHeaders) {
			onTurnStateHeaders?.(handshakeHeaders);
			await options?.onResponse?.({ status: 101, headers: handshakeHeaders }, model);
			await notifyCodexRateLimitHeaders(handshakeHeaders, model, options?.onCodexRateLimits);
		}
		const wsEvents = parseWebSocket(socket, options?.signal, idleTimeoutMs);
		try {
			socket.send(JSON.stringify({ type: "response.create", ...requestBody }));
			await processResponsesStream(
				startWebSocketOutputOnFirstEvent(
					mapCodexEvents(wsEvents, output, model, options?.onProviderStreamEvent, {
						onTurnStateHeaders,
						onResponse: options?.onResponse,
						onCodexRateLimits: options?.onCodexRateLimits,
					}),
					onStart,
				),
				output,
				stream,
				model,
				{
					...(options?.serviceTier === undefined ? {} : { serviceTier: options.serviceTier }),
					grammarToolInputProperties,
					resolveServiceTier: resolveCodexServiceTier,
					applyServiceTierPricing: (usage, serviceTier) => applyServiceTierPricing(usage, serviceTier, model),
				},
			);
		} finally {
			wsEvents.close();
		}
		if (options?.signal?.aborted) {
			keepConnection = false;
		} else if (useCachedContext && entry && output.responseId) {
			const responseItems = convertResponsesMessages(
				model,
				normalizeContext({ messages: [output] }),
				CODEX_TOOL_CALL_PROVIDERS,
				{ grammarToolInputProperties },
			).filter((item) => item.type !== "function_call_output" && item.type !== "custom_tool_call_output");
			entry.continuation = {
				lastRequestBody: fullBody,
				lastResponseId: output.responseId,
				lastResponseItems: responseItems,
			};
		}
	} catch (error) {
		if (entry) {
			entry.continuation = undefined;
		}
		keepConnection = false;
		throw error;
	} finally {
		release({ keep: keepConnection });
	}
}
