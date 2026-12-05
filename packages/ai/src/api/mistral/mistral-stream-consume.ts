// Turns Mistral completion chunks into assistant message events.

import { calculateCost } from "../../models/models.ts";
import type { AssistantMessage, StopReason, TextContent, ThinkingContent, ToolCall } from "../../types/messages.ts";
import type { Model } from "../../types/model-types.ts";
import type { StreamOptions } from "../../types/request-options.ts";
import { ToolCallArgumentsStream } from "../../utils/json/streaming-json.ts";
import type { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { sanitizeSurrogates } from "../../utils/text/sanitize-unicode.ts";
import { deriveMistralToolCallId } from "./mistral-messages.ts";
import type { MistralCompletionEvent } from "./mistral-wire.ts";

function getMistralCachedPromptTokens(usage: unknown, promptTokens: number): number {
	const rawUsage = usage as {
		promptTokensDetails?: { cachedTokens?: unknown } | null;
		prompt_tokens_details?: { cached_tokens?: unknown } | null;
		promptTokenDetails?: { cachedTokens?: unknown } | null;
		prompt_token_details?: { cached_tokens?: unknown } | null;
		numCachedTokens?: unknown;
		num_cached_tokens?: unknown;
	};
	const rawCachedTokens =
		rawUsage.promptTokensDetails?.cachedTokens ??
		rawUsage.prompt_tokens_details?.cached_tokens ??
		rawUsage.promptTokenDetails?.cachedTokens ??
		rawUsage.prompt_token_details?.cached_tokens ??
		rawUsage.numCachedTokens ??
		rawUsage.num_cached_tokens ??
		0;
	const cachedTokens = typeof rawCachedTokens === "number" && Number.isFinite(rawCachedTokens) ? rawCachedTokens : 0;
	return Math.min(promptTokens, Math.max(0, cachedTokens));
}

type OpenTextBlock = TextContent | ThinkingContent;

/** Stream state of one Mistral tool call, kept off the content block so it never reaches partials. */
type OpenToolCall = { block: ToolCall; contentIndex: number; arguments: ToolCallArgumentsStream };

export async function consumeChatStream(
	model: Model<"mistral-conversations">,
	output: AssistantMessage,
	events: AssistantMessageEventStream,
	mistralStream: AsyncIterable<MistralCompletionEvent>,
	onProviderStreamEvent: StreamOptions["onProviderStreamEvent"],
): Promise<void> {
	const text: { current: OpenTextBlock | null } = { current: null };
	const blockIndex = () => output.content.length - 1;
	const toolCalls: OpenToolCall[] = [];
	const toolCallsById = new Map<string, OpenToolCall>();
	const latestToolCallByIndex = new Map<number, OpenToolCall>();

	const finishTextBlock = () => {
		const block = text.current;
		text.current = null;
		if (block === null) return;
		if (block.type === "text") {
			events.push({ type: "text_end", contentIndex: blockIndex(), content: block.text, partial: output });
		} else {
			events.push({ type: "thinking_end", contentIndex: blockIndex(), content: block.thinking, partial: output });
		}
	};

	const appendDelta = (type: OpenTextBlock["type"], rawDelta: string) => {
		const delta = sanitizeSurrogates(rawDelta);
		// GLM models on Mistral send empty content deltas around thinking and tool calls.
		// Opening a block for them splits thinking into multiple blocks, which Mistral rejects on replay.
		if (!delta) return;
		let block = text.current;
		if (block === null || block.type !== type) {
			finishTextBlock();
			block = type === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
			text.current = block;
			output.content.push(block);
			events.push(
				block.type === "text"
					? { type: "text_start", contentIndex: blockIndex(), partial: output }
					: { type: "thinking_start", contentIndex: blockIndex(), partial: output },
			);
		}
		if (block.type === "text") {
			block.text += delta;
			events.push({ type: "text_delta", contentIndex: blockIndex(), delta, partial: output });
		} else {
			block.thinking += delta;
			events.push({ type: "thinking_delta", contentIndex: blockIndex(), delta, partial: output });
		}
	};

	for await (const event of mistralStream) {
		const chunk = event.data;
		await onProviderStreamEvent?.(chunk, model);
		// Mistral's streamed CompletionChunk carries an id field. Keep the first non-empty one,
		// mirroring how OpenAI-style streaming exposes a stable response identifier per stream.
		if (!output.responseId && chunk.id) output.responseId = chunk.id;

		if (chunk.usage) {
			const promptTokens = chunk.usage.prompt_tokens || 0;
			const cachedPromptTokens = getMistralCachedPromptTokens(chunk.usage, promptTokens);

			output.usage.input = Math.max(0, promptTokens - cachedPromptTokens);
			output.usage.output = chunk.usage.completion_tokens || 0;
			output.usage.cacheRead = cachedPromptTokens;
			output.usage.cacheWrite = 0;
			output.usage.totalTokens =
				chunk.usage.total_tokens ||
				output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
			calculateCost(model, output.usage);
		}

		const choice = chunk.choices[0];
		if (!choice) continue;

		if (choice.finish_reason) {
			output.rawStopReason = choice.finish_reason;
			const stopReasonResult = mapChatStopReason(choice.finish_reason);
			output.stopReason = stopReasonResult.stopReason;
			if (stopReasonResult.errorMessage) {
				output.errorMessage = stopReasonResult.errorMessage;
			}
		}

		const delta = choice.delta;
		if (delta === undefined) continue;
		if (delta.content !== null && delta.content !== undefined) {
			const contentItems = typeof delta.content === "string" ? [delta.content] : delta.content;
			for (const item of contentItems) {
				if (typeof item === "string") {
					appendDelta("text", item);
				} else if (item.type === "thinking") {
					appendDelta(
						"thinking",
						(item.thinking ?? [])
							.map((part) => part.text ?? "")
							.filter((part) => part.length > 0)
							.join(""),
					);
				} else if (item.type === "text") {
					appendDelta("text", item.text ?? "");
				}
			}
		}

		for (const toolCall of delta.tool_calls ?? []) {
			finishTextBlock();
			const index = toolCall.index ?? 0;
			const id = toolCall.id && toolCall.id !== "null" ? toolCall.id : undefined;
			// A chunk with an id names its call. A chunk without one continues the latest call of its index, so
			// parallel calls that share an index stay apart as long as each carries its own id.
			let open = id === undefined ? latestToolCallByIndex.get(index) : toolCallsById.get(id);
			if (!open) {
				const block: ToolCall = {
					type: "toolCall",
					id: id ?? deriveMistralToolCallId(`toolcall:${index}`, 0),
					name: toolCall.function.name,
					arguments: {},
				};
				output.content.push(block);
				open = { block, contentIndex: output.content.length - 1, arguments: new ToolCallArgumentsStream() };
				toolCalls.push(open);
				if (id !== undefined) toolCallsById.set(id, open);
				events.push({ type: "toolcall_start", contentIndex: open.contentIndex, partial: output });
			}
			latestToolCallByIndex.set(index, open);

			const argsDelta =
				typeof toolCall.function.arguments === "string"
					? toolCall.function.arguments
					: JSON.stringify(toolCall.function.arguments || {});
			open.block.arguments = open.arguments.append(argsDelta);
			events.push({
				type: "toolcall_delta",
				contentIndex: open.contentIndex,
				delta: argsDelta,
				partial: output,
			});
		}
	}

	finishTextBlock();
	for (const open of toolCalls) {
		Object.assign(open.block, open.arguments.finish());
		events.push({
			type: "toolcall_end",
			contentIndex: open.contentIndex,
			toolCall: open.block,
			partial: output,
		});
	}
}

function mapChatStopReason(reason: string): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case "stop":
			return { stopReason: "stop" };
		case "length":
		case "model_length":
			return { stopReason: "length" };
		case "tool_calls":
			return { stopReason: "toolUse" };
		default:
			return { stopReason: "error", errorMessage: `Provider stopped with: ${reason}` };
	}
}
