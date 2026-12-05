// Conversion of nycode messages, system prompt and tools to Anthropic Messages format.

import type {
	BetaTool,
	BetaCacheControlEphemeral as CacheControlEphemeral,
	BetaContentBlockParam as ContentBlockParam,
	BetaMessageParam as MessageParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import type { ImageContent, Message, TextContent, ToolResultMessage } from "../../types/messages.ts";
import type { Tool } from "../../types/tools-and-context.ts";
import { sanitizeSurrogates } from "../../utils/text/sanitize-unicode.ts";
import { renderSystemMessageUpdate, SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "../../utils/text/text.ts";
import {
	getJsonSchemaToolParameters,
	prefersJsonSchemaStrictSampling,
	resolveJsonSchemaStrictSampling,
	type UnsupportedStrictSchemaKeywordCheck,
} from "../constrained-sampling.ts";
import { splitErrorToolResultImages } from "../transform-messages.ts";

// Claude Code 2.x tool names (canonical casing)
// Source: https://cchistory.mariozechner.at/data/prompts-2.1.11.md
// To update: https://github.com/badlogic/cchistory
const claudeCodeTools = [
	"Read",
	"Write",
	"Edit",
	"Bash",
	"Grep",
	"Glob",
	"AskUserQuestion",
	"EnterPlanMode",
	"ExitPlanMode",
	"KillShell",
	"NotebookEdit",
	"Skill",
	"Task",
	"TaskOutput",
	"TodoWrite",
	"WebFetch",
	"WebSearch",
];

const ccToolLookup = new Map(claudeCodeTools.map((t) => [t.toLowerCase(), t]));

// Convert tool name to CC canonical casing if it matches (case-insensitive)
const toClaudeCodeName = (name: string) => ccToolLookup.get(name.toLowerCase()) ?? name;

export const fromClaudeCodeName = (name: string, tools?: Tool[]) => {
	if (tools && tools.length > 0) {
		const lowerName = name.toLowerCase();
		const matchedTool = tools.find((tool) => tool.name.toLowerCase() === lowerName);
		if (matchedTool) return matchedTool.name;
	}
	return name;
};

function convertImageBlock(image: ImageContent) {
	return {
		type: "image" as const,
		source: {
			type: "base64" as const,
			media_type: image.mimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
			data: image.data,
		},
	};
}

/**
 * Convert content blocks to Anthropic API format
 */
function convertContentBlocks(content: (TextContent | ImageContent)[]):
	| string
	| Array<
			| { type: "text"; text: string }
			| {
					type: "image";
					source: {
						type: "base64";
						media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
						data: string;
					};
			  }
	  > {
	// If only text blocks, return as concatenated string for simplicity
	const hasImages = content.some((c) => c.type === "image");
	if (!hasImages) {
		return sanitizeSurrogates(content.map((c) => (c as TextContent).text).join("\n"));
	}

	// If we have images, convert to content block array
	const blocks = content.map((block) => {
		if (block.type === "text") {
			return {
				type: "text" as const,
				text: sanitizeSurrogates(block.text),
			};
		}
		return convertImageBlock(block);
	});

	// If only images (no text), add placeholder text block
	const hasText = blocks.some((b) => b.type === "text");
	if (!hasText) {
		blocks.unshift({
			type: "text" as const,
			text: "(see attached image)",
		});
	}

	return blocks;
}

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

export const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;

const ANTHROPIC_CHECKPOINT_INTERVAL = 15;

const ANTHROPIC_CHECKPOINT_MIN_MESSAGES = 20;

const SYSTEM_CWD_SECTION = /(?:\n\n)?(<cwd>\n[^\n]*\n<\/cwd>)(?=\n\n|$)/;

type AnthropicSystemTextBlock = {
	type: "text";
	text: string;
	cache_control?: CacheControlEphemeral;
};

/**
 * Build Anthropic `system` blocks. The text splits at SYSTEM_PROMPT_DYNAMIC_BOUNDARY into a static and a dynamic
 * cached block (Claude Code audit finding 22), and the volatile `<cwd>` section leaves the cached prefix so sessions
 * in different worktrees share the static `tools + system` cache. With a split the tiny identity block stays
 * unmarked so the system side spends at most two of Anthropic's four cache breakpoints.
 */
export function buildAnthropicSystemBlocks(
	sanitizedSystemText: string,
	isOAuthToken: boolean,
	cacheControl?: CacheControlEphemeral,
): AnthropicSystemTextBlock[] {
	const boundary = sanitizedSystemText.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
	const segments = (
		boundary === -1
			? [sanitizedSystemText]
			: [
					sanitizedSystemText.slice(0, boundary).trim(),
					sanitizedSystemText
						.slice(boundary + SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length)
						.replaceAll(SYSTEM_PROMPT_DYNAMIC_BOUNDARY, "")
						.trim(),
				]
	).filter((segment) => segment.length > 0);
	const blocks: AnthropicSystemTextBlock[] = [];
	if (isOAuthToken) {
		blocks.push({
			type: "text",
			text: "You are Claude Code, Anthropic's official CLI for Claude.",
			...(cacheControl && segments.length < 2 ? { cache_control: cacheControl } : {}),
		});
	}
	for (const segment of segments) blocks.push(...systemSegmentBlocks(segment, cacheControl));
	return blocks;
}

/** One system segment as a cached block, with a `<cwd>` section moved out into a trailing uncached block. */
function systemSegmentBlocks(
	text: string,
	cacheControl: CacheControlEphemeral | undefined,
): AnthropicSystemTextBlock[] {
	if (!cacheControl) return [{ type: "text", text }];
	const cwdMatch = SYSTEM_CWD_SECTION.exec(text);
	const cwdSection = cwdMatch?.[1];
	if (!cwdMatch || cwdSection === undefined) return [{ type: "text", text, cache_control: cacheControl }];
	const before = text.slice(0, cwdMatch.index);
	const after = text.slice(cwdMatch.index + cwdMatch[0].length);
	const staticText = before.length > 0 ? `${before}${after}` : after.replace(/^\n\n/, "");
	const cwdBlock: AnthropicSystemTextBlock = { type: "text", text: cwdSection };
	return staticText.length > 0
		? [{ type: "text", text: staticText, cache_control: cacheControl }, cwdBlock]
		: [cwdBlock];
}

function attachMessageCacheControl(message: MessageParam, cacheControl: CacheControlEphemeral): boolean {
	if (message.role !== "user" && message.role !== "system") return false;
	if (Array.isArray(message.content)) {
		const lastBlock = message.content[message.content.length - 1];
		if (
			lastBlock &&
			(lastBlock.type === "text" ||
				lastBlock.type === "image" ||
				lastBlock.type === "tool_result" ||
				lastBlock.type === "tool_addition" ||
				lastBlock.type === "tool_removal")
		) {
			(lastBlock as { cache_control?: CacheControlEphemeral }).cache_control = cacheControl;
			return true;
		}
		return false;
	}
	if (typeof message.content === "string") {
		message.content = [
			{
				type: "text",
				text: message.content,
				cache_control: cacheControl,
			},
		];
		return true;
	}
	return false;
}

// Normalize tool call IDs to match Anthropic's required pattern and length
export function normalizeToolCallId(id: string): string {
	return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function convertToolResult(msg: ToolResultMessage, content = msg.content): ContentBlockParam {
	return {
		type: "tool_result",
		tool_use_id: msg.toolCallId,
		content: convertContentBlocks(content),
		is_error: msg.isError,
	};
}

interface ConvertedAnthropicMessages {
	messages: MessageParam[];
	assistantLevels: Map<number, AnthropicEffort>;
}

export function convertMessages(
	transformedMessages: Message[],
	isOAuthToken: boolean,
	cacheControl?: CacheControlEphemeral,
	allowEmptySignature = false,
	managedProvider?: string,
	/** Converts tool definitions for native `tool_addition` blocks; undefined when tool changes are not native. */
	convertToolDefinitions?: (tools: Tool[]) => BetaTool[],
	maxMessageCacheBreakpoints = cacheControl ? 2 : 0,
): ConvertedAnthropicMessages {
	const params: MessageParam[] = [];
	const assistantLevels = new Map<number, AnthropicEffort>();
	// Later system messages are held back and emitted directly before the next assistant
	// message that is sent (or at the end of the transcript). Assistant messages that convert to
	// no blocks are dropped, so holding past them keeps an update from landing before a user
	// message (#11091). Anthropic requires `tool_result` blocks to
	// immediately follow their `tool_use`, so a system message between them is rejected; this
	// also mirrors where the managed-effort system messages are inserted. As a result an
	// update placed before a user message in the transcript lands after it on the wire.
	const pendingSystemMessages: MessageParam[] = [];
	const flushPendingSystemMessages = (): void => {
		params.push(...pendingSystemMessages);
		pendingSystemMessages.length = 0;
	};

	for (let i = 0; i < transformedMessages.length; i++) {
		const msg = messageAt(transformedMessages, i);

		if (msg.role === "system") {
			// Later system messages only reach this point when the model accepts them natively;
			// otherwise the transcript was collapsed into the leading message before conversion.
			const text = renderSystemMessageUpdate(msg);
			const blocks: ContentBlockParam[] = [];
			if (text.length > 0) blocks.push({ type: "text", text: sanitizeSurrogates(text) });
			if (convertToolDefinitions) {
				const added = msg.toolsAdded ?? [];
				const redefined = new Set(added.map((tool) => tool.name));
				for (const tool of msg.toolsRemoved ?? []) {
					// A new definition under the same name replaces the old one, so no removal is needed.
					if (redefined.has(tool.name)) continue;
					blocks.push({
						type: "tool_removal",
						tool: { type: "tool_reference", name: isOAuthToken ? toClaudeCodeName(tool.name) : tool.name },
					});
				}
				for (const definition of convertToolDefinitions(added)) {
					blocks.push({ type: "tool_addition", tool: { type: "tool_definition", definition } });
				}
			}
			if (blocks.length > 0) pendingSystemMessages.push({ role: "system", content: blocks });
		} else if (msg.role === "user") {
			if (typeof msg.content === "string") {
				if (msg.content.trim().length > 0) {
					params.push({
						role: "user",
						content: sanitizeSurrogates(msg.content),
					});
				}
			} else {
				const blocks: ContentBlockParam[] = msg.content.map((item) => {
					if (item.type === "text") {
						return {
							type: "text",
							text: sanitizeSurrogates(item.text),
						};
					} else {
						return convertImageBlock(item);
					}
				});
				const filteredBlocks = blocks.filter((b) => {
					if (b.type === "text") {
						return b.text.trim().length > 0;
					}
					return true;
				});
				if (filteredBlocks.length === 0) continue;
				params.push({
					role: "user",
					content: filteredBlocks,
				});
			}
		} else if (msg.role === "assistant") {
			const blocks: ContentBlockParam[] = [];

			for (const block of msg.content) {
				if (block.type === "text") {
					if (block.text.trim().length === 0) continue;
					blocks.push({
						type: "text",
						text: sanitizeSurrogates(block.text),
					});
				} else if (block.type === "thinking") {
					// Redacted thinking: pass the opaque payload back as redacted_thinking
					if (block.redacted) {
						// Without the opaque payload the block cannot be replayed: Anthropic rejects it.
						if (block.thinkingSignature) {
							blocks.push({ type: "redacted_thinking", data: block.thinkingSignature });
						}
						continue;
					}
					const thinkingSignature = block.thinkingSignature;
					const hasThinkingSignature = !!thinkingSignature && thinkingSignature.trim().length > 0;
					if (block.thinking.trim().length === 0 && !hasThinkingSignature) continue;
					// If thinking signature is missing/empty (e.g., from aborted stream),
					// convert to plain text for Anthropic. Some compatible providers emit
					// and accept empty signatures, so let marked models preserve the block.
					if (!hasThinkingSignature) {
						blocks.push(
							allowEmptySignature
								? {
										type: "thinking",
										thinking: sanitizeSurrogates(block.thinking),
										signature: "",
									}
								: {
										type: "text",
										text: sanitizeSurrogates(block.thinking),
									},
						);
					} else {
						blocks.push({
							type: "thinking",
							thinking: sanitizeSurrogates(block.thinking),
							signature: thinkingSignature,
						});
					}
				} else if (block.type === "toolCall") {
					blocks.push({
						type: "tool_use",
						id: block.id,
						name: isOAuthToken ? toClaudeCodeName(block.name) : block.name,
						input: block.arguments ?? {},
					});
				}
			}
			if (blocks.length === 0) continue;
			flushPendingSystemMessages();
			const messageIndex = params.length;
			params.push({
				role: "assistant",
				content: blocks,
			});
			if (
				managedProvider !== undefined &&
				msg.api === "anthropic-messages" &&
				msg.provider === managedProvider &&
				isAnthropicEffort(msg.providerThinkingLevel)
			) {
				assistantLevels.set(messageIndex, msg.providerThinkingLevel);
			}
		} else if (msg.role === "toolResult") {
			// Collect all consecutive toolResult messages, needed for z.ai Anthropic endpoint.
			const toolResults: ContentBlockParam[] = [];
			// Anthropic rejects error tool results that contain anything but text, so their images follow
			// all tool results of the turn, which must come first in the user message (#10794).
			const errorImages: ContentBlockParam[] = [];
			let j = i;
			for (let toolMsg = transformedMessages[j]; toolMsg?.role === "toolResult"; toolMsg = transformedMessages[j]) {
				const split = splitErrorToolResultImages(toolMsg);
				toolResults.push(convertToolResult(toolMsg, split?.content));
				if (split) {
					errorImages.push({ type: "text", text: split.caption }, ...split.images.map(convertImageBlock));
				}
				j++;
			}

			// Skip the messages we've already processed.
			i = j - 1;

			params.push({
				role: "user",
				content: [...toolResults, ...errorImages],
			});
		}
	}

	flushPendingSystemMessages();

	// Add cache_control to an optional stable checkpoint (every 15 messages) and the tail message,
	// staying strictly within Anthropic's 4-breakpoint limit and monotonic TTL order.
	if (cacheControl && params.length > 0 && maxMessageCacheBreakpoints >= 1) {
		const tailAttached = attachMessageCacheControl(messageAt(params, params.length - 1), cacheControl);
		const remainingSlots = maxMessageCacheBreakpoints - (tailAttached ? 1 : 0);
		if (remainingSlots >= 1 && params.length >= ANTHROPIC_CHECKPOINT_MIN_MESSAGES) {
			const baseAnchor =
				Math.floor((params.length - 2) / ANTHROPIC_CHECKPOINT_INTERVAL) * ANTHROPIC_CHECKPOINT_INTERVAL;
			for (let index = baseAnchor; index >= Math.max(0, baseAnchor - 3); index--) {
				const candidate = params[index];
				if (
					candidate !== undefined &&
					index < params.length - 1 &&
					attachMessageCacheControl(candidate, cacheControl)
				) {
					break;
				}
			}
		}
	}

	return { messages: params, assistantLevels };
}

/** The message at an index the caller has just bounded; a miss is an internal error, never data. */
function messageAt<T>(items: readonly T[], index: number): T {
	const item = items[index];
	if (item === undefined) throw new Error(`Internal error: no message at index ${index}`);
	return item;
}

function isAnthropicEffort(value: unknown): value is AnthropicEffort {
	return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max";
}

export function insertThinkingLevelMessages(
	converted: ConvertedAnthropicMessages,
	activeEffort: AnthropicEffort,
): MessageParam[] {
	const messages: MessageParam[] = [];
	for (const [index, message] of converted.messages.entries()) {
		const historicalEffort = converted.assistantLevels.get(index);
		if (historicalEffort !== undefined) {
			messages.push({ role: "system", content: [], output_config: { effort: historicalEffort } });
		}
		messages.push(message);
	}
	messages.push({ role: "system", content: [], output_config: { effort: activeEffort } });
	return messages;
}

// Keywords Anthropic strict tool use rejects with a 400 for the whole request.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs#json-schema-limitations
const ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS = new Set([
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"maxItems",
	"uniqueItems",
	"minContains",
	"maxContains",
	"minProperties",
	"maxProperties",
]);

const ANTHROPIC_STRICT_STRING_FORMATS = new Set([
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
]);

const isAnthropicStrictUnsupportedKeyword: UnsupportedStrictSchemaKeywordCheck = (key, value) => {
	if (ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS.has(key)) return true;
	if (key === "minItems") return value !== 0 && value !== 1;
	if (key === "format") return typeof value !== "string" || !ANTHROPIC_STRICT_STRING_FORMATS.has(value);
	return false;
};

export function convertTools(
	tools: Tool[],
	isOAuthToken: boolean,
	supportsEagerToolInputStreaming: boolean,
	supportsStrictTools: boolean,
	cacheControl?: CacheControlEphemeral,
	disablePreferredStrictTools = false,
): BetaTool[] {
	return tools.map((tool, index) => {
		const strict =
			disablePreferredStrictTools && prefersJsonSchemaStrictSampling(tool)
				? undefined
				: resolveJsonSchemaStrictSampling(tool, supportsStrictTools, isAnthropicStrictUnsupportedKeyword);
		const parameters = getJsonSchemaToolParameters(tool, strict, isAnthropicStrictUnsupportedKeyword);
		const schema = parameters as {
			properties?: unknown;
			required?: string[];
			additionalProperties?: unknown;
			$schema?: string;
			$defs?: unknown;
			definitions?: unknown;
		};
		// Keep the declared dialect so nested keywords (such as Draft 7 tuple items) are read correctly.
		// Keep shared definitions for property $refs and additionalProperties for extra arguments.
		// Other root keywords stay out: Anthropic rejects root anyOf/oneOf/allOf with a 400.
		const legacyInputSchema = {
			type: "object" as const,
			properties: schema.properties ?? {},
			required: schema.required ?? [],
			...(schema.additionalProperties === undefined ? {} : { additionalProperties: schema.additionalProperties }),
			...(schema.$schema === undefined ? {} : { $schema: schema.$schema }),
			...(schema.$defs === undefined ? {} : { $defs: schema.$defs }),
			...(schema.definitions === undefined ? {} : { definitions: schema.definitions }),
		};
		const inputSchema =
			strict === true
				? {
						...(parameters as Record<string, unknown>),
						...legacyInputSchema,
					}
				: legacyInputSchema;

		return {
			name: isOAuthToken ? toClaudeCodeName(tool.name) : tool.name,
			description: tool.description,
			...(supportsEagerToolInputStreaming ? { eager_input_streaming: true } : {}),
			...(strict === true ? { strict: true } : {}),
			input_schema: inputSchema,
			...(cacheControl && index === tools.length - 1 ? { cache_control: cacheControl } : {}),
		};
	});
}
