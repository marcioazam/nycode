// Anthropic Messages streaming entry points. Public surface of `@nycode/ai/api/anthropic-messages`.

import Anthropic from "@anthropic-ai/sdk";
import type {
	BetaInputTransformation,
	BetaStopReason,
	MessageCreateParamsStreaming,
	BetaRefusalStopDetails as RefusalStopDetails,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { calculateCost } from "../../models/models.ts";
import type {
	AnthropicContextManagementAppliedEdit,
	AnthropicContextManagementDiagnostic,
} from "../../types/anthropic-context-management.ts";
import type { JsonObject } from "../../types/json.ts";
import type { AssistantMessage, StopReason } from "../../types/messages.ts";
import type { Api, Model } from "../../types/model-types.ts";
import type { SimpleStreamOptions, StreamFunction } from "../../types/request-options.ts";
import { appendAssistantMessageDiagnostic } from "../../utils/errors/diagnostics.ts";
import { withCauseDetail } from "../../utils/errors/error-body.ts";
import { headersToRecord } from "../../utils/http/headers.ts";
import { ToolCallArgumentsStream } from "../../utils/json/streaming-json.ts";
import { retryProviderRequest } from "../../utils/retry/provider-retry.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import { getCurrentTools, resolveTranscript, type TranscriptContext } from "../../utils/transcript.ts";
import {
	applyOpenRouterReportedCost,
	isOpenRouterModel,
	type OpenRouterUsageAccounting,
} from "../../utils/usage/openrouter-cost.ts";
import { buildCopilotDynamicHeaders, hasCopilotVisionInput } from "../github-copilot-headers.ts";
import { adjustMaxTokensForThinking, buildBaseOptions, fitOutputTokensToContextWindow } from "../simple-options.ts";
import {
	hasExceededStrictToolLimits,
	isStrictToolLimitErrorMessage,
	markStrictToolLimitsExceeded,
} from "../strict-tool-limits.ts";
import {
	extractContextManagementAppliedEdits,
	isContextManagementDisabledForSession,
	isContextManagementRejection,
	markContextManagementDisabled,
} from "./anthropic-context-management.ts";
import { type AnthropicEffort, fromClaudeCodeName } from "./anthropic-convert.ts";
import {
	type PreparedThreadRequest,
	prepareThreadRequest,
	recordThreadReply,
	sendThreadRequest,
	type ThreadedParams,
} from "./anthropic-message-threads.ts";
import {
	type AnthropicOptions,
	buildParams,
	getAnthropicCompat,
	resolveCacheRetention,
	resolveEffectivePricingModel,
} from "./anthropic-request-params.ts";
import {
	assertRequestAuth,
	createClient,
	getAnthropicFederation,
	iterateAnthropicEvents,
} from "./anthropic-transport.ts";

export { isContextManagementDisabledForSession } from "./anthropic-context-management.ts";
export type { AnthropicEffort } from "./anthropic-convert.ts";
export type { AnthropicOptions, AnthropicThinkingDisplay } from "./anthropic-request-params.ts";

export const stream: StreamFunction<"anthropic-messages", AnthropicOptions> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: AnthropicOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	const compat = getAnthropicCompat(model);
	const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);
	const currentTools = getCurrentTools(normalizedContext.messages);

	void (async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api as Api,
			provider: model.provider,
			model: model.id,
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

		const streamEnded = new AbortController();

		try {
			let client: Anthropic;
			let isOAuth: boolean;
			let usageModel = model;
			let inputTransformations: BetaInputTransformation[] | undefined;
			let contextManagementAppliedEdits: AnthropicContextManagementAppliedEdit[] | undefined;
			const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
			const cacheSessionId = cacheRetention === "none" ? undefined : options?.sessionId;
			// Session whose requests may use threads; undefined when threads don't apply. Sessions where
			// the endpoint rejected threads ("off") still send the threads beta, which the resend that
			// turned them off was accepted with; `prepareThreadRequest()` just sends no `thread`.
			const threadSessionId = compat.supportsMessageThreads ? cacheSessionId : undefined;

			if (options?.client) {
				client = options.client;
				isOAuth = false;
			} else {
				const apiKey = options?.apiKey;
				const federation = getAnthropicFederation(model, apiKey, options?.headers, options?.env);
				if (!federation) assertRequestAuth(model.provider, apiKey, options?.headers);

				let copilotDynamicHeaders: Record<string, string> | undefined;
				if (model.provider === "github-copilot") {
					const hasImages = hasCopilotVisionInput(normalizedContext.messages);
					copilotDynamicHeaders = buildCopilotDynamicHeaders({
						messages: normalizedContext.messages,
						hasImages,
					});
				}

				const created = createClient(
					model,
					apiKey,
					options?.headers,
					options?.fetch,
					copilotDynamicHeaders,
					cacheSessionId,
					federation,
					options?.identity,
				);
				client = created.client;
				isOAuth = created.isOAuthToken;
			}
			const requestOptions = {
				...(options?.signal ? { signal: options.signal } : {}),
				...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
				maxRetries: 0,
			};
			const send = (body: ThreadedParams) =>
				retryProviderRequest(() => client.beta.messages.create(body, requestOptions).asResponse(), {
					// Absent stays absent: ProviderRetryOptions does not accept `undefined` values.
					...(options?.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
					...(options?.maxRetryDelayMs === undefined ? {} : { maxRetryDelayMs: options.maxRetryDelayMs }),
					...(options?.signal === undefined ? {} : { signal: options.signal }),
					...(options?.onResponse === undefined
						? {}
						: { onErrorResponse: (errorResponse) => options.onResponse?.(errorResponse, model) }),
				});
			let disablePreferredStrictTools = hasExceededStrictToolLimits(options?.sessionId);
			let disableContextManagement = isContextManagementDisabledForSession(options?.sessionId);
			let response: Response;
			let params: MessageCreateParamsStreaming;
			// The thread request that produced the response; undefined when no `thread` was sent.
			let thread: PreparedThreadRequest | undefined;
			for (;;) {
				options?.signal?.throwIfAborted();
				const built = buildParams(model, normalizedContext, isOAuth, options, {
					disablePreferredStrictTools,
					disableContextManagement,
					messageThreads: threadSessionId !== undefined,
				});
				if (built.providerThinkingLevel) output.providerThinkingLevel = built.providerThinkingLevel;
				params = built.params;
				const nextParams = await options?.onPayload?.(params, model);
				if (nextParams !== undefined) {
					params = { ...(nextParams as MessageCreateParamsStreaming), stream: true };
				}
				const prepared =
					threadSessionId !== undefined && options?.disableContinuation !== true
						? prepareThreadRequest(model, threadSessionId, params)
						: undefined;
				try {
					const sent = prepared
						? await sendThreadRequest(prepared, params, send, output, options?.signal)
						: { response: await send(params), thread: undefined };
					response = sent.response;
					thread = sent.thread;
					break;
				} catch (error) {
					// Only downgrade a rejected request, never an already-started stream.
					if (
						!options?.signal?.aborted &&
						!disableContextManagement &&
						built.hasContextManagement &&
						error instanceof Anthropic.APIError &&
						isContextManagementRejection(error)
					) {
						disableContextManagement = true;
						markContextManagementDisabled(options?.sessionId);
						appendAssistantMessageDiagnostic(output, {
							type: "anthropic_context_management_fallback",
							timestamp: Date.now(),
							error: { message: error.message },
							details: { reason: "context_management_rejected" },
						});
						continue;
					}
					if (
						options?.signal?.aborted ||
						disablePreferredStrictTools ||
						!built.hasPreferredStrictTools ||
						!(error instanceof Anthropic.APIError) ||
						error.status !== 400 ||
						error.type !== "invalid_request_error" ||
						!isStrictToolLimitErrorMessage(error.message)
					) {
						throw error;
					}
					disablePreferredStrictTools = true;
					markStrictToolLimitsExceeded(options?.sessionId);
					appendAssistantMessageDiagnostic(output, {
						type: "anthropic_strict_tools_fallback",
						timestamp: Date.now(),
						error: { message: error.message },
						details: { reason: "strict_tool_limits_exceeded" },
					});
				}
			}
			await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);
			stream.push({ type: "start", partial: output });

			// Stream state per Anthropic block index, kept off the content blocks so it never reaches partials.
			const openBlocks = new Map<number, { contentIndex: number; arguments?: ToolCallArgumentsStream }>();
			const openBlock = (anthropicIndex: number) => {
				const open = openBlocks.get(anthropicIndex);
				if (open === undefined) return undefined;
				const block = output.content[open.contentIndex];
				// `content` only grows and an open block's index is the one it was pushed at.
				if (block === undefined) throw new Error(`Anthropic stream state lost content block ${open.contentIndex}`);
				return { ...open, block };
			};

			// Aborted when this function ends, so the body reader is cancelled even when a stalled read keeps
			// the idle-timeout wrapper from closing the source generator.
			const eventSignal = options?.signal
				? AbortSignal.any([options.signal, streamEnded.signal])
				: streamEnded.signal;
			for await (const event of withEnvStreamIdleTimeout(
				iterateAnthropicEvents(response, eventSignal),
				options?.env,
				options?.signal,
			)) {
				await options?.onProviderStreamEvent?.(event, model);
				if (event.type === "message_start") {
					output.responseId = event.message.id;
					const transformations = event.message.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					const startAppliedEdits = extractContextManagementAppliedEdits(event.message.context_management);
					if (startAppliedEdits) contextManagementAppliedEdits = startAppliedEdits;
					const responseModel = event.message.model;
					if (responseModel !== model.id) output.responseModel = responseModel;
					usageModel = resolveEffectivePricingModel(model, responseModel, options);
					// Capture initial token usage from message_start event
					// This ensures we have input token counts even if the stream is aborted early
					output.usage.input = event.message.usage.input_tokens || 0;
					output.usage.output = event.message.usage.output_tokens || 0;
					output.usage.cacheRead = event.message.usage.cache_read_input_tokens || 0;
					output.usage.cacheWrite = event.message.usage.cache_creation_input_tokens || 0;
					output.usage.cacheWrite1h = event.message.usage.cache_creation?.ephemeral_1h_input_tokens || 0;
					// Anthropic doesn't provide total_tokens, compute from components
					output.usage.totalTokens =
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
				} else if (event.type === "content_block_start") {
					if (event.content_block.type === "fallback") {
						if (output.content.length > 0) {
							throw new Error("Anthropic performed an unsupported mid-output model fallback");
						}
						continue;
					}
					if (event.content_block.type === "text") {
						output.content.push({ type: "text", text: event.content_block.text ?? "" });
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "text_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "thinking") {
						output.content.push({
							type: "thinking",
							thinking: event.content_block.thinking ?? "",
							thinkingSignature: event.content_block.signature ?? "",
						});
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "redacted_thinking") {
						output.content.push({
							type: "thinking",
							thinking: "[Reasoning redacted]",
							thinkingSignature: event.content_block.data,
							redacted: true,
						});
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "tool_use") {
						output.content.push({
							type: "toolCall",
							id: event.content_block.id,
							name: isOAuth
								? fromClaudeCodeName(event.content_block.name, currentTools)
								: event.content_block.name,
							arguments: (event.content_block.input as JsonObject | undefined) ?? {},
						});
						openBlocks.set(event.index, {
							contentIndex: output.content.length - 1,
							arguments: new ToolCallArgumentsStream(),
						});
						stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
					}
				} else if (event.type === "content_block_delta") {
					const open = openBlock(event.index);
					if (event.delta.type === "text_delta") {
						if (open?.block.type === "text") {
							open.block.text += event.delta.text;
							stream.push({
								type: "text_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.text,
								partial: output,
							});
						}
					} else if (event.delta.type === "thinking_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinking += event.delta.thinking;
							stream.push({
								type: "thinking_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.thinking,
								partial: output,
							});
						}
					} else if (event.delta.type === "input_json_delta") {
						if (open?.block.type === "toolCall" && open.arguments !== undefined) {
							open.block.arguments = open.arguments.append(event.delta.partial_json);
							stream.push({
								type: "toolcall_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.partial_json,
								partial: output,
							});
						}
					} else if (event.delta.type === "signature_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinkingSignature = open.block.thinkingSignature || "";
							open.block.thinkingSignature += event.delta.signature;
						}
					}
				} else if (event.type === "content_block_stop") {
					const open = openBlock(event.index);
					openBlocks.delete(event.index);
					if (open) {
						const { block, contentIndex: index } = open;
						if (block.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: index,
								content: block.text,
								partial: output,
							});
						} else if (block.type === "thinking") {
							stream.push({
								type: "thinking_end",
								contentIndex: index,
								content: block.thinking,
								partial: output,
							});
						} else if (block.type === "toolCall" && open.arguments !== undefined) {
							Object.assign(block, open.arguments.finish());
							stream.push({
								type: "toolcall_end",
								contentIndex: index,
								toolCall: block,
								partial: output,
							});
						}
					}
				} else if (event.type === "message_delta") {
					const transformations = event.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					const deltaAppliedEdits = extractContextManagementAppliedEdits(event.context_management);
					if (deltaAppliedEdits) contextManagementAppliedEdits = deltaAppliedEdits;
					if (event.delta.stop_details) {
						output.stopDetails = {
							type: event.delta.stop_details.type,
							category: event.delta.stop_details.category ?? null,
							explanation: event.delta.stop_details.explanation ?? null,
						};
					}
					if (event.delta.stop_reason) {
						output.rawStopReason = event.delta.stop_reason;
						const stopReasonResult = mapStopReason(event.delta.stop_reason, event.delta.stop_details);
						output.stopReason = stopReasonResult.stopReason;
						if (stopReasonResult.errorMessage) {
							output.errorMessage = stopReasonResult.errorMessage;
						}
					}
					// Only update usage fields if present (not null).
					// Preserves input_tokens from message_start when proxies omit it in message_delta.
					if (event.usage) {
						if (event.usage.input_tokens != null) {
							output.usage.input = event.usage.input_tokens;
						}
						if (event.usage.output_tokens != null) {
							output.usage.output = event.usage.output_tokens;
						}
						if (event.usage.cache_read_input_tokens != null) {
							output.usage.cacheRead = event.usage.cache_read_input_tokens;
						}
						if (event.usage.cache_creation_input_tokens != null) {
							output.usage.cacheWrite = event.usage.cache_creation_input_tokens;
						}
						// Vercel AI Gateway includes the TTL breakdown in deltas, though the SDK only types it on message_start.
						const cacheCreation = (
							event.usage as typeof event.usage & { cache_creation?: { ephemeral_1h_input_tokens?: number } }
						).cache_creation;
						if (cacheCreation?.ephemeral_1h_input_tokens != null) {
							output.usage.cacheWrite1h = cacheCreation.ephemeral_1h_input_tokens;
						}
						// Anthropic reports reasoning tokens as a subset of output tokens.
						const thinkingTokens = event.usage.output_tokens_details?.thinking_tokens;
						if (thinkingTokens != null) {
							output.usage.reasoning = thinkingTokens;
						}
					}
					// Anthropic doesn't provide total_tokens, compute from components
					output.usage.totalTokens =
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
					if (isOpenRouterModel(model) && event.usage) {
						// OpenRouter adds billing fields to streamed message_delta usage at runtime,
						// although its OpenAPI schema and the Anthropic SDK do not type those fields.
						applyOpenRouterReportedCost(
							output.usage,
							event.usage as typeof event.usage & OpenRouterUsageAccounting,
						);
					}
				}
			}

			streamEnded.abort();
			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "pending") {
				throw new Error("Anthropic stream ended without a stop reason");
			}
			if (output.stopReason === "aborted" || output.stopReason === "error") {
				throw new Error(output.errorMessage || "An unknown error occurred");
			}
			const hadContextManagementEdits =
				contextManagementAppliedEdits !== undefined && contextManagementAppliedEdits.length > 0;
			if (thread && !hadContextManagementEdits) {
				recordThreadReply(model, thread, params, output, isOAuth, compat.allowEmptySignature);
			}
			if (hadContextManagementEdits && contextManagementAppliedEdits) {
				const diagnostic: AnthropicContextManagementDiagnostic = {
					type: "anthropic_context_management",
					timestamp: Date.now(),
					appliedEdits: contextManagementAppliedEdits,
					details: {
						appliedEdits: contextManagementAppliedEdits.map((edit) => ({
							type: edit.type,
							...(edit.clearedToolUses !== undefined ? { clearedToolUses: edit.clearedToolUses } : {}),
							...(edit.clearedThinkingTurns !== undefined
								? { clearedThinkingTurns: edit.clearedThinkingTurns }
								: {}),
							clearedInputTokens: edit.clearedInputTokens,
						})),
					},
				};
				appendAssistantMessageDiagnostic(output, diagnostic);
			}
			if (inputTransformations && inputTransformations.length > 0) {
				appendAssistantMessageDiagnostic(output, {
					type: "anthropic_input_transformations",
					timestamp: Date.now(),
					details: {
						transformations: inputTransformations.map((transformation) => ({
							type: transformation.type ?? undefined,
							path: transformation.path ?? undefined,
							reason: transformation.reason ?? undefined,
						})),
					},
				});
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			streamEnded.abort();
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? formatAnthropicProviderError(error) : JSON.stringify(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

interface AnthropicErrorDetail {
	type?: string | undefined;
	message?: string | undefined;
	requestId?: string | undefined;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** Read Anthropic's `{type: "error", error: {type, message}, request_id}` body without trusting the wire shape. */
function anthropicErrorDetail(body: unknown): AnthropicErrorDetail | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const outer = body as Record<string, unknown>;
	const inner =
		typeof outer.error === "object" && outer.error !== null ? (outer.error as Record<string, unknown>) : outer;
	const detail = {
		type: nonEmptyString(inner.type),
		message: nonEmptyString(inner.message),
		requestId: nonEmptyString(outer.request_id),
	};
	return detail.type || detail.message || detail.requestId ? detail : undefined;
}

function formatAnthropicErrorDetail(status: number | undefined, detail: AnthropicErrorDetail): string {
	const label = [status === undefined ? undefined : String(status), detail.type]
		.filter((part) => part !== undefined)
		.join(" ");
	const formatted = label && detail.message ? `${label}: ${detail.message}` : (detail.message ?? label);
	if (!detail.requestId) return formatted;
	return formatted ? `${formatted} (request_id: ${detail.requestId})` : `request_id: ${detail.requestId}`;
}

function parseAnthropicErrorText(message: string): AnthropicErrorDetail | undefined {
	if (!message.trimStart().startsWith("{")) return undefined;
	try {
		return anthropicErrorDetail(JSON.parse(message));
	} catch {
		return undefined;
	}
}

interface AnthropicApiFailure {
	error: Error;
	status?: number | undefined;
	detail: AnthropicErrorDetail;
}

/** Find an Anthropic SDK HTTP error in the cause chain structurally: test doubles and bundled SDK copies count too. */
function findAnthropicApiFailure(error: Error): AnthropicApiFailure | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
		const shape = current as Error & { error?: unknown; status?: unknown; requestID?: unknown };
		const wireDetail = anthropicErrorDetail(shape.error);
		if (wireDetail) {
			const requestId = wireDetail.requestId ?? nonEmptyString(shape.requestID);
			return {
				error: current,
				...(typeof shape.status === "number" ? { status: shape.status } : {}),
				detail: { ...wireDetail, ...(requestId !== undefined ? { requestId } : {}) },
			};
		}
		current = current.cause;
	}
	return undefined;
}

/**
 * Anthropic SDK errors stringify the whole response body (`429 {"type":"error",...}`). Keep the status,
 * machine type, provider message and request id, drop the JSON noise, and preserve connection causes.
 */
function formatAnthropicProviderError(error: Error): string {
	const apiFailure = findAnthropicApiFailure(error);
	if (apiFailure) {
		const concise = formatAnthropicErrorDetail(apiFailure.status, apiFailure.detail);
		if (apiFailure.error === error) return concise;
		const message = withCauseDetail(error);
		return apiFailure.error.message && message.includes(apiFailure.error.message)
			? message.replace(apiFailure.error.message, concise)
			: `${message}: ${concise}`;
	}
	const streamDetail = parseAnthropicErrorText(error.message);
	if (streamDetail) return formatAnthropicErrorDetail(undefined, streamDetail);
	return withCauseDetail(error);
}

/**
 * Map ThinkingLevel to Anthropic effort levels for adaptive thinking.
 * Note: effort "max" is available on all adaptive-thinking Claude models, while native
 * "xhigh" is only available on Opus 4.7/4.8, Sonnet 5, and Fable 5.
 */
function mapThinkingLevelToEffort(
	model: Model<"anthropic-messages">,
	level: SimpleStreamOptions["reasoning"],
): AnthropicEffort {
	const mapped = level ? model.thinkingLevelMap?.[level] : undefined;
	if (typeof mapped === "string") return mapped as AnthropicEffort;

	switch (level) {
		case "minimal":
		case "low":
			return "low";
		case "medium":
			return "medium";
		case "high":
			return "high";
		default:
			return "high";
	}
}

export const streamSimple: StreamFunction<"anthropic-messages", SimpleStreamOptions> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	if (!getAnthropicFederation(model, options?.apiKey, options?.headers, options?.env)) {
		assertRequestAuth(model.provider, options?.apiKey, options?.headers);
	}

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		// `exactOptionalPropertyTypes`: AnthropicOptions is a public contract type, so absent stays absent.
		...(options?.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
		...(options?.fallbackModels === undefined ? {} : { fallbackModels: options.fallbackModels }),
		...(options?.contextManagement === undefined ? {} : { contextManagement: options.contextManagement }),
	} satisfies AnthropicOptions;
	if (!options?.reasoning) {
		return stream(model, context, {
			...base,
			thinkingEnabled: false,
		} satisfies AnthropicOptions);
	}

	// For models with adaptive thinking: use an effort level.
	// For older models: use budget-based thinking.
	if (model.compat?.forceAdaptiveThinking === true) {
		const effort = mapThinkingLevelToEffort(model, options.reasoning);
		return stream(model, context, {
			...base,
			thinkingEnabled: true,
			effort,
		} satisfies AnthropicOptions);
	}

	// Undefined means the caller did not request an output cap; let the helper use the model cap.
	// Do not coerce to 0 here, or the thinking budget would become the entire max_tokens value.
	const adjusted = adjustMaxTokensForThinking(
		base.maxTokens,
		model.maxTokens,
		options.reasoning,
		options.thinkingBudgets,
	);

	const fit = fitOutputTokensToContextWindow(model, context, adjusted.maxTokens, adjusted.thinkingBudget);
	if (fit.kind !== "thinking") {
		return stream(model, context, {
			...base,
			maxTokens: fit.maxTokens,
			thinkingEnabled: false,
		} satisfies AnthropicOptions);
	}
	return stream(model, context, {
		...base,
		maxTokens: fit.maxTokens,
		thinkingEnabled: true,
		thinkingBudgetTokens: fit.thinkingBudgetTokens,
	} satisfies AnthropicOptions);
};

function mapStopReason(
	reason: BetaStopReason | string,
	stopDetails?: RefusalStopDetails | null,
): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case "end_turn":
			return { stopReason: "stop" };
		case "max_tokens":
		case "model_context_window_exceeded": // The reply is cut short by the context window: a length stop too.
			return { stopReason: "length" };
		case "tool_use":
			return { stopReason: "toolUse" };
		case "refusal":
			return {
				stopReason: "error",
				errorMessage: stopDetails?.explanation || `The model refused to complete the request`,
			};
		case "pause_turn": // Stop is good enough -> resubmit
		case "compaction": // `pause_after_compaction`: the turn pauses after the compaction block, like pause_turn.
			return { stopReason: "stop" };
		case "stop_sequence":
			return { stopReason: "stop" }; // We don't supply stop sequences, so this should never happen
		case "sensitive": // Content flagged by safety filters (not yet in SDK types)
			return { stopReason: "error", errorMessage: "Provider stopped with: sensitive" };
		default:
			// Handle unknown stop reasons gracefully (API may add new values)
			throw new Error(`Unhandled stop reason: ${reason}`);
	}
}
