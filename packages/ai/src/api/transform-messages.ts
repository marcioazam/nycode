import type {
	AssistantMessage,
	ImageContent,
	Message,
	TextContent,
	ToolCall,
	ToolResultMessage,
} from "../types/messages.ts";
import type { Api, Model } from "../types/model-types.ts";

const NON_VISION_USER_IMAGE_PLACEHOLDER = "(image omitted: model does not support images)";
const NON_VISION_TOOL_IMAGE_PLACEHOLDER = "(tool image omitted: model does not support images)";
const ERROR_TOOL_IMAGE_PLACEHOLDER = "(image attached after the tool results)";
const BUDGET_OMITTED_IMAGE_PLACEHOLDER = "(image omitted: provider request image budget exceeded)";
export const DEFAULT_ANTHROPIC_MAX_IMAGES_PER_REQUEST = 100;
export const DEFAULT_MAX_IMAGE_REQUEST_BYTES = 25 * 1024 * 1024;

/** An error tool result split into a text-only result and the images to send after the tool results. */
export interface SplitErrorToolResult {
	/** The result content with each run of images replaced by a note. */
	content: TextContent[];
	/** Text naming the tool call, to send before `images`. */
	caption: string;
	images: ImageContent[];
}

/**
 * Split the images out of an error tool result, for APIs that reject images in error results
 * (Anthropic, and Claude on Bedrock). Send the returned content as the tool result and the caption and
 * images after all tool results of the turn, in the same user message. Returns undefined for results
 * that need no split (#10794).
 */
export function splitErrorToolResultImages(msg: ToolResultMessage): SplitErrorToolResult | undefined {
	if (!msg.isError) return undefined;
	const images = msg.content.filter((block): block is ImageContent => block.type === "image");
	if (images.length === 0) return undefined;
	return {
		content: replaceImagesWithPlaceholder(msg.content, ERROR_TOOL_IMAGE_PLACEHOLDER),
		caption: `Images from the error result of tool call ${msg.toolCallId} (${msg.toolName}):`,
		images,
	};
}

function replaceImagesWithPlaceholder(content: (TextContent | ImageContent)[], placeholder: string): TextContent[] {
	const result: TextContent[] = [];
	let previousWasPlaceholder = false;

	for (const block of content) {
		if (block.type === "image") {
			if (!previousWasPlaceholder) {
				result.push({ type: "text", text: placeholder });
			}
			previousWasPlaceholder = true;
			continue;
		}

		result.push(block);
		previousWasPlaceholder = block.text === placeholder;
	}

	return result;
}

function downgradeUnsupportedImages<TApi extends Api>(messages: Message[], model: Model<TApi>): Message[] {
	if (model.input.includes("image")) {
		return messages;
	}

	return messages.map((msg) => {
		if (msg.role === "user" && Array.isArray(msg.content)) {
			return {
				...msg,
				content: replaceImagesWithPlaceholder(msg.content, NON_VISION_USER_IMAGE_PLACEHOLDER),
			};
		}

		if (msg.role === "toolResult") {
			return {
				...msg,
				content: replaceImagesWithPlaceholder(msg.content, NON_VISION_TOOL_IMAGE_PLACEHOLDER),
			};
		}

		return msg;
	});
}

/**
 * Enforce per-message image count, per-request image count, and cumulative image byte caps
 * from `model.inputLimits`. Returns the exact input `messages` array reference when within
 * budget so prompt cache prefixes are never mutated on normal turns. When over budget,
 * preserves the newest images and replaces older excess images with a text placeholder.
 */
export function enforceProviderImageBudget<TApi extends Api>(messages: Message[], model: Model<TApi>): Message[] {
	if (!model.input.includes("image")) return messages;
	const maxPerMessage = model.inputLimits?.images?.maxPerMessage;
	const maxPerRequest =
		model.inputLimits?.images?.maxPerRequest ??
		(model.api === "anthropic-messages" ? DEFAULT_ANTHROPIC_MAX_IMAGES_PER_REQUEST : undefined);
	const maxRequestBytes = model.inputLimits?.maxRequestBytes ?? DEFAULT_MAX_IMAGE_REQUEST_BYTES;

	// Fast pass: inspect whether any message or request ceiling is exceeded.
	let totalImages = 0;
	let totalBytes = 0;
	let exceedsPerMessage = false;
	for (const msg of messages) {
		if ((msg.role !== "user" && msg.role !== "toolResult") || !Array.isArray(msg.content)) continue;
		let messageImages = 0;
		for (const block of msg.content) {
			if (block.type === "image") {
				messageImages++;
				totalImages++;
				totalBytes += block.data.length;
			}
		}
		if (maxPerMessage !== undefined && messageImages > maxPerMessage) {
			exceedsPerMessage = true;
		}
	}

	if (
		!exceedsPerMessage &&
		(maxPerRequest === undefined || totalImages <= maxPerRequest) &&
		totalBytes <= maxRequestBytes
	) {
		return messages;
	}

	let keptRequestImages = 0;
	let keptRequestBytes = 0;
	const updated = [...messages];

	for (const [msgIndex, msg] of [...updated.entries()].reverse()) {
		if ((msg.role !== "user" && msg.role !== "toolResult") || !Array.isArray(msg.content)) continue;
		const content = msg.content;
		let keptInMessage = 0;
		let messageChanged = false;
		const nextBlocks: (TextContent | ImageContent)[] = new Array(content.length);

		for (const [blockIndex, block] of [...content.entries()].reverse()) {
			if (block.type !== "image") {
				nextBlocks[blockIndex] = block;
				continue;
			}
			const withinMessage = maxPerMessage === undefined || keptInMessage + 1 <= maxPerMessage;
			const withinRequest = maxPerRequest === undefined || keptRequestImages + 1 <= maxPerRequest;
			const withinBytes = keptRequestBytes + block.data.length <= maxRequestBytes || keptRequestImages === 0;
			if (withinMessage && withinRequest && withinBytes) {
				keptInMessage++;
				keptRequestImages++;
				keptRequestBytes += block.data.length;
				nextBlocks[blockIndex] = block;
			} else {
				messageChanged = true;
				nextBlocks[blockIndex] = { type: "text", text: BUDGET_OMITTED_IMAGE_PLACEHOLDER };
			}
		}

		if (messageChanged) {
			updated[msgIndex] = { ...msg, content: nextBlocks };
		}
	}

	return updated;
}

/**
 * Normalize tool call ID for cross-provider compatibility.
 * OpenAI Responses API generates IDs that are 450+ chars with special characters like `|`.
 * Anthropic APIs require IDs matching ^[a-zA-Z0-9_-]+$ (max 64 chars).
 */
export function transformMessages<TApi extends Api>(
	messages: Message[],
	model: Model<TApi>,
	normalizeToolCallId?: (id: string, model: Model<TApi>, source: AssistantMessage) => string,
): Message[] {
	// Build a map of original tool call IDs to normalized IDs
	const toolCallIdMap = new Map<string, string>();
	// Normalize null/undefined content from untyped callers (custom tools, hand-built
	// histories, old session files) so downstream code can rely on the type contract.
	const normalizedMessages = messages.map((msg) => (msg.content == null ? { ...msg, content: [] } : msg));
	const imageAwareMessages = enforceProviderImageBudget(downgradeUnsupportedImages(normalizedMessages, model), model);

	// First pass: transform messages (unsupported image downgrade, thinking blocks, tool call ID normalization)
	const transformed = imageAwareMessages.map((msg) => {
		// System and user messages pass through unchanged
		if (msg.role === "system" || msg.role === "user") {
			return msg;
		}

		// Handle toolResult messages - normalize toolCallId if we have a mapping
		if (msg.role === "toolResult") {
			const normalizedId = toolCallIdMap.get(msg.toolCallId);
			if (normalizedId && normalizedId !== msg.toolCallId) {
				return { ...msg, toolCallId: normalizedId };
			}
			return msg;
		}

		// Assistant messages need transformation check
		if (msg.role === "assistant") {
			const assistantMsg = msg;
			const isSameModel =
				assistantMsg.provider === model.provider &&
				assistantMsg.api === model.api &&
				assistantMsg.model === model.id;

			const transformedContent = assistantMsg.content.flatMap((block) => {
				if (block.type === "thinking") {
					// Thinking from another model is dropped. Signatures and encrypted reasoning are
					// only valid for the model that produced them, and sending readable thinking as
					// plain text makes the new model treat it as part of the visible reply.
					if (!isSameModel) return [];
					// Keep redacted and signed blocks even if the thinking text is empty
					// (OpenAI encrypted reasoning); they are needed for replay.
					if (block.redacted || block.thinkingSignature) return block;
					if (!block.thinking || block.thinking.trim() === "") return [];
					return block;
				}

				if (block.type === "text") {
					if (isSameModel) return block;
					return {
						type: "text" as const,
						text: block.text,
					};
				}

				if (block.type === "toolCall") {
					const toolCall = block;
					let normalizedToolCall: ToolCall = toolCall;

					if (!isSameModel && toolCall.thoughtSignature) {
						const { thoughtSignature: _foreignSignature, ...withoutSignature } = toolCall;
						normalizedToolCall = withoutSignature;
					}

					if (!isSameModel && normalizeToolCallId) {
						const normalizedId = normalizeToolCallId(toolCall.id, model, assistantMsg);
						if (normalizedId !== toolCall.id) {
							toolCallIdMap.set(toolCall.id, normalizedId);
							normalizedToolCall = { ...normalizedToolCall, id: normalizedId };
						}
					}

					return normalizedToolCall;
				}

				return block;
			});

			return {
				...assistantMsg,
				content: transformedContent,
			};
		}
		return msg;
	});

	// Second pass: insert synthetic empty tool results for orphaned tool calls
	// and drop orphaned/duplicate toolResult messages whose toolCallId is not open.
	// This preserves thinking signatures and satisfies strict tool call/output pairing.
	const result: Message[] = [];
	let pendingToolCalls: ToolCall[] = [];
	let openToolCallIds = new Set<string>();
	// System messages are transparent to tool-call accounting: one that lands between a tool
	// call and its results is held back and emitted after the results (synthetic ones
	// included), so it never causes a duplicate result for a call that is answered later.
	const heldSystemMessages: Message[] = [];
	const closePendingToolCalls = () => {
		if (pendingToolCalls.length > 0) {
			for (const tc of pendingToolCalls) {
				if (openToolCallIds.has(tc.id)) {
					openToolCallIds.delete(tc.id);
					result.push({
						role: "toolResult",
						toolCallId: tc.id,
						toolName: tc.name,
						content: [{ type: "text", text: "No result provided" }],
						isError: true,
						timestamp: Date.now(),
					});
				}
			}
			pendingToolCalls = [];
			openToolCallIds = new Set();
		}
		result.push(...heldSystemMessages);
		heldSystemMessages.length = 0;
	};

	for (const msg of transformed) {
		if (msg.role === "assistant") {
			// If we have pending orphaned tool calls from a previous assistant, insert synthetic results now
			closePendingToolCalls();

			// Skip errored/aborted assistant messages entirely.
			// These are incomplete turns that shouldn't be replayed:
			// - May have partial content (reasoning without message, incomplete tool calls)
			// - Replaying them can cause API errors (e.g., OpenAI "reasoning without following item")
			// - The model should retry from the last valid state
			const assistantMsg = msg;
			if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
				continue;
			}

			// Track tool calls from this assistant message
			const toolCalls = assistantMsg.content.filter((b): b is ToolCall => b.type === "toolCall");
			if (toolCalls.length > 0) {
				pendingToolCalls = toolCalls;
				openToolCallIds = new Set(toolCalls.map((tc) => tc.id));
			}

			result.push(msg);
		} else if (msg.role === "toolResult") {
			if (!openToolCallIds.has(msg.toolCallId)) {
				continue;
			}
			openToolCallIds.delete(msg.toolCallId);
			result.push(msg);
			if (openToolCallIds.size === 0) {
				closePendingToolCalls();
			}
		} else if (msg.role === "system") {
			if (pendingToolCalls.length > 0) {
				heldSystemMessages.push(msg);
			} else {
				result.push(msg);
			}
		} else if (msg.role === "user") {
			// A new user turn interrupts tool flow - insert synthetic results for orphaned calls
			closePendingToolCalls();
			result.push(msg);
		} else {
			result.push(msg);
		}
	}

	// If the conversation ends with unresolved tool calls, synthesize results now.
	closePendingToolCalls();

	return result;
}
