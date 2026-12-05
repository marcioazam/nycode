import {
	BedrockRuntimeClient,
	BedrockRuntimeServiceException,
	StopReason as BedrockStopReason,
	CacheTTL,
	type ContentBlockDeltaEvent,
	type ContentBlockStartEvent,
	type ContentBlockStopEvent,
	ConversationRole,
	ConverseStreamCommand,
	type ConverseStreamCommandOutput,
	type ConverseStreamMetadataEvent,
} from "@aws-sdk/client-bedrock-runtime";
import { calculateCost } from "../../models/models.ts";
import type { AssistantMessage, StopReason } from "../../types/messages.ts";
import type { Api, Model } from "../../types/model-types.ts";
import type { SimpleStreamOptions, StreamFunction } from "../../types/request-options.ts";
import { appendAssistantMessageDiagnostic } from "../../utils/errors/diagnostics.ts";
import { providerHeadersToRecord } from "../../utils/http/headers.ts";
import { ToolCallArgumentsStream } from "../../utils/json/streaming-json.ts";
import { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import { getSystemMessageText } from "../../utils/text/text.ts";
import {
	collapseSystemMessages,
	getCurrentTools,
	getInitialSystemMessage,
	type TranscriptContext,
} from "../../utils/transcript.ts";
import {
	adjustMaxTokensForThinking,
	buildBaseOptions,
	clampReasoning,
	fitOutputTokensToContextWindow,
} from "../simple-options.ts";
import {
	hasExceededStrictToolLimits,
	isStrictToolLimitErrorMessage,
	markStrictToolLimitsExceeded,
} from "../strict-tool-limits.ts";
import {
	addCustomHeadersMiddleware,
	addResponseHeadersMiddleware,
	buildBedrockClientConfig,
} from "./bedrock-client-config.ts";
import { appendBedrockFailureDiagnostic, formatBedrockError, normalizeDiagnosticValue } from "./bedrock-errors.ts";
import {
	buildAdditionalModelRequestFields,
	isAnthropicClaudeModel,
	supportsAdaptiveThinking,
} from "./bedrock-model-features.ts";
import type { BedrockOptions } from "./bedrock-options.ts";
import {
	buildSystemPrompt,
	bytesToBase64,
	convertMessages,
	convertToolConfig,
	resolveCacheRetention,
} from "./bedrock-request-messages.ts";

export type { BedrockOptions, BedrockThinkingDisplay } from "./bedrock-options.ts";

/**
 * Stream state of one open Bedrock content block, keyed by `contentBlockIndex` and kept off the content block so it
 * never reaches partial messages.
 */
type OpenBlock = {
	readonly contentIndex: number;
	readonly arguments?: ToolCallArgumentsStream;
	/** Encrypted reasoning deltas, joined into `thinkingSignature` when the block ends; read by `??=` and truthiness only. */
	redactedChunks?: Uint8Array[] | undefined;
};

type OpenBlocks = Map<number, OpenBlock>;

/** Matches the placeholder the Anthropic API path uses for redacted thinking. */
const REDACTED_THINKING_PLACEHOLDER = "[Reasoning redacted]";

export const stream: StreamFunction<"bedrock-converse-stream", BedrockOptions> = (
	model: Model<"bedrock-converse-stream">,
	context: TranscriptContext,
	options: BedrockOptions = {},
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	// Bedrock has no mid-conversation system messages; fold them into the leading prompt.
	const normalizedContext = collapseSystemMessages(context);

	void (async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: "bedrock-converse-stream" as Api,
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

		const openBlocks: OpenBlocks = new Map();

		const { config, setupError } = buildBedrockClientConfig(model, options);

		// Kept outside the try so the catch can still correlate a mid-stream failure:
		// exceptions delivered as stream events carry no HTTP metadata of their own.
		let responseRequestId: string | undefined;

		try {
			if (setupError !== undefined) throw setupError;
			const supportsStrictMode = model.compat?.supportsStrictMode ?? false;
			const client = new BedrockRuntimeClient(config);
			let observedRawResponse = false;
			if (options.onResponse) {
				addResponseHeadersMiddleware(client, options.onResponse, model, () => {
					observedRawResponse = true;
				});
			}
			const customHeaders = providerHeadersToRecord(options.headers);
			if (customHeaders) {
				addCustomHeadersMiddleware(client, customHeaders);
			}
			const cacheRetention = resolveCacheRetention(options.cacheRetention, options.env);
			const inferenceMaxTokens = options.maxTokens ?? (isAnthropicClaudeModel(model) ? model.maxTokens : undefined);
			const initialSystemMessage = getInitialSystemMessage(normalizedContext.messages);
			const initialSystemPrompt = initialSystemMessage ? getSystemMessageText(initialSystemMessage) : undefined;
			let disablePreferredStrictTools = hasExceededStrictToolLimits(options.sessionId);
			let response: ConverseStreamCommandOutput;
			for (;;) {
				const tools = convertToolConfig(
					getCurrentTools(normalizedContext.messages),
					options.toolChoice,
					supportsStrictMode,
					disablePreferredStrictTools,
				);
				let commandInput = {
					modelId: model.id,
					messages: convertMessages(normalizedContext, model, cacheRetention, options.env),
					system: buildSystemPrompt(initialSystemPrompt, model, cacheRetention, options.env),
					inferenceConfig: {
						...(inferenceMaxTokens !== undefined && { maxTokens: inferenceMaxTokens }),
						...(options.temperature !== undefined && { temperature: options.temperature }),
					},
					toolConfig: tools.toolConfig,
					additionalModelRequestFields: buildAdditionalModelRequestFields(model, options),
					...(options.requestMetadata !== undefined && { requestMetadata: options.requestMetadata }),
				};
				const nextCommandInput = await options?.onPayload?.(commandInput, model);
				if (nextCommandInput !== undefined) {
					commandInput = nextCommandInput as typeof commandInput;
				}
				try {
					response = await client.send(new ConverseStreamCommand(commandInput), { abortSignal: options.signal });
					break;
				} catch (error) {
					// Bedrock checks the tool schemas before it starts the stream, so a retry never repeats streamed output.
					if (
						options.signal?.aborted ||
						disablePreferredStrictTools ||
						!tools.hasPreferredStrictTools ||
						!(error instanceof BedrockRuntimeServiceException) ||
						error.name !== "ValidationException" ||
						!isStrictToolLimitErrorMessage(error.message)
					) {
						throw error;
					}
					disablePreferredStrictTools = true;
					markStrictToolLimitsExceeded(options.sessionId);
					appendAssistantMessageDiagnostic(output, {
						type: "bedrock_strict_tools_fallback",
						timestamp: Date.now(),
						error: { message: error.message },
						details: { reason: "strict_tool_limits_exceeded" },
					});
				}
			}
			responseRequestId = normalizeDiagnosticValue(response.$metadata.requestId);
			if (!observedRawResponse && response.$metadata.httpStatusCode !== undefined) {
				const responseHeaders: Record<string, string> = {};
				if (response.$metadata.requestId) {
					responseHeaders["x-amzn-requestid"] = response.$metadata.requestId;
				}
				await options?.onResponse?.({ status: response.$metadata.httpStatusCode, headers: responseHeaders }, model);
			}

			if (response.stream === undefined) throw new Error("Bedrock response has no event stream");
			for await (const item of withEnvStreamIdleTimeout(response.stream, options?.env, options?.signal)) {
				await options.onProviderStreamEvent?.(item, model);
				if (item.messageStart) {
					if (item.messageStart.role !== ConversationRole.ASSISTANT) {
						throw new Error("Unexpected assistant message start but got user message start instead");
					}
					stream.push({ type: "start", partial: output });
				} else if (item.contentBlockStart) {
					handleContentBlockStart(item.contentBlockStart, openBlocks, output, stream);
				} else if (item.contentBlockDelta) {
					handleContentBlockDelta(item.contentBlockDelta, openBlocks, output, stream);
				} else if (item.contentBlockStop) {
					handleContentBlockStop(item.contentBlockStop, openBlocks, output, stream);
				} else if (item.messageStop) {
					output.rawStopReason = item.messageStop.stopReason;
					const { stopReason, errorMessage } = mapStopReason(item.messageStop.stopReason);
					output.stopReason = stopReason;
					if (errorMessage) {
						output.errorMessage = errorMessage;
					}
				} else if (item.metadata) {
					handleMetadata(item.metadata, model, output);
				} else if (item.internalServerException) {
					throw item.internalServerException;
				} else if (item.modelStreamErrorException) {
					throw item.modelStreamErrorException;
				} else if (item.validationException) {
					throw item.validationException;
				} else if (item.throttlingException) {
					throw item.throttlingException;
				} else if (item.serviceUnavailableException) {
					throw item.serviceUnavailableException;
				}
			}

			if (options.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "pending") {
				throw new Error("Bedrock stream ended without a stop reason");
			}
			if (output.stopReason === "error" || output.stopReason === "aborted") {
				throw new Error(output.errorMessage || "An unknown error occurred");
			}

			// A stream can settle without stopping every block, so finalize here too.
			flushOpenBlocks(openBlocks, output);
			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			flushOpenBlocks(openBlocks, output);
			output.stopReason = options.signal?.aborted ? "aborted" : "error";
			output.errorMessage = formatBedrockError(error);
			if (output.stopReason === "error") {
				appendBedrockFailureDiagnostic(output, error, responseRequestId);
			}
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<"bedrock-converse-stream", SimpleStreamOptions> = (
	model: Model<"bedrock-converse-stream">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream => {
	// Absent keys stay absent: `BedrockOptions` is a public contract type, so no explicit `undefined` values.
	const base = {
		...buildBaseOptions(model, context, options, undefined),
		...(options?.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
	} satisfies BedrockOptions;
	if (!options?.reasoning) {
		return stream(model, context, base);
	}
	const thinkingBudgets = options.thinkingBudgets === undefined ? {} : { thinkingBudgets: options.thinkingBudgets };

	if (isAnthropicClaudeModel(model)) {
		if (supportsAdaptiveThinking(model.id, model.name)) {
			return stream(model, context, {
				...base,
				reasoning: options.reasoning,
				...thinkingBudgets,
			} satisfies BedrockOptions);
		}

		// Undefined means the caller did not request an output cap; let the helper use the model cap.
		// Do not coerce to 0 here, or the thinking budget would become the entire maxTokens value.
		const adjusted = adjustMaxTokensForThinking(
			base.maxTokens,
			model.maxTokens,
			options.reasoning,
			options.thinkingBudgets,
		);

		const fit = fitOutputTokensToContextWindow(model, context, adjusted.maxTokens, adjusted.thinkingBudget);
		if (fit.kind !== "thinking") {
			return stream(model, context, { ...base, maxTokens: fit.maxTokens } satisfies BedrockOptions);
		}
		// `clampReasoning` only returns undefined for an undefined level, and the level is set here.
		const budgetLevel = clampReasoning(options.reasoning);
		return stream(model, context, {
			...base,
			maxTokens: fit.maxTokens,
			reasoning: options.reasoning,
			thinkingBudgets:
				budgetLevel === undefined
					? { ...options.thinkingBudgets }
					: { ...options.thinkingBudgets, [budgetLevel]: fit.thinkingBudgetTokens },
		} satisfies BedrockOptions);
	}

	return stream(model, context, {
		...base,
		reasoning: options.reasoning,
		...thinkingBudgets,
	} satisfies BedrockOptions);
};

/** The SDK types the index as optional, but every content block event carries it; a stream without one is broken. */
function requireContentBlockIndex(event: { contentBlockIndex?: number | undefined }): number {
	if (event.contentBlockIndex === undefined) throw new Error("Bedrock stream event is missing contentBlockIndex");
	return event.contentBlockIndex;
}

function handleContentBlockStart(
	event: ContentBlockStartEvent,
	openBlocks: OpenBlocks,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
): void {
	const start = event.start;

	if (start?.toolUse) {
		output.content.push({
			type: "toolCall",
			id: start.toolUse.toolUseId || "",
			name: start.toolUse.name || "",
			arguments: {},
		});
		const contentIndex = output.content.length - 1;
		openBlocks.set(requireContentBlockIndex(event), { contentIndex, arguments: new ToolCallArgumentsStream() });
		stream.push({ type: "toolcall_start", contentIndex, partial: output });
	}
}

function handleContentBlockDelta(
	event: ContentBlockDeltaEvent,
	openBlocks: OpenBlocks,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
): void {
	const contentBlockIndex = requireContentBlockIndex(event);
	const delta = event.delta;
	let open = openBlocks.get(contentBlockIndex);
	let block = open === undefined ? undefined : output.content[open.contentIndex];

	if (delta?.text !== undefined) {
		// If no text block exists yet, create one, as `handleContentBlockStart` is not sent for text blocks
		if (!open) {
			output.content.push({ type: "text", text: "" });
			open = { contentIndex: output.content.length - 1 };
			openBlocks.set(contentBlockIndex, open);
			block = output.content[open.contentIndex];
			stream.push({ type: "text_start", contentIndex: open.contentIndex, partial: output });
		}
		if (block?.type === "text") {
			block.text += delta.text;
			stream.push({ type: "text_delta", contentIndex: open.contentIndex, delta: delta.text, partial: output });
		}
	} else if (delta?.toolUse && block?.type === "toolCall" && open?.arguments !== undefined) {
		block.arguments = open.arguments.append(delta.toolUse.input || "");
		stream.push({
			type: "toolcall_delta",
			contentIndex: open.contentIndex,
			delta: delta.toolUse.input || "",
			partial: output,
		});
	} else if (delta?.reasoningContent) {
		if (!open) {
			output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
			open = { contentIndex: output.content.length - 1 };
			openBlocks.set(contentBlockIndex, open);
			block = output.content[open.contentIndex];
			stream.push({ type: "thinking_start", contentIndex: open.contentIndex, partial: output });
		}

		if (block?.type === "thinking") {
			const thinkingIndex = open.contentIndex;
			if (delta.reasoningContent.text) {
				block.thinking += delta.reasoningContent.text;
				stream.push({
					type: "thinking_delta",
					contentIndex: thinkingIndex,
					delta: delta.reasoningContent.text,
					partial: output,
				});
			}
			// `thinkingSignature` holds either an Anthropic signature or an opaque redacted
			// payload, never both: mixing them would corrupt whichever arrived first.
			if (delta.reasoningContent.signature && !block.redacted) {
				block.thinkingSignature = (block.thinkingSignature || "") + delta.reasoningContent.signature;
			}
			if (delta.reasoningContent.redactedContent?.length) {
				// Encrypted reasoning from non-Anthropic models on Bedrock (e.g. OpenAI GPT-5.6).
				// The payload is opaque, so keep it verbatim in `thinkingSignature` the way the
				// Anthropic path stores redacted thinking, and replay it on the next turn.
				if (!block.redacted) {
					block.redacted = true;
					block.thinkingSignature = "";
					block.thinking += REDACTED_THINKING_PLACEHOLDER;
					stream.push({
						type: "thinking_delta",
						contentIndex: thinkingIndex,
						delta: REDACTED_THINKING_PLACEHOLDER,
						partial: output,
					});
				}
				open.redactedChunks ??= [];
				open.redactedChunks.push(delta.reasoningContent.redactedContent);
			}
		}
	}
}

/**
 * Encodes buffered encrypted reasoning into `thinkingSignature`. The chunks stay in the stream state, never on the
 * block: `Uint8Array` is not JSON and serializes to an index-keyed object roughly ten times the size of the base64
 * payload.
 */
function flushRedactedContent(open: OpenBlock, output: AssistantMessage): void {
	const block = output.content[open.contentIndex];
	if (block?.type !== "thinking" || !open.redactedChunks) return;
	block.thinkingSignature = bytesToBase64(open.redactedChunks);
	open.redactedChunks = undefined;
}

/** Ends the stream state of blocks a stream settled without stopping. */
function flushOpenBlocks(openBlocks: OpenBlocks, output: AssistantMessage): void {
	for (const open of openBlocks.values()) flushRedactedContent(open, output);
	openBlocks.clear();
}

function handleMetadata(
	event: ConverseStreamMetadataEvent,
	model: Model<"bedrock-converse-stream">,
	output: AssistantMessage,
): void {
	if (event.usage) {
		output.usage.input = event.usage.inputTokens || 0;
		output.usage.output = event.usage.outputTokens || 0;
		output.usage.cacheRead = event.usage.cacheReadInputTokens || 0;
		output.usage.cacheWrite = event.usage.cacheWriteInputTokens || 0;
		if (event.usage.cacheDetails !== undefined) {
			output.usage.cacheWrite1h = event.usage.cacheDetails.reduce(
				(total, detail) => total + (detail.ttl === CacheTTL.ONE_HOUR ? (detail.inputTokens ?? 0) : 0),
				0,
			);
		}
		// The fallback counts cache tokens too, like every other adapter: `totalTokens` is all tokens of the call.
		output.usage.totalTokens =
			event.usage.totalTokens ||
			output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
		calculateCost(model, output.usage);
	}
}

function handleContentBlockStop(
	event: ContentBlockStopEvent,
	openBlocks: OpenBlocks,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
): void {
	const contentBlockIndex = requireContentBlockIndex(event);
	const open = openBlocks.get(contentBlockIndex);
	if (!open) return;
	openBlocks.delete(contentBlockIndex);
	const index = open.contentIndex;
	const block = output.content[index];
	// Every open block was pushed to `output.content` by this stream, so the index always resolves.
	if (block === undefined) throw new Error(`Bedrock stream state lost content block ${index}`);

	switch (block.type) {
		case "text":
			stream.push({ type: "text_end", contentIndex: index, content: block.text, partial: output });
			break;
		case "thinking":
			flushRedactedContent(open, output);
			stream.push({ type: "thinking_end", contentIndex: index, content: block.thinking, partial: output });
			break;
		case "toolCall":
			if (open.arguments !== undefined) Object.assign(block, open.arguments.finish());
			stream.push({ type: "toolcall_end", contentIndex: index, toolCall: block, partial: output });
			break;
	}
}

function mapStopReason(reason: string | undefined): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case BedrockStopReason.END_TURN:
		case BedrockStopReason.STOP_SEQUENCE:
			return { stopReason: "stop" };
		case BedrockStopReason.MAX_TOKENS:
		case BedrockStopReason.MODEL_CONTEXT_WINDOW_EXCEEDED:
			return { stopReason: "length" };
		case BedrockStopReason.TOOL_USE:
			return { stopReason: "toolUse" };
		default:
			return reason
				? { stopReason: "error", errorMessage: `Provider stopped with: ${reason}` }
				: { stopReason: "error" };
	}
}
