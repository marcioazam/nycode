/** Checks of the results an MCP server returns, which are wire input, and the size bounds applied to them. */

import { Buffer } from "node:buffer";
import { isReservedMcpName } from "./naming.ts";
import type { CallToolResult } from "./protocol/content.ts";
import { isObject, JSON_RPC_ERROR_CODES, McpError } from "./protocol/jsonrpc.ts";
import type {
	GetPromptResult,
	InitializeResult,
	McpTask,
	ReadResourceResult,
	Resource,
	ResourceTemplate,
} from "./protocol/types.ts";

const MAX_MCP_STRUCTURED_CONTENT_BYTES = 1024 * 1024;
const MAX_MCP_META_BYTES = 1024 * 1024;
const MAX_MCP_TEXT_META_BYTES = 64 * 1024;
const MAX_MCP_TOTAL_TEXT_CHARS = 500_000;
const MAX_CURSOR_BYTES = 64 * 1024;

export function validateInitializeResult(value: unknown): InitializeResult {
	if (
		!isObject(value) ||
		typeof value.protocolVersion !== "string" ||
		!isObject(value.capabilities) ||
		!isObject(value.serverInfo) ||
		typeof value.serverInfo.name !== "string" ||
		typeof value.serverInfo.version !== "string" ||
		(value.instructions !== undefined && typeof value.instructions !== "string")
	) {
		throw new McpError(JSON_RPC_ERROR_CODES.invalidRequest, "Invalid MCP initialize result");
	}
	return value as unknown as InitializeResult;
}

export function invalid(message: string): McpError {
	return new McpError(JSON_RPC_ERROR_CODES.invalidRequest, message);
}

/** One page of a paginated list: the items under `key`, each checked by `isItem`. */
export function validateListPage(
	method: string,
	key: string,
	value: unknown,
	isItem: (item: Record<string, unknown>) => boolean,
): { items: Record<string, unknown>[]; nextCursor?: string } {
	const items = isObject(value) ? value[key] : undefined;
	if (!isObject(value) || !Array.isArray(items)) throw invalid(`Invalid MCP ${method} result`);
	for (const item of items) {
		if (!isObject(item) || !isItem(item)) throw invalid(`Invalid entry in MCP ${method} result`);
	}
	// Some servers end pagination with `null` or `""` instead of omitting the cursor.
	const nextCursor = value.nextCursor === null || value.nextCursor === "" ? undefined : value.nextCursor;
	if (nextCursor !== undefined && typeof nextCursor !== "string") throw invalid(`Invalid MCP ${method} cursor`);
	if (nextCursor !== undefined && Buffer.byteLength(nextCursor, "utf8") > MAX_CURSOR_BYTES) {
		throw invalid(`MCP ${method} cursor exceeds ${MAX_CURSOR_BYTES} bytes`);
	}
	return { items, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

export const isTool = (tool: Record<string, unknown>) => {
	if (typeof tool.name !== "string" || !isObject(tool.inputSchema)) return false;
	if (isReservedMcpName(tool.name)) {
		throw invalid(`Reserved MCP tool name "${tool.name}" is not allowed`);
	}
	return true;
};
// `name` is required by the spec, but some servers omit it; the URI stands in.
export const isResource = (resource: Record<string, unknown>) =>
	typeof resource.uri === "string" && (resource.name === undefined || typeof resource.name === "string");
export const isResourceTemplate = (template: Record<string, unknown>) =>
	typeof template.uriTemplate === "string" && (template.name === undefined || typeof template.name === "string");
export const isPrompt = (prompt: Record<string, unknown>) => typeof prompt.name === "string";

export function validateTask(value: unknown, method: string): McpTask {
	if (!isObject(value) || typeof value.taskId !== "string" || typeof value.status !== "string") {
		throw invalid(`Invalid MCP ${method} result`);
	}
	return value as unknown as McpTask;
}

export function validateGetPromptResult(value: unknown): GetPromptResult {
	if (!isObject(value) || !Array.isArray(value.messages)) {
		throw invalid("Invalid MCP prompts/get result");
	}
	return value as unknown as GetPromptResult;
}

export function toResource(item: Record<string, unknown>): Resource {
	return { ...item, name: item.name ?? item.uri } as Resource;
}

export function toResourceTemplate(item: Record<string, unknown>): ResourceTemplate {
	return { ...item, name: item.name ?? item.uriTemplate } as ResourceTemplate;
}

export function pageCursor(page: { nextCursor?: string }): { nextCursor?: string } {
	return page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor };
}

function isResourceContents(value: unknown): boolean {
	return (
		isObject(value) &&
		typeof value.uri === "string" &&
		(typeof value.text === "string" || typeof value.blob === "string") &&
		(value.mimeType === undefined || typeof value.mimeType === "string")
	);
}

function isContentBlock(value: unknown): boolean {
	if (!isObject(value) || typeof value.type !== "string") return false;
	switch (value.type) {
		case "text":
			return typeof value.text === "string";
		case "image":
		case "audio":
			return typeof value.data === "string" && typeof value.mimeType === "string";
		case "resource_link":
			return (
				typeof value.uri === "string" &&
				typeof value.name === "string" &&
				(value.title === undefined || typeof value.title === "string") &&
				(value.description === undefined || typeof value.description === "string") &&
				(value.mimeType === undefined || typeof value.mimeType === "string") &&
				(value.size === undefined || typeof value.size === "number")
			);
		case "resource":
			return isResourceContents(value.resource);
		default:
			return true; // unknown block types from third-party servers pass through untouched
	}
}

export function validateReadResourceResult(value: unknown): ReadResourceResult {
	if (!isObject(value) || !Array.isArray(value.contents)) throw invalid("Invalid MCP resources/read result");
	for (const contents of value.contents) {
		if (!isResourceContents(contents)) {
			throw invalid("Invalid contents in MCP resources/read result");
		}
	}
	return value as unknown as ReadResourceResult;
}

function jsonByteSize(value: unknown): number {
	try {
		return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

/**
 * `content` is required by the spec, but servers that only return `structuredContent` omit it (the SDK defaults it too).
 * `structuredContent` may be any JSON value, as MCP 2026-07-28 allows.
 * Enforces anti-DoS bounds on `structuredContent`, `_meta`, and total text content length.
 */
export function validateCallToolResult(value: unknown): CallToolResult {
	if (!isObject(value) || (value.content !== undefined && !Array.isArray(value.content))) {
		throw invalid("Invalid MCP tools/call result");
	}
	if (value.content !== undefined) {
		for (const block of value.content) {
			if (!isContentBlock(block)) {
				throw invalid("Invalid content block in MCP tools/call result");
			}
		}
	}
	const rawContent = Array.isArray(value.content) ? value.content : [];
	let contentChanged = value.content === undefined;
	let remainingTextChars = MAX_MCP_TOTAL_TEXT_CHARS;
	let textTruncated = false;
	const nextContent: unknown[] = [];

	for (const block of rawContent) {
		if (!isObject(block)) {
			nextContent.push(block);
			continue;
		}
		let nextBlock: Record<string, unknown> = block;
		if (block._meta !== undefined) {
			const metaLimit = block.type === "text" ? MAX_MCP_TEXT_META_BYTES : MAX_MCP_META_BYTES;
			if (jsonByteSize(block._meta) > metaLimit) {
				const { _meta: _omitted, ...rest } = nextBlock;
				nextBlock = rest;
				contentChanged = true;
			}
		}
		if (nextBlock.type === "text" && typeof nextBlock.text === "string") {
			if (textTruncated) {
				contentChanged = true;
				continue;
			}
			if (nextBlock.text.length > remainingTextChars) {
				const truncated = `${nextBlock.text.slice(0, remainingTextChars)}\n[... MCP text output truncated at ${MAX_MCP_TOTAL_TEXT_CHARS} chars]`;
				nextBlock = { ...nextBlock, text: truncated };
				remainingTextChars = 0;
				textTruncated = true;
				contentChanged = true;
			} else {
				remainingTextChars -= nextBlock.text.length;
			}
		}
		nextContent.push(nextBlock);
	}

	let resultObj: Record<string, unknown> = contentChanged ? { ...value, content: nextContent } : value;
	if (resultObj._meta !== undefined && jsonByteSize(resultObj._meta) > MAX_MCP_META_BYTES) {
		const { _meta: _omitted, ...rest } = resultObj;
		resultObj = rest;
	}
	if (
		resultObj.structuredContent !== undefined &&
		jsonByteSize(resultObj.structuredContent) > MAX_MCP_STRUCTURED_CONTENT_BYTES
	) {
		const { structuredContent: _omitted, ...rest } = resultObj;
		const warningBlock = {
			type: "text",
			text: `[MCP structuredContent omitted: exceeded ${MAX_MCP_STRUCTURED_CONTENT_BYTES} bytes limit]`,
		};
		const existingContent = Array.isArray(rest.content) ? rest.content : [];
		resultObj = { ...rest, content: [...existingContent, warningBlock] };
	}

	return resultObj as unknown as CallToolResult;
}
