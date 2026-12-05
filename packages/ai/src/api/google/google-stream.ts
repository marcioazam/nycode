import type { GenerateContentResponse } from "@google/genai";
import { calculateCost } from "../../models/models.ts";
import type { JsonObject } from "../../types/json.ts";
import type { AssistantMessage, TextContent, ThinkingContent, ToolCall } from "../../types/messages.ts";
import type { Api, Model } from "../../types/model-types.ts";
import type { StreamOptions } from "../../types/request-options.ts";
import type { AssistantMessageEventStream } from "../../utils/stream/event-stream.ts";
import { withEnvStreamIdleTimeout } from "../../utils/stream/stream-idle.ts";
import {
	formatGooglePromptBlockError,
	isThinkingPart,
	mapStopReason,
	retainThoughtSignature,
	shouldStartNewGoogleTextBlock,
} from "./google-shared.ts";

// Counter for generating unique tool call IDs
let toolCallCounter = 0;

/**
 * Turns a streamed Gemini response (Google AI Studio or Vertex AI, which share the SDK's response type) into
 * assistant message events on `stream`, filling `output`. Ends `stream` with `done`; throws when the response
 * ends without a usable finish reason, which the caller reports as an error event. `label` names the service in
 * that error.
 */
export async function processGoogleStream(
	googleStream: AsyncIterable<GenerateContentResponse>,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<Api>,
	options: Pick<StreamOptions, "env" | "signal" | "onProviderStreamEvent"> | undefined,
	label: string,
): Promise<void> {
	stream.push({ type: "start", partial: output });
	let currentBlock: TextContent | ThinkingContent | null = null;
	let receivedChunkCount = 0;
	let promptBlockError: string | undefined;
	const blocks = output.content;
	const blockIndex = () => blocks.length - 1;
	for await (const chunk of withEnvStreamIdleTimeout(googleStream, options?.env, options?.signal)) {
		await options?.onProviderStreamEvent?.(chunk, model);
		receivedChunkCount++;
		if (chunk.promptFeedback?.blockReason) {
			promptBlockError ??= formatGooglePromptBlockError(label, chunk.promptFeedback);
		}
		// @google/genai documents GenerateContentResponse.responseId as an output-only field
		// used to identify each response. Keep the first non-empty one from the stream.
		if (!output.responseId && chunk.responseId) output.responseId = chunk.responseId;
		const candidate = chunk.candidates?.[0];
		if (candidate?.content?.parts) {
			for (const part of candidate.content.parts) {
				if (part.text !== undefined) {
					const isThinking = isThinkingPart(part);
					if (!currentBlock || shouldStartNewGoogleTextBlock(currentBlock, isThinking, part.thoughtSignature)) {
						if (currentBlock) {
							if (currentBlock.type === "text") {
								stream.push({
									type: "text_end",
									contentIndex: blocks.length - 1,
									content: currentBlock.text,
									partial: output,
								});
							} else {
								stream.push({
									type: "thinking_end",
									contentIndex: blockIndex(),
									content: currentBlock.thinking,
									partial: output,
								});
							}
						}
						if (isThinking) {
							currentBlock = { type: "thinking", thinking: "" };
							output.content.push(currentBlock);
							stream.push({ type: "thinking_start", contentIndex: blockIndex(), partial: output });
						} else {
							currentBlock = { type: "text", text: "" };
							output.content.push(currentBlock);
							stream.push({ type: "text_start", contentIndex: blockIndex(), partial: output });
						}
					}
					if (currentBlock.type === "thinking") {
						currentBlock.thinking += part.text;
						currentBlock.thinkingSignature = retainThoughtSignature(
							currentBlock.thinkingSignature,
							part.thoughtSignature,
						);
						stream.push({
							type: "thinking_delta",
							contentIndex: blockIndex(),
							delta: part.text,
							partial: output,
						});
					} else {
						currentBlock.text += part.text;
						currentBlock.textSignature = retainThoughtSignature(
							currentBlock.textSignature,
							part.thoughtSignature,
						);
						stream.push({
							type: "text_delta",
							contentIndex: blockIndex(),
							delta: part.text,
							partial: output,
						});
					}
				}

				if (part.functionCall) {
					if (currentBlock) {
						if (currentBlock.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: blockIndex(),
								content: currentBlock.text,
								partial: output,
							});
						} else {
							stream.push({
								type: "thinking_end",
								contentIndex: blockIndex(),
								content: currentBlock.thinking,
								partial: output,
							});
						}
						currentBlock = null;
					}

					// Generate unique ID if not provided or if it's a duplicate
					const providedId = part.functionCall.id;
					const needsNewId =
						!providedId || output.content.some((b) => b.type === "toolCall" && b.id === providedId);
					const toolCallId = needsNewId
						? `${part.functionCall.name}_${Date.now()}_${++toolCallCounter}`
						: providedId;

					const toolCall: ToolCall = {
						type: "toolCall",
						id: toolCallId,
						name: part.functionCall.name || "",
						// A protobuf Struct on the wire: a JSON object by construction.
						arguments: (part.functionCall.args as JsonObject | undefined) ?? {},
						...(part.thoughtSignature && { thoughtSignature: part.thoughtSignature }),
					};

					output.content.push(toolCall);
					stream.push({ type: "toolcall_start", contentIndex: blockIndex(), partial: output });
					stream.push({
						type: "toolcall_delta",
						contentIndex: blockIndex(),
						delta: JSON.stringify(toolCall.arguments),
						partial: output,
					});
					stream.push({ type: "toolcall_end", contentIndex: blockIndex(), toolCall, partial: output });
				}
			}
		}

		if (candidate?.finishReason) {
			output.rawStopReason = candidate.finishReason;
			output.stopReason = mapStopReason(candidate.finishReason);
			if (output.content.some((b) => b.type === "toolCall") && output.stopReason === "stop") {
				output.stopReason = "toolUse";
			}
		}

		if (chunk.usageMetadata) {
			output.usage = {
				input: (chunk.usageMetadata.promptTokenCount || 0) - (chunk.usageMetadata.cachedContentTokenCount || 0),
				output: (chunk.usageMetadata.candidatesTokenCount || 0) + (chunk.usageMetadata.thoughtsTokenCount || 0),
				cacheRead: chunk.usageMetadata.cachedContentTokenCount || 0,
				cacheWrite: 0,
				reasoning: chunk.usageMetadata.thoughtsTokenCount || 0,
				totalTokens: chunk.usageMetadata.totalTokenCount || 0,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0,
				},
			};
			calculateCost(model, output.usage);
		}
	}

	if (currentBlock) {
		if (currentBlock.type === "text") {
			stream.push({
				type: "text_end",
				contentIndex: blockIndex(),
				content: currentBlock.text,
				partial: output,
			});
		} else {
			stream.push({
				type: "thinking_end",
				contentIndex: blockIndex(),
				content: currentBlock.thinking,
				partial: output,
			});
		}
	}

	if (options?.signal?.aborted) {
		throw new Error("Request was aborted");
	}

	if (output.stopReason === "pending") {
		if (promptBlockError) throw new Error(promptBlockError);
		const chunkLabel = receivedChunkCount === 1 ? "chunk" : "chunks";
		throw new Error(
			`${label} stream ended without a finish reason after receiving ${receivedChunkCount} ${chunkLabel}`,
		);
	}
	if (output.stopReason === "aborted" || output.stopReason === "error") {
		const errorMessage = output.rawStopReason
			? `Provider stopped with: ${output.rawStopReason}`
			: "An unknown error occurred";
		throw new Error(errorMessage);
	}

	stream.push({ type: "done", reason: output.stopReason, message: output });
	stream.end();
}
