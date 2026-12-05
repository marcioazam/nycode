import type OpenAI from "openai";
import type {
	Response,
	ResponseCreateParamsStreaming,
	ResponseOutputItem,
	ResponseReasoningItem,
	ResponseStreamEvent,
} from "openai/resources/responses/responses.js";
import { calculateCost } from "../../../models/models.ts";
import type {
	AssistantMessage,
	StopReason,
	TextContent,
	TextSignatureV1,
	ThinkingContent,
	ToolCall,
	Usage,
} from "../../../types/messages.ts";
import type { Api, Model } from "../../../types/model-types.ts";
import type { StreamOptions } from "../../../types/request-options.ts";
import { appendAssistantMessageDiagnostic } from "../../../utils/errors/diagnostics.ts";
import { ToolCallArgumentsStream } from "../../../utils/json/streaming-json.ts";
import type { AssistantMessageEventStream } from "../../../utils/stream/event-stream.ts";
import {
	appendGrammarToolInputJsonDelta,
	closeGrammarToolInputJson,
	type GrammarToolInputJsonBuffer,
} from "../../constrained-sampling.ts";

function encodeTextSignatureV1(id: string, phase?: TextSignatureV1["phase"]): string {
	const payload: TextSignatureV1 = { v: 1, id };
	if (phase) payload.phase = phase;
	return JSON.stringify(payload);
}

export interface OpenAIResponsesStreamOptions {
	onProviderStreamEvent?: StreamOptions["onProviderStreamEvent"];
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	resolveServiceTier?: (
		responseServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
		requestServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => ResponseCreateParamsStreaming["service_tier"] | undefined;
	applyServiceTierPricing?: (
		usage: Usage,
		serviceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => void;
}

// =============================================================================
// Stream processing
// =============================================================================

/**
 * Stream state of a tool call, kept in its output slot and never on the content block, so it never reaches partials:
 * the JSON arguments of a function call, or the input of a custom (grammar) tool call.
 */
type ToolCallInput =
	| { readonly kind: "json"; readonly arguments: ToolCallArgumentsStream }
	| {
			readonly kind: "custom";
			readonly property: string;
			readonly buffer: GrammarToolInputJsonBuffer;
			/** JSON text of the item's initial input, sent with the first delta. */
			unsent: string;
	  };

type ResponsesOutputSlot =
	| { type: "thinking"; block: ThinkingContent; contentIndex: number }
	| { type: "text"; block: TextContent; contentIndex: number }
	| { type: "toolCall"; block: ToolCall; contentIndex: number; input: ToolCallInput };

type ToolCallOutputSlot = Extract<ResponsesOutputSlot, { type: "toolCall" }>;

export async function processResponsesStream<TApi extends Api>(
	openaiStream: AsyncIterable<ResponseStreamEvent>,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<TApi>,
	options?: OpenAIResponsesStreamOptions,
): Promise<void> {
	let sawTerminalResponseEvent = false;
	const outputSlots = new Map<number, ResponsesOutputSlot>();
	// Tool calls whose output_item.done has not arrived yet.
	const unfinishedToolCalls = new Set<ToolCall>();
	const reasoningBlocksById = new Map<string, ThinkingContent>();
	const applyMessagePhaseStopReason = (item: ResponseOutputItem): void => {
		if (item.type === "message" && item.phase === "final_answer") {
			output.stopReason = "stop";
		}
	};
	const getSlot = <TType extends ResponsesOutputSlot["type"]>(
		outputIndex: number,
		type: TType,
	): Extract<ResponsesOutputSlot, { type: TType }> | undefined => {
		const slot = outputSlots.get(outputIndex);
		return slot?.type === type ? (slot as Extract<ResponsesOutputSlot, { type: TType }>) : undefined;
	};
	const pushToolCallDelta = (slot: ToolCallOutputSlot, delta: string | undefined): void => {
		if (delta === undefined) return;
		stream.push({
			type: "toolcall_delta",
			contentIndex: slot.contentIndex,
			delta,
			partial: output,
		});
	};
	const createSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		if (item.type === "reasoning") {
			const block: ThinkingContent = { type: "thinking", thinking: "" };
			output.content.push(block);
			const slot = {
				type: "thinking",
				block,
				contentIndex: output.content.length - 1,
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "thinking_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "message") {
			applyMessagePhaseStopReason(item);
			const block: TextContent = { type: "text", text: "" };
			output.content.push(block);
			const slot = { type: "text", block, contentIndex: output.content.length - 1 } satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "text_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "function_call") {
			const args = new ToolCallArgumentsStream();
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: item.arguments ? args.append(item.arguments) : {},
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: { kind: "json", arguments: args },
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "custom_tool_call") {
			const inputProperty = options?.grammarToolInputProperties?.get(item.name) ?? "input";
			const input = item.input || "";
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: { [inputProperty]: input },
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: customInput(inputProperty, input),
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		return undefined;
	};
	const getOrCreateSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		return outputSlots.get(outputIndex) ?? createSlot(outputIndex, item);
	};
	// Azure OpenAI can omit reasoning.encrypted_content from response.output_item.done
	// and provide it only in response.completed.response.output. Backfill the
	// persisted reasoning signature from the terminal response to keep store:false
	// multi-turn replay stateless. See https://github.com/earendil-works/pi/issues/6409.
	const backfillReasoningSignatures = (responseOutput: ResponseOutputItem[]): void => {
		for (const item of responseOutput) {
			if (item.type !== "reasoning" || !item.encrypted_content) continue;
			const block = reasoningBlocksById.get(item.id);
			if (!block?.thinkingSignature) continue;

			const storedItem = JSON.parse(block.thinkingSignature) as ResponseReasoningItem;
			if (storedItem.encrypted_content) continue;
			block.thinkingSignature = JSON.stringify({
				...storedItem,
				encrypted_content: item.encrypted_content,
			});
		}
	};
	const finalizeResponse = (
		response: Extract<ResponseStreamEvent, { type: "response.completed" | "response.incomplete" }>["response"],
	): void => {
		sawTerminalResponseEvent = true;
		backfillReasoningSignatures(response.output ?? []);
		appendReasoningRemovals(output, response.input_transformations);
		if (response?.id) {
			output.responseId = response.id;
		}
		if (response?.usage) {
			const inputDetails = response.usage.input_tokens_details as
				| { cached_tokens?: number; cache_write_tokens?: number }
				| undefined;
			const cachedTokens = inputDetails?.cached_tokens || 0;
			const cacheWriteTokens = inputDetails?.cache_write_tokens || 0;
			output.usage = {
				// OpenAI includes cached and cache-write tokens in input_tokens, so subtract both.
				input: Math.max(0, (response.usage.input_tokens || 0) - cachedTokens - cacheWriteTokens),
				output: response.usage.output_tokens || 0,
				cacheRead: cachedTokens,
				cacheWrite: cacheWriteTokens,
				reasoning: response.usage.output_tokens_details?.reasoning_tokens || 0,
				// A provider that omits total_tokens still gets the sum of the parts it reported.
				totalTokens:
					response.usage.total_tokens || (response.usage.input_tokens || 0) + (response.usage.output_tokens || 0),
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		}
		calculateCost(model, output.usage);
		if (options?.applyServiceTierPricing) {
			const serviceTier = options.resolveServiceTier
				? options.resolveServiceTier(response?.service_tier, options.serviceTier)
				: (response?.service_tier ?? options.serviceTier);
			options.applyServiceTierPricing(output.usage, serviceTier);
		}
		// Map status to stop reason. For incomplete responses, retain the provider's
		// specific reason so max-output truncation and content filtering stay distinct.
		const status = response?.status;
		const incompleteDetails = response?.incomplete_details as { reason?: unknown } | null | undefined;
		const incompleteReason = typeof incompleteDetails?.reason === "string" ? incompleteDetails.reason : undefined;
		const rawStopReason = incompleteReason ? `${status}.${incompleteReason}` : status;
		if (rawStopReason !== undefined) output.rawStopReason = rawStopReason;
		const mappedStop = mapStopReason(status, incompleteReason);
		output.stopReason = mappedStop.stopReason;
		if (mappedStop.errorMessage === undefined) delete output.errorMessage;
		else output.errorMessage = mappedStop.errorMessage;
		if (output.content.some((b) => b.type === "toolCall") && output.stopReason === "stop") {
			output.stopReason = "toolUse";
		}
	};

	for await (const event of openaiStream) {
		await options?.onProviderStreamEvent?.(event, model);
		if (event.type === "response.created") {
			output.responseId = event.response.id;
		} else if (event.type === "response.output_item.added") {
			createSlot(event.output_index, event.item);
		} else if (event.type === "response.reasoning_summary_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.reasoning_summary_part.done") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += "\n\n";
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: "\n\n",
				partial: output,
			});
		} else if (event.type === "response.reasoning_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.output_text.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) continue;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.refusal.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) continue;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.function_call_arguments.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") continue;
			slot.block.arguments = slot.input.arguments.append(event.delta);
			pushToolCallDelta(slot, event.delta);
		} else if (event.type === "response.function_call_arguments.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") continue;
			const replaced = slot.input.arguments.replace(event.arguments);
			slot.block.arguments = replaced.arguments;
			if (replaced.delta) pushToolCallDelta(slot, replaced.delta);
		} else if (event.type === "response.custom_tool_call_input.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") continue;
			pushToolCallDelta(slot, appendCustomInput(slot.block, slot.input, event.delta));
		} else if (event.type === "response.custom_tool_call_input.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") continue;
			pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, event.input));
		} else if (event.type === "response.output_item.done") {
			const item = event.item;
			applyMessagePhaseStopReason(item);
			const slot = getOrCreateSlot(event.output_index, item);

			if (item.type === "reasoning" && slot?.type === "thinking") {
				const summaryText = item.summary?.map((s) => s.text).join("\n\n") || "";
				const contentText = item.content?.map((c) => c.text).join("\n\n") || "";
				slot.block.thinking = summaryText || contentText || slot.block.thinking;
				slot.block.thinkingSignature = JSON.stringify(item);
				reasoningBlocksById.set(item.id, slot.block);
				stream.push({
					type: "thinking_end",
					contentIndex: slot.contentIndex,
					content: slot.block.thinking,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "message" && slot?.type === "text") {
				slot.block.text = item.content?.map((c) => (c.type === "output_text" ? c.text : c.refusal)).join("") || "";
				slot.block.textSignature = encodeTextSignatureV1(item.id, item.phase ?? undefined);
				stream.push({
					type: "text_end",
					contentIndex: slot.contentIndex,
					content: slot.block.text,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "function_call" && slot?.type === "toolCall" && slot.input.kind === "json") {
				if (item.arguments) slot.input.arguments.replace(item.arguments);
				Object.assign(slot.block, slot.input.arguments.finish());
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "custom_tool_call" && slot?.type === "toolCall" && slot.input.kind === "custom") {
				pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, item.input));
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			}
		} else if (event.type === "response.completed" || event.type === "response.incomplete") {
			finalizeResponse(event.response);
		} else if (event.type === "error") {
			throw new Error(`Error Code ${event.code}: ${event.message}`);
		} else if (event.type === "response.failed") {
			sawTerminalResponseEvent = true;
			const failedStatus = event.response?.status;
			if (failedStatus !== undefined) output.rawStopReason = failedStatus;
			const error = event.response?.error;
			const details = event.response?.incomplete_details;
			const msg = error
				? `${error.code || "unknown"}: ${error.message || "no message"}`
				: details?.reason
					? `incomplete: ${details.reason}`
					: "Unknown error (no error details in response)";
			throw new Error(msg);
		}
	}
	if (!sawTerminalResponseEvent) {
		throw new Error("OpenAI Responses stream ended before a terminal response event");
	}
	// The agent runs every tool call in the final message. Refuse to hand over calls whose
	// output_item.done never arrived: their arguments may be cut off or mixed up, e.g. when a
	// non-compliant server omits output_index.
	if (output.stopReason === "toolUse") {
		for (const toolCall of unfinishedToolCalls) {
			throw new Error(
				`OpenAI Responses stream completed with an unfinished tool call: ${toolCall.name} (${toolCall.id})`,
			);
		}
	}
}

/**
 * Record the replayed reasoning items the API withheld from the model, with the reason for each.
 * From GPT-6.2 on, OpenAI removes reasoning that follows an edit of earlier input (`prefix_mismatch`)
 * and reasoning created under another organization, end user, or model. A removal is reported again
 * on every later request that replays the item.
 *
 * `turn_boundary` removals are left out: models that use only current-turn reasoning (all models
 * before GPT-5.6) report every earlier turn's reasoning item on every request. That is their normal
 * behavior, and storing it would grow the session quadratically with the conversation.
 */
function appendReasoningRemovals(output: AssistantMessage, transformations: Response["input_transformations"]): void {
	// Wire input: older servers and proxies omit the field, and Codex tolerates malformed entries too.
	if (!Array.isArray(transformations)) return;
	const removals = transformations.filter(
		(transformation) =>
			transformation?.type === "reasoning" &&
			transformation.action === "removed" &&
			transformation.reason !== "turn_boundary",
	);
	if (removals.length === 0) return;
	appendAssistantMessageDiagnostic(output, {
		type: "openai_input_transformations",
		timestamp: Date.now(),
		details: {
			transformations: removals.map(({ type, id, action, reason }) => ({ type, id, action, reason })),
		},
	});
}

type CustomInput = Extract<ToolCallInput, { kind: "custom" }>;

/** Stream state of a custom tool call that starts with `initialInput`. */
function customInput(property: string, initialInput: string): CustomInput {
	const buffer = { input: "", started: false, closed: false };
	return {
		kind: "custom",
		property,
		buffer,
		unsent: appendGrammarToolInputJsonDelta(buffer, property, initialInput) ?? "",
	};
}

/** Append to a streaming custom tool input; returns the matching piece of its JSON arguments text. */
function appendCustomInput(block: ToolCall, input: CustomInput, delta: string): string | undefined {
	return sendCustomInput(block, input, appendGrammarToolInputJsonDelta(input.buffer, input.property, delta));
}

/** Close a custom tool input with the provider's complete input, if it sent one. */
function closeCustomInput(block: ToolCall, input: CustomInput, finalInput: string | undefined): string | undefined {
	return sendCustomInput(block, input, closeGrammarToolInputJson(input.buffer, input.property, finalInput));
}

function sendCustomInput(block: ToolCall, input: CustomInput, jsonDelta: string | undefined): string | undefined {
	block.arguments = { [input.property]: input.buffer.input };
	if (input.unsent === "") return jsonDelta;
	const sent = input.unsent + (jsonDelta ?? "");
	input.unsent = "";
	return sent;
}

function mapStopReason(
	status: OpenAI.Responses.ResponseStatus | undefined,
	incompleteReason?: string,
): { stopReason: StopReason; errorMessage?: string } {
	if (!status) return { stopReason: "stop" };
	switch (status) {
		case "completed":
			return { stopReason: "stop" };
		case "incomplete":
			if (incompleteReason === "max_output_tokens") {
				return { stopReason: "length" };
			}
			return {
				stopReason: "error",
				errorMessage: incompleteReason
					? `Response incomplete: ${incompleteReason}`
					: "Response incomplete without a provider reason",
			};
		case "failed":
		case "cancelled":
			return { stopReason: "error" };
		// These two are wonky ...
		case "in_progress":
		case "queued":
			return { stopReason: "stop" };
		default: {
			const _exhaustive: never = status;
			throw new Error(`Unhandled stop reason: ${_exhaustive}`);
		}
	}
}
