import { clampThinkingLevel } from "../../models/models.ts";
import type { AssistantMessage } from "../../types/messages.ts";
import type { Api, Model } from "../../types/model-types.ts";
import type { SimpleStreamOptions, StreamFunction } from "../../types/request-options.ts";
import type { TranscriptContext } from "../../types/tools-and-context.ts";
import { combineAbortSignals } from "../../utils/abort/abort-signals.ts";
import { appendAssistantMessageDiagnostic, createAssistantMessageDiagnostic } from "../../utils/errors/diagnostics.ts";
import {
	formatProviderError,
	normalizeProviderError,
	readBoundedErrorResponse,
} from "../../utils/errors/error-body.ts";
import { headersToRecord } from "../../utils/http/headers.ts";
import { getIdentityHeaders } from "../../utils/identity.ts";
import { uuidv7 } from "../../utils/ids/uuid.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { getDeclaredTools, resolveTranscript } from "../../utils/transcript.ts";
import { createGrammarToolInputProperties } from "../constrained-sampling.ts";
import { clampOpenAIPromptCacheKey } from "../openai/openai-prompt-cache.ts";
import { orderResponsesRequestPayload } from "../openai/responses/request-payload.ts";
import { buildBaseOptions } from "../simple-options.ts";
import {
	CodexApiError,
	extractErrorHeaders,
	extractErrorStatus,
	isCodexNonTransportError,
	isPreviousResponseNotFoundError,
	isWebSocketConnectionLimitReachedError,
	parseErrorResponseText,
} from "./codex-errors.ts";
import type { OpenAICodexResponsesOptions, RequestBody } from "./codex-types.ts";
import {
	buildSSEHeaders,
	buildWebSocketHeaders,
	computeAuthRevision,
	extractAccountId,
} from "./request/request-auth-headers.ts";
import { buildRequestBody, getConfigurationUpdateEffort } from "./request/request-body.ts";
import { compressRequestBodyZstd } from "./request/request-compression.ts";
import { resolveCodexUrl, resolveCodexWebSocketUrl } from "./request/request-urls.ts";
import {
	BASE_DELAY_MS,
	DEFAULT_MAX_RETRIES,
	getRetryAfterDelayMs,
	isRetryableError,
	normalizeTimeoutMs,
	RetryDelayExceededError,
	sleep,
	validateRetryDelayMs,
} from "./request/retry-and-timeouts.ts";
import { notifyCodexRateLimitHeaders } from "./response/rate-limits.ts";
import { CODEX_TURN_STATE_HEADER, readHeaderCaseInsensitive } from "./response/response-header-values.ts";
import { processStream } from "./response/sse-stream.ts";
import {
	isWebSocketSseFallbackActive,
	recordWebSocketFailure,
	recordWebSocketSseFallback,
	recordWebSocketSuccess,
} from "./websocket/websocket-debug-stats.ts";
import { processWebSocketStream } from "./websocket/websocket-stream.ts";

// Public surface of the `@nycode/ai/api/openai-codex-responses` entry: the names callers import from this path.
export { CodexApiError, WebSocketCloseError } from "./codex-errors.ts";
export type {
	CodexRateLimitHeaders,
	OpenAICodexResponsesOptions,
	PrewarmOpenAICodexSessionOptions,
} from "./codex-types.ts";
export { extractCodexRateLimitHeaders } from "./response/rate-limits.ts";
export {
	getOpenAICodexWebSocketDebugStats,
	type OpenAICodexWebSocketDebugStats,
	resetOpenAICodexWebSocketDebugStats,
} from "./websocket/websocket-debug-stats.ts";
export { closeOpenAICodexWebSocketSessions, prewarmOpenAICodexSession } from "./websocket/websocket-session-pool.ts";

const DEFAULT_MAX_WEBSOCKET_PAYLOAD_BYTES = 8 * 1024 * 1024;

type SuccessfulAssistantMessage = AssistantMessage & { stopReason: "stop" | "length" | "toolUse" };

function assertSuccessfulOutput(output: AssistantMessage): asserts output is SuccessfulAssistantMessage {
	if (output.stopReason === "pending") {
		throw new Error("Codex stream ended without a stop reason");
	}
	if (output.stopReason === "error" || output.stopReason === "aborted") {
		throw new Error(output.errorMessage || "An unknown error occurred");
	}
}

export const stream: StreamFunction<"openai-codex-responses", OpenAICodexResponsesOptions> = (
	model: Model<"openai-codex-responses">,
	context: TranscriptContext,
	options?: OpenAICodexResponsesOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	const normalizedContext = resolveTranscript(context, model.compat?.supportsMidConvoSystemMessages);

	void (async () => {
		const configurationUpdateEffort = getConfigurationUpdateEffort(model, options);
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: "openai-codex-responses" as Api,
			provider: model.provider,
			model: model.id,
			...(configurationUpdateEffort === undefined ? {} : { providerThinkingLevel: configurationUpdateEffort }),
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: Date.now(),
		};

		try {
			let activeModel = model;
			let activeAdditionalHeaders = options?.headers;
			const initialApiKey = options?.apiKey;
			if (!initialApiKey) {
				throw new Error(`No API key for provider: ${activeModel.provider}`);
			}
			let activeApiKey: string = initialApiKey;

			let activeAccountId = extractAccountId(activeApiKey);
			let activeAuthRevision = computeAuthRevision(activeApiKey);
			// Turn-scoped sticky routing state (`x-codex-turn-state`): captured within this turn and
			// replayed only on same-turn retries/continuations/fallbacks; cleared on auth change.
			let turnState: string | undefined;
			let attemptedUnauthorizedRecovery = false;

			const grammarToolInputProperties = createGrammarToolInputProperties(
				getDeclaredTools(normalizedContext.messages),
				activeModel.compat?.supportsOpenAIGrammarTools ?? false,
			);
			const cacheSessionId = options?.cacheRetention === "none" ? undefined : options?.sessionId;
			const codexSessionId = clampOpenAIPromptCacheKey(cacheSessionId);
			let body = buildRequestBody(
				activeModel,
				normalizedContext,
				options,
				codexSessionId,
				grammarToolInputProperties,
				configurationUpdateEffort,
			);
			const nextBody = await options?.onPayload?.(body, activeModel);
			if (nextBody !== undefined) {
				body = orderResponsesRequestPayload(nextBody as RequestBody);
			}
			const websocketRequestId = codexSessionId || uuidv7();
			// Codex expects an originator on every request; it is not attribution.
			let identityHeaders = { originator: "nycode", ...getIdentityHeaders(activeModel, options?.identity) };
			let sseHeaders = buildSSEHeaders(
				identityHeaders,
				activeModel.headers,
				activeAdditionalHeaders,
				activeAccountId,
				activeApiKey,
				codexSessionId,
			);
			let websocketHeaders = buildWebSocketHeaders(
				identityHeaders,
				activeModel.headers,
				activeAdditionalHeaders,
				activeAccountId,
				activeApiKey,
				websocketRequestId,
			);

			const syncTurnStateHeaders = () => {
				if (turnState) {
					sseHeaders.set(CODEX_TURN_STATE_HEADER, turnState);
					websocketHeaders.set(CODEX_TURN_STATE_HEADER, turnState);
				} else {
					sseHeaders.delete(CODEX_TURN_STATE_HEADER);
					websocketHeaders.delete(CODEX_TURN_STATE_HEADER);
				}
			};

			const captureTurnState = (headersOrRecord: Headers | Readonly<Record<string, unknown>> | undefined) => {
				const extracted = readHeaderCaseInsensitive(headersOrRecord, CODEX_TURN_STATE_HEADER);
				if (extracted) {
					turnState = extracted;
					syncTurnStateHeaders();
				}
			};

			const rebuildAuthHeaders = () => {
				identityHeaders = { originator: "nycode", ...getIdentityHeaders(activeModel, options?.identity) };
				const hadZstdEncoding = sseHeaders.get("content-encoding") === "zstd";
				sseHeaders = buildSSEHeaders(
					identityHeaders,
					activeModel.headers,
					activeAdditionalHeaders,
					activeAccountId,
					activeApiKey,
					codexSessionId,
				);
				if (hadZstdEncoding) {
					sseHeaders.set("content-encoding", "zstd");
				}
				websocketHeaders = buildWebSocketHeaders(
					identityHeaders,
					activeModel.headers,
					activeAdditionalHeaders,
					activeAccountId,
					activeApiKey,
					websocketRequestId,
				);
				syncTurnStateHeaders();
			};

			const tryRecoverUnauthorized = async (): Promise<boolean> => {
				if (attemptedUnauthorizedRecovery || !options?.onUnauthorized || options.signal?.aborted) {
					return false;
				}
				attemptedUnauthorizedRecovery = true;
				const recovered = await options.onUnauthorized(options.signal);
				if (!recovered || options.signal?.aborted) {
					return false;
				}
				const nextApiKey = recovered.apiKey ?? activeApiKey;
				if (!nextApiKey) {
					return false;
				}
				if (recovered.baseUrl) {
					activeModel = { ...activeModel, baseUrl: recovered.baseUrl };
				}
				if (recovered.headers !== undefined) {
					activeAdditionalHeaders = recovered.headers;
				}
				activeApiKey = nextApiKey;
				activeAccountId = extractAccountId(activeApiKey);
				activeAuthRevision = computeAuthRevision(activeApiKey);
				// Never carry turn-state across an auth identity/token rotation.
				turnState = undefined;
				rebuildAuthHeaders();
				return true;
			};

			const bodyJson = JSON.stringify(body);
			const requestBytes = new TextEncoder().encode(bodyJson).byteLength;
			const maxWebSocketPayloadBytes = options?.maxWebSocketPayloadBytes ?? DEFAULT_MAX_WEBSOCKET_PAYLOAD_BYTES;
			const httpTimeoutMs = normalizeTimeoutMs(options?.timeoutMs);
			const websocketConnectTimeoutMs = normalizeTimeoutMs(options?.websocketConnectTimeoutMs);
			const transport = options?.transport || "auto";
			let startEmitted = false;
			const payloadOversizedForWebSocket =
				transport !== "sse" && maxWebSocketPayloadBytes > 0 && requestBytes > maxWebSocketPayloadBytes;
			const websocketDisabledForSession = transport !== "sse" && isWebSocketSseFallbackActive(cacheSessionId);
			if (websocketDisabledForSession || payloadOversizedForWebSocket) {
				recordWebSocketSseFallback(cacheSessionId);
			}

			if (transport !== "sse" && !websocketDisabledForSession && !payloadOversizedForWebSocket) {
				let websocketStarted = false;
				let retriedWebSocketConnectionLimit = false;
				let retriedMissingWebSocketContinuation = false;
				while (true) {
					websocketStarted = false;
					try {
						await processWebSocketStream(
							resolveCodexWebSocketUrl(activeModel.baseUrl),
							body,
							websocketHeaders,
							output,
							stream,
							activeModel,
							() => {
								websocketStarted = true;
								if (!startEmitted) {
									startEmitted = true;
									stream.push({ type: "start", partial: output });
								}
							},
							httpTimeoutMs,
							websocketConnectTimeoutMs,
							cacheSessionId,
							activeAccountId,
							activeAuthRevision,
							grammarToolInputProperties,
							options,
							captureTurnState,
						);

						if (options?.signal?.aborted) {
							throw new Error("Request was aborted");
						}
						recordWebSocketSuccess(cacheSessionId);
						assertSuccessfulOutput(output);
						stream.push({
							type: "done",
							reason: output.stopReason,
							message: output,
						});
						stream.end();
						return;
					} catch (error) {
						captureTurnState(extractErrorHeaders(error));
						const aborted = options?.signal?.aborted;
						if (!aborted && !websocketStarted && extractErrorStatus(error) === 401) {
							if (await tryRecoverUnauthorized()) {
								continue;
							}
							throw error;
						}
						const connectionLimitBeforeStart = !websocketStarted && isWebSocketConnectionLimitReachedError(error);
						const previousResponseNotFound = isPreviousResponseNotFoundError(error);
						if (!aborted && previousResponseNotFound && !retriedMissingWebSocketContinuation) {
							retriedMissingWebSocketContinuation = true;
							continue;
						}
						if (!aborted && connectionLimitBeforeStart && !retriedWebSocketConnectionLimit) {
							retriedWebSocketConnectionLimit = true;
							continue;
						}
						if (aborted || (isCodexNonTransportError(error) && !connectionLimitBeforeStart)) {
							throw error;
						}
						appendAssistantMessageDiagnostic(
							output,
							createAssistantMessageDiagnostic("provider_transport_failure", error, {
								configuredTransport: transport,
								...(websocketStarted ? {} : { fallbackTransport: "sse" }),
								eventsEmitted: websocketStarted,
								phase: websocketStarted ? "after_message_stream_start" : "before_message_stream_start",
								requestBytes,
							}),
						);
						recordWebSocketFailure(cacheSessionId, error);
						if (websocketStarted) {
							throw error;
						}
						recordWebSocketSseFallback(cacheSessionId);
						break;
					}
				}
			}

			// Compress the request body once for the SSE path. The Codex backend
			// decodes Content-Encoding: zstd; the WebSocket transport above sends the
			// uncompressed JSON frame, matching the official Codex client.
			const compressedBody = compressRequestBodyZstd(bodyJson);
			if (compressedBody) {
				sseHeaders.set("content-encoding", "zstd");
			}
			const sseBody: Uint8Array<ArrayBuffer> | string = compressedBody ?? bodyJson;

			// Fetch with retry logic for rate limits and transient errors
			let response: Response | undefined;
			let lastError: Error | undefined;
			const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;

			for (let attempt = 0; attempt <= maxRetries; attempt++) {
				if (options?.signal?.aborted) {
					throw new Error("Request was aborted");
				}

				try {
					syncTurnStateHeaders();
					const headerTimeoutSignal =
						httpTimeoutMs !== undefined && httpTimeoutMs > 0 ? AbortSignal.timeout(httpTimeoutMs) : undefined;
					const combinedSignal = combineAbortSignals([options?.signal, headerTimeoutSignal]);
					try {
						response = await (options?.fetch ?? globalThis.fetch)(resolveCodexUrl(activeModel.baseUrl), {
							method: "POST",
							headers: sseHeaders,
							body: sseBody,
							...(combinedSignal.signal ? { signal: combinedSignal.signal } : {}),
						});
					} catch (error) {
						if (headerTimeoutSignal?.aborted && !options?.signal?.aborted) {
							throw new Error(`Codex SSE response headers timed out after ${httpTimeoutMs}ms`);
						}
						throw error;
					} finally {
						combinedSignal.cleanup();
					}
					captureTurnState(response.headers);
					const responseHeaderRecord = headersToRecord(response.headers);
					await options?.onResponse?.({ status: response.status, headers: responseHeaderRecord }, activeModel);
					await notifyCodexRateLimitHeaders(responseHeaderRecord, activeModel, options?.onCodexRateLimits);

					if (response.ok) {
						break;
					}

					if (response.status === 401 && (await tryRecoverUnauthorized())) {
						await response.body?.cancel().catch(() => {});
						attempt -= 1;
						continue;
					}

					const errorText = await readBoundedErrorResponse(
						response,
						options?.signal ? { signal: options.signal } : {},
					);
					if (attempt < maxRetries && isRetryableError(response.status, errorText)) {
						const retryAfterDelayMs = getRetryAfterDelayMs(response.headers);
						const delayMs =
							retryAfterDelayMs === undefined
								? BASE_DELAY_MS * 2 ** attempt
								: validateRetryDelayMs(retryAfterDelayMs, options);

						await sleep(delayMs, options?.signal);
						continue;
					}

					const info = parseErrorResponseText(errorText, response.status, response.statusText);
					throw new CodexApiError(info.friendlyMessage || info.message, {
						status: response.status,
						headers: response.headers,
					});
				} catch (error) {
					if (error instanceof Error) {
						if (error.name === "AbortError" || error.message === "Request was aborted") {
							throw new Error("Request was aborted");
						}
					}
					lastError = error instanceof Error ? error : new Error(String(error));
					// Network errors are retryable (HTTP errors already decided above throw CodexApiError)
					if (
						attempt < maxRetries &&
						!(lastError instanceof RetryDelayExceededError) &&
						!(lastError instanceof CodexApiError) &&
						!lastError.message.includes("usage limit")
					) {
						const delayMs = BASE_DELAY_MS * 2 ** attempt;
						await sleep(delayMs, options?.signal);
						continue;
					}
					throw lastError;
				}
			}

			if (!response?.ok) {
				throw lastError ?? new Error("Failed after retries");
			}

			if (!response.body) {
				throw new Error("No response body");
			}

			if (!startEmitted) {
				startEmitted = true;
				stream.push({ type: "start", partial: output });
			}
			await processStream(response, output, stream, activeModel, grammarToolInputProperties, options);

			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			assertSuccessfulOutput(output);
			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = formatProviderError(normalizeProviderError(error));
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<"openai-codex-responses", SimpleStreamOptions> = (
	model: Model<"openai-codex-responses">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	const apiKey = options?.apiKey;
	if (!apiKey) {
		throw new Error(`No API key for provider: ${model.provider}`);
	}

	const base = {
		...buildBaseOptions(model, context, options, apiKey),
		...(options?.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
	} satisfies OpenAICodexResponsesOptions;
	const clampedReasoning = options?.reasoning ? clampThinkingLevel(model, options.reasoning) : "off";
	// Off is sent as effort none, so with configuration_update items switching to it keeps the cache.
	const reasoningEffort = clampedReasoning !== "off" ? clampedReasoning : model.reasoning ? "none" : undefined;

	return stream(model, context, {
		...base,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
	} satisfies OpenAICodexResponsesOptions);
};
