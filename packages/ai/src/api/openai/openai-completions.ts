import OpenAI from "openai";
import { clampThinkingLevel } from "../../models/models.ts";
import type { AssistantMessage, TextContent, ThinkingContent, ToolCall } from "../../types/messages.ts";
import type { Model } from "../../types/model-types.ts";
import type { ProviderHeaders, SimpleStreamOptions, StreamFunction } from "../../types/request-options.ts";
import { formatProviderError, normalizeProviderError } from "../../utils/errors/error-body.ts";
import { headersToRecord } from "../../utils/http/headers.ts";
import { type ClientIdentity, getIdentityHeaders } from "../../utils/identity.ts";
import { ToolCallArgumentsStream } from "../../utils/json/streaming-json.ts";
import { retryProviderRequest } from "../../utils/retry/provider-retry.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import {
	applyOpenRouterNativeFinishReason,
	flagOpenRouterEmptyStop,
	readOpenRouterNativeFinishReason,
} from "../../utils/stream/openrouter-finish-reason.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import { getDeclaredTools, resolveTranscript, type TranscriptContext } from "../../utils/transcript.ts";
import { isOpenRouterModel } from "../../utils/usage/openrouter-cost.ts";
import {
	appendGrammarToolInputJsonDelta,
	closeGrammarToolInputJson,
	createGrammarToolInputProperties,
	type GrammarToolInputJsonBuffer,
} from "../constrained-sampling.ts";
import { buildCopilotDynamicHeaders, hasCopilotVisionInput } from "../github-copilot-headers.ts";
import { buildBaseOptions } from "../simple-options.ts";
import { buildParams } from "./completions/build-params.ts";
import { mapStopReason, parseChunkUsage, type RawChunkUsage } from "./completions/chunk-parsing.ts";
import { getCompat, type ResolvedOpenAICompletionsCompat } from "./completions/compat.ts";
import type { OpenAICompletionsOptions } from "./completions/options.ts";
import {
	appendOpenAIReasoningDetail,
	encodeThinkingSignature,
	OPENAI_COMPLETIONS_REASONING_FIELDS,
	type OpenAICompletionsReasoningField,
	type OpenAIReasoningDetail,
	parseOpenAIReasoningDetail,
} from "./completions/reasoning/reasoning-details.ts";
import { buildRetryOptions, getClientApiKey, resolveCacheRetention } from "./request/openai-request-options.ts";

// Public entry point (package.json exports "./api/openai-completions"): these names stay exported here; code inside
// the package imports them from ./completions/ directly.
export { convertMessages } from "./completions/convert-messages.ts";
export type { ConvertCompletionsMessagesOptions, OpenAICompletionsOptions } from "./completions/options.ts";

export const stream: StreamFunction<"openai-completions", OpenAICompletionsOptions> = (
	model: Model<"openai-completions">,
	context: TranscriptContext,
	options?: OpenAICompletionsOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	const normalizedContext = resolveTranscript(context, getCompat(model).supportsMidConvoSystemMessages);

	void (async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api,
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

		// `reasoning_details` and `reasoning_opaque` are replay metadata, not user-visible stream deltas.
		// Keep them in memory during streaming and serialize once when the block is finalized.
		let streamedReasoningDetails: OpenAIReasoningDetail[] | undefined;
		let streamedReasoningField: OpenAICompletionsReasoningField | undefined;
		// Copilot sends one opaque value per reasoning segment; like its VS Code client, the latest one is
		// replayed with the concatenated reasoning text.
		let streamedReasoningOpaque: string | undefined;
		// Without either, the block keeps the reasoning field name it was created with.
		const applyStreamedReplayData = (block: ThinkingContent): void => {
			if (streamedReasoningDetails !== undefined) {
				block.thinkingSignature = encodeThinkingSignature({ kind: "details", details: streamedReasoningDetails });
			} else if (streamedReasoningOpaque !== undefined) {
				block.thinkingSignature = encodeThinkingSignature({
					kind: "opaque",
					...(streamedReasoningField === undefined ? {} : { field: streamedReasoningField }),
					opaque: streamedReasoningOpaque,
				});
			}
		};

		try {
			let activeModel = model;
			let activeHeaders = options?.headers;
			let activeApiKey = getClientApiKey(activeModel.provider, options?.apiKey, activeHeaders);
			const compat = getCompat(activeModel);
			const grammarToolInputProperties = createGrammarToolInputProperties(
				getDeclaredTools(normalizedContext.messages),
				compat.supportsOpenAIGrammarTools,
			);
			const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
			const cacheSessionId = cacheRetention === "none" ? undefined : options?.sessionId;
			let client = createClient(
				activeModel,
				normalizedContext,
				activeApiKey,
				activeHeaders,
				options?.identity,
				options?.fetch,
				cacheSessionId,
				compat,
			);
			let params = buildParams(
				activeModel,
				normalizedContext,
				options,
				compat,
				cacheRetention,
				grammarToolInputProperties,
			);
			const nextParams = await options?.onPayload?.(params, activeModel);
			if (nextParams !== undefined) {
				params = nextParams as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;
			}
			const requestOptions = {
				...(options?.signal ? { signal: options.signal } : {}),
				...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
				maxRetries: 0,
			};
			const { data: openaiStream, response } = await retryProviderRequest(
				() => client.chat.completions.create(params, requestOptions).withResponse(),
				buildRetryOptions(
					options,
					options?.onUnauthorized
						? async (retrySignal) => {
								const recovered = await options.onUnauthorized?.(retrySignal);
								if (!recovered) return false;
								if (recovered.baseUrl) {
									activeModel = { ...activeModel, baseUrl: recovered.baseUrl };
								}
								if (recovered.headers !== undefined) {
									activeHeaders = recovered.headers;
								}
								activeApiKey = getClientApiKey(
									activeModel.provider,
									recovered.apiKey ?? options.apiKey,
									activeHeaders,
								);
								client = createClient(
									activeModel,
									normalizedContext,
									activeApiKey,
									activeHeaders,
									options?.identity,
									options?.fetch,
									cacheSessionId,
									compat,
								);
								return true;
							}
						: undefined,
					(errorResponse) => options?.onResponse?.(errorResponse, model),
				),
			);
			await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);
			stream.push({ type: "start", partial: output });

			// Stream state of a tool call, kept off the content block so it never reaches partials: JSON arguments, or
			// the input of a grammar (custom) tool.
			type ToolCallInput =
				| { readonly kind: "json"; readonly arguments: ToolCallArgumentsStream }
				| { readonly kind: "custom"; readonly property: string; readonly buffer: GrammarToolInputJsonBuffer };
			type ToolCallState = { streamIndex: number | undefined; input: ToolCallInput };
			type StreamingBlock = TextContent | ThinkingContent | ToolCall;
			type StreamingToolCallDelta = {
				index?: number;
				id?: string;
				type?: string;
				function?: { name?: string; arguments?: string };
				custom?: { name?: string; input?: string };
			};

			let textBlock: TextContent | null = null;
			let thinkingBlock: ThinkingContent | null = null;
			let hasFinishReason = false;
			const isOpenRouter = isOpenRouterModel(model);
			// OpenRouter's native_finish_reason, only ever set for OpenRouter models, so the checks on it below
			// are OpenRouter-only. Kept across chunks so a trailing chunk that repeats finish_reason without it
			// does not drop it.
			let nativeFinishReason: string | undefined;
			const toolCallBlocksByIndex = new Map<number, ToolCall>();
			const toolCallBlocksById = new Map<string, ToolCall>();
			const toolCallStates = new Map<ToolCall, ToolCallState>();
			const blocks = output.content as StreamingBlock[];
			const getContentIndex = (block: StreamingBlock) => blocks.indexOf(block);
			// Every tool call block gets its state when it is created and loses it only in finishBlock, once per block.
			const getToolCallState = (block: ToolCall): ToolCallState => {
				const state = toolCallStates.get(block);
				if (state === undefined) throw new Error("Internal error: tool call block without stream state");
				return state;
			};
			const customInput = (property: string): ToolCallInput => ({
				kind: "custom",
				property,
				buffer: { input: "", started: false, closed: false },
			});
			const finishBlock = (block: StreamingBlock) => {
				const contentIndex = getContentIndex(block);
				if (contentIndex === -1) {
					return;
				}
				if (block.type === "text") {
					stream.push({
						type: "text_end",
						contentIndex,
						content: block.text,
						partial: output,
					});
				} else if (block.type === "thinking") {
					applyStreamedReplayData(block);
					stream.push({
						type: "thinking_end",
						contentIndex,
						content: block.thinking,
						partial: output,
					});
				} else if (block.type === "toolCall") {
					const input = getToolCallState(block).input;
					toolCallStates.delete(block);
					if (input.kind === "custom") {
						const delta = closeGrammarToolInputJson(input.buffer, input.property, undefined);
						if (delta !== undefined) {
							stream.push({
								type: "toolcall_delta",
								contentIndex,
								delta,
								partial: output,
							});
						}
					} else {
						Object.assign(block, input.arguments.finish());
					}
					stream.push({
						type: "toolcall_end",
						contentIndex,
						toolCall: block,
						partial: output,
					});
				}
			};
			const ensureTextBlock = () => {
				if (!textBlock) {
					textBlock = { type: "text", text: "" };
					blocks.push(textBlock);
					stream.push({ type: "text_start", contentIndex: getContentIndex(textBlock), partial: output });
				}
				return textBlock;
			};
			const ensureThinkingBlock = (thinkingSignature: string) => {
				if (!thinkingBlock) {
					thinkingBlock = {
						type: "thinking",
						thinking: "",
						thinkingSignature,
					};
					blocks.push(thinkingBlock);
					stream.push({ type: "thinking_start", contentIndex: getContentIndex(thinkingBlock), partial: output });
				}
				return thinkingBlock;
			};
			const ensureToolCallBlock = (toolCall: StreamingToolCallDelta) => {
				const streamIndex = typeof toolCall.index === "number" ? toolCall.index : undefined;
				const name = toolCall.function?.name ?? toolCall.custom?.name ?? "";
				let block = streamIndex !== undefined ? toolCallBlocksByIndex.get(streamIndex) : undefined;
				if (!block && toolCall.id) {
					block = toolCallBlocksById.get(toolCall.id);
				}
				if (!block) {
					// Note: the "input" fallback here should/must not be taken.  in case the LLM makes up
					// a tool we don't knwo about, we at least have a place to stash our stuff.
					const customInputProperty =
						toolCall.custom && !toolCall.function ? (grammarToolInputProperties.get(name) ?? "input") : undefined;
					block = {
						type: "toolCall",
						id: toolCall.id || "",
						name,
						arguments: customInputProperty !== undefined ? { [customInputProperty]: "" } : {},
					};
					toolCallStates.set(block, {
						streamIndex,
						input:
							customInputProperty !== undefined
								? customInput(customInputProperty)
								: { kind: "json", arguments: new ToolCallArgumentsStream() },
					});
					if (streamIndex !== undefined) {
						toolCallBlocksByIndex.set(streamIndex, block);
					}
					if (toolCall.id) {
						toolCallBlocksById.set(toolCall.id, block);
					}
					blocks.push(block);
					stream.push({
						type: "toolcall_start",
						contentIndex: getContentIndex(block),
						partial: output,
					});
				}
				const state = getToolCallState(block);
				if (streamIndex !== undefined && state.streamIndex === undefined) {
					state.streamIndex = streamIndex;
					toolCallBlocksByIndex.set(streamIndex, block);
				}
				if (toolCall.id) {
					toolCallBlocksById.set(toolCall.id, block);
				}
				if (!block.name && name) {
					block.name = name;
				}
				if (toolCall.custom && !toolCall.function && state.input.kind !== "custom") {
					const customInputProperty = grammarToolInputProperties.get(block.name) ?? "input";
					block.arguments = { [customInputProperty]: "" };
					state.input = customInput(customInputProperty);
				}
				return { block, state };
			};

			for await (const chunk of withEnvStreamIdleTimeout(openaiStream, options?.env, options?.signal)) {
				await options?.onProviderStreamEvent?.(chunk, model);
				if (!chunk || typeof chunk !== "object") continue;

				// OpenAI documents ChatCompletionChunk.id as the unique chat completion identifier,
				// and each chunk in a streamed completion carries the same id.
				output.responseId ||= chunk.id;
				if (typeof chunk.model === "string" && chunk.model.length > 0 && chunk.model !== model.id) {
					output.responseModel ||= chunk.model;
				}
				if (chunk.usage) {
					output.usage = parseChunkUsage(chunk.usage, model);
				}

				const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
				if (!choice) continue;

				// Fallback: some providers (e.g., Moonshot) return usage
				// in choice.usage instead of the standard chunk.usage
				const choiceUsage = (choice as { usage?: RawChunkUsage }).usage;
				if (!chunk.usage && choiceUsage) {
					output.usage = parseChunkUsage(choiceUsage, model);
				}

				if (isOpenRouter) {
					nativeFinishReason = readOpenRouterNativeFinishReason(choice) ?? nativeFinishReason;
				}

				if (choice.finish_reason) {
					output.rawStopReason = choice.finish_reason;
					const finishReasonResult = mapStopReason(choice.finish_reason);
					output.stopReason = finishReasonResult.stopReason;
					if (finishReasonResult.errorMessage) {
						output.errorMessage = finishReasonResult.errorMessage;
					}
					if (nativeFinishReason) {
						applyOpenRouterNativeFinishReason(output, choice.finish_reason, nativeFinishReason);
					}
					hasFinishReason = true;
				}

				if (choice.delta) {
					// Handle reasoning before content: some proxies (e.g. LiteLLM) aggregate reasoning and
					// answer into one delta, and the thinking block must precede the text block.
					// Some endpoints return reasoning in reasoning_content (llama.cpp),
					// or reasoning (other openai compatible endpoints)
					// Use the first non-empty reasoning field to avoid duplication
					// (e.g., chutes.ai returns both reasoning_content and reasoning with same content)
					const deltaFields = choice.delta as Record<string, unknown>;
					let foundReasoningField: OpenAICompletionsReasoningField | null = null;
					for (const field of OPENAI_COMPLETIONS_REASONING_FIELDS) {
						const value = deltaFields[field];
						if (typeof value === "string" && value.length > 0) {
							foundReasoningField = field;
							break;
						}
					}

					if (foundReasoningField) {
						const delta = deltaFields[foundReasoningField];
						if (typeof delta === "string" && delta.length > 0) {
							const thinkingSignature: OpenAICompletionsReasoningField =
								model.provider === "opencode-go" && foundReasoningField === "reasoning"
									? "reasoning_content"
									: foundReasoningField;
							streamedReasoningField = thinkingSignature;
							const block = ensureThinkingBlock(thinkingSignature);
							block.thinking += delta;
							stream.push({
								type: "thinking_delta",
								contentIndex: getContentIndex(block),
								delta,
								partial: output,
							});
						}
					}

					const reasoningOpaque = deltaFields.reasoning_opaque;
					if (typeof reasoningOpaque === "string" && reasoningOpaque.length > 0) {
						ensureThinkingBlock("");
						streamedReasoningOpaque = reasoningOpaque;
					}

					const reasoningDetails = (choice.delta as { reasoning_details?: unknown }).reasoning_details;
					if (Array.isArray(reasoningDetails)) {
						for (const rawDetail of reasoningDetails) {
							const detail = parseOpenAIReasoningDetail(rawDetail);
							if (!detail) continue;
							ensureThinkingBlock("");
							streamedReasoningDetails ??= [];
							appendOpenAIReasoningDetail(streamedReasoningDetails, detail);
						}
					}

					if (
						choice.delta.content !== null &&
						choice.delta.content !== undefined &&
						choice.delta.content.length > 0
					) {
						const block = ensureTextBlock();
						block.text += choice.delta.content;
						stream.push({
							type: "text_delta",
							contentIndex: getContentIndex(block),
							delta: choice.delta.content,
							partial: output,
						});
					}

					if (choice?.delta?.tool_calls) {
						for (const toolCall of choice.delta.tool_calls as StreamingToolCallDelta[]) {
							const { block, state } = ensureToolCallBlock(toolCall);
							if (!block.id && toolCall.id) {
								block.id = toolCall.id;
								toolCallBlocksById.set(toolCall.id, block);
							}
							const name = toolCall.function?.name ?? toolCall.custom?.name;
							if (!block.name && name) {
								block.name = name;
							}

							let delta = "";
							const input = state.input;
							if (toolCall.function?.arguments && input.kind === "json") {
								delta = toolCall.function.arguments;
								block.arguments = input.arguments.append(delta);
							} else if (toolCall.custom?.input && input.kind === "custom") {
								delta =
									appendGrammarToolInputJsonDelta(input.buffer, input.property, toolCall.custom.input) ?? "";
								block.arguments = { [input.property]: input.buffer.input };
							}
							stream.push({
								type: "toolcall_delta",
								contentIndex: getContentIndex(block),
								delta,
								partial: output,
							});
						}
					}
				}
			}

			for (const block of blocks) {
				finishBlock(block);
			}
			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}
			if (output.stopReason === "aborted") {
				throw new Error("Request was aborted");
			}
			if (!hasFinishReason && !compat.supportsFinishReason) {
				output.stopReason = output.content.some((block) => block.type === "toolCall") ? "toolUse" : "stop";
			}
			if (nativeFinishReason) {
				flagOpenRouterEmptyStop(output, nativeFinishReason);
			}
			if (output.stopReason === "error") {
				throw new Error(output.errorMessage || "Provider returned an error stop reason");
			}
			if ((compat.supportsFinishReason && !hasFinishReason) || output.stopReason === "pending") {
				throw new Error("Stream ended without finish_reason");
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			for (const block of output.content) {
				if (block.type === "thinking") {
					applyStreamedReplayData(block);
				}
			}
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = formatProviderError(normalizeProviderError(error));
			// Some providers via OpenRouter give additional information in this field.
			// normalizeProviderError already stringifies the parsed body (error.error)
			// into errorMessage, so only append the raw metadata when it is not already
			// present to avoid double-printing it.
			const rawMetadata = (error as { error?: { metadata?: { raw?: unknown } } } | null | undefined)?.error?.metadata
				?.raw;
			if (rawMetadata && !output.errorMessage.includes(String(rawMetadata))) {
				output.errorMessage += `\n${rawMetadata}`;
			}
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<"openai-completions", SimpleStreamOptions> = (
	model: Model<"openai-completions">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	getClientApiKey(model.provider, options?.apiKey, options?.headers);

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		...(options?.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
	} satisfies OpenAICompletionsOptions;
	const clampedReasoning = options?.reasoning ? clampThinkingLevel(model, options.reasoning) : undefined;
	const reasoningEffort = clampedReasoning === "off" ? undefined : clampedReasoning;

	return stream(model, context, {
		...base,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
		...(options?.thinkingBudgets === undefined ? {} : { thinkingBudgets: options.thinkingBudgets }),
	} satisfies OpenAICompletionsOptions);
};

function createClient(
	model: Model<"openai-completions">,
	context: TranscriptContext,
	apiKey: string,
	optionsHeaders?: ProviderHeaders,
	identity?: ClientIdentity,
	fetch?: typeof globalThis.fetch,
	sessionId?: string,
	compat: ResolvedOpenAICompletionsCompat = getCompat(model),
) {
	const headers: ProviderHeaders = { ...getIdentityHeaders(model, identity), ...model.headers };
	if (model.provider === "github-copilot") {
		const hasImages = hasCopilotVisionInput(context.messages);
		const copilotHeaders = buildCopilotDynamicHeaders({
			messages: context.messages,
			hasImages,
		});
		Object.assign(headers, copilotHeaders);
	}

	if (sessionId && compat.sendSessionAffinityHeaders) {
		if (compat.sessionAffinityFormat === "openrouter") {
			headers["x-session-id"] = sessionId;
		} else {
			if (compat.sessionAffinityFormat === "openai") {
				headers.session_id = sessionId;
			}
			headers["x-client-request-id"] = sessionId;
			headers["x-session-affinity"] = sessionId;
		}
	}

	// Merge options headers last so they can override defaults
	if (optionsHeaders) {
		Object.assign(headers, optionsHeaders);
	}

	return new OpenAI({
		apiKey,
		baseURL: model.baseUrl,
		dangerouslyAllowBrowser: true,
		fetch,
		defaultHeaders: headers,
	});
}
