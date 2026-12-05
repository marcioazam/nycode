/**
 * Shared utilities for compaction and branch summarization.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { contentText, type Message } from "@nycode/ai";
import { sliceHead } from "../../tools/truncate.ts";

// ============================================================================
// File Operation Tracking
// ============================================================================

export interface FileOperations {
	read: Set<string>;
	written: Set<string>;
	edited: Set<string>;
}

export function createFileOps(): FileOperations {
	return {
		read: new Set(),
		written: new Set(),
		edited: new Set(),
	};
}

/**
 * Extract file operations from tool calls in an assistant message, or from the nested calls
 * recorded on a tool result.
 */
export function extractFileOpsFromMessage(message: AgentMessage, fileOps: FileOperations): void {
	if (message.role === "toolResult") {
		// Calls made from codemode scripts are recorded on the script's result.
		for (const call of message.nestedCalls?.calls ?? []) addFileOp(call.name, call.arguments, fileOps);
		return;
	}
	if (message.role !== "assistant") return;

	for (const block of message.content) {
		if (block.type !== "toolCall") continue;
		addFileOp(block.name, block.arguments, fileOps);
	}
}

function addFileOp(toolName: string, args: Record<string, unknown> | undefined, fileOps: FileOperations): void {
	const path = typeof args?.path === "string" ? args.path : undefined;
	if (!path) return;
	switch (toolName) {
		case "read":
			fileOps.read.add(path);
			break;
		case "write":
			fileOps.written.add(path);
			break;
		case "edit":
			fileOps.edited.add(path);
			break;
	}
}

/**
 * Compute final file lists from file operations.
 * Returns readFiles (files only read, not modified) and modifiedFiles.
 */
export function computeFileLists(fileOps: FileOperations): { readFiles: string[]; modifiedFiles: string[] } {
	const modified = new Set([...fileOps.edited, ...fileOps.written]);
	const readOnly = [...fileOps.read].filter((f) => !modified.has(f)).sort();
	const modifiedFiles = [...modified].sort();
	return { readFiles: readOnly, modifiedFiles };
}

/**
 * Format file operations as XML tags for summary.
 */
export function formatFileOperations(readFiles: string[], modifiedFiles: string[]): string {
	const sections: string[] = [];
	if (readFiles.length > 0) {
		sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
	}
	if (modifiedFiles.length > 0) {
		sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
	}
	if (sections.length === 0) return "";
	return `\n\n${sections.join("\n\n")}`;
}

// ============================================================================
// Message Serialization
// ============================================================================

/** Maximum characters for a tool result in serialized summaries. */
const TOOL_RESULT_MAX_CHARS = 2000;

/** High-confidence secret patterns redacted before conversation serialization and summary persistence. */
const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
	{ pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED]" },
	{ pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, replacement: "[REDACTED]" },
	{ pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED]" },
	{ pattern: /(\bAuthorization\s*:\s*Bearer\s+)[^\s"'`<>]+/gi, replacement: "$1[REDACTED]" },
	{
		pattern: /(\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*["']?)([^\s"'`;,]{12,})(["']?)/g,
		replacement: "$1[REDACTED]$3",
	},
];

const PEM_BEGIN_PREFIX = "-----BEGIN ";
const PEM_END_PREFIX = "-----END ";
const PEM_KEY_SUFFIX = "PRIVATE KEY-----";
const PEM_LABEL_CHARS = /^[A-Z0-9 ]*$/;

/** Linear O(n) PEM private-key redactor without regex backtracking on unclosed headers. */
function redactPemPrivateKeys(text: string): string {
	if (!text.includes(PEM_BEGIN_PREFIX)) return text;
	let out = "";
	let cursor = 0;
	while (cursor < text.length) {
		const start = text.indexOf(PEM_BEGIN_PREFIX, cursor);
		if (start === -1) {
			out += text.slice(cursor);
			break;
		}
		const beginSuffix = text.indexOf(PEM_KEY_SUFFIX, start + PEM_BEGIN_PREFIX.length);
		if (beginSuffix === -1) {
			out += text.slice(cursor);
			break;
		}
		const beginLabel = text.slice(start + PEM_BEGIN_PREFIX.length, beginSuffix);
		if (!PEM_LABEL_CHARS.test(beginLabel)) {
			out += text.slice(cursor, start + PEM_BEGIN_PREFIX.length);
			cursor = start + PEM_BEGIN_PREFIX.length;
			continue;
		}
		const bodyStart = beginSuffix + PEM_KEY_SUFFIX.length;
		const endStart = text.indexOf(PEM_END_PREFIX, bodyStart);
		if (endStart === -1) {
			out += text.slice(cursor);
			break;
		}
		const endSuffix = text.indexOf(PEM_KEY_SUFFIX, endStart + PEM_END_PREFIX.length);
		if (endSuffix === -1) {
			out += text.slice(cursor);
			break;
		}
		const endLabel = text.slice(endStart + PEM_END_PREFIX.length, endSuffix);
		if (!PEM_LABEL_CHARS.test(endLabel)) {
			out += text.slice(cursor, bodyStart);
			cursor = bodyStart;
			continue;
		}
		out += `${text.slice(cursor, start)}[REDACTED_PRIVATE_KEY]`;
		cursor = endSuffix + PEM_KEY_SUFFIX.length;
	}
	return out;
}

/** Redact high-confidence secrets (private keys, cloud/API tokens, bearer headers) from compaction text. */
export function redactSecrets(text: string): string {
	let out = redactPemPrivateKeys(text);
	for (const { pattern, replacement } of SECRET_PATTERNS) {
		out = out.replace(pattern, replacement);
	}
	return out;
}

/** Max combined length of `## Compact Instructions` sections extracted from project context files. */
const MAX_COMPACT_INSTRUCTIONS_CHARS = 4000;

/** Extract `## Compact Instructions` sections from loaded context files (AGENTS.md / CLAUDE.md). */
export function extractCompactInstructions(
	contextFiles: ReadonlyArray<{ path: string; content: string }>,
): string | undefined {
	const sections: string[] = [];
	for (const file of contextFiles) {
		const lines = file.content.replace(/\r\n/g, "\n").split("\n");
		let capturing = false;
		let fence: { char: string; len: number } | undefined;
		const captured: string[] = [];
		for (const line of lines) {
			const trimmedStart = line.trimStart();
			if (fence) {
				if (
					trimmedStart.startsWith(fence.char.repeat(fence.len)) &&
					trimmedStart.replaceAll(fence.char, "").trim() === ""
				) {
					fence = undefined;
				}
				if (capturing) captured.push(line);
				continue;
			}
			const fenceMarker = /^(`{3,}|~{3,})/.exec(trimmedStart)?.[1];
			const fenceChar = fenceMarker?.[0];
			if (fenceMarker && fenceChar) {
				fence = { char: fenceChar, len: fenceMarker.length };
				if (capturing) captured.push(line);
				continue;
			}
			const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
			if (heading) {
				const [, hashes, rawTitle] = heading;
				if (hashes && rawTitle) {
					const level = hashes.length;
					const title = rawTitle.trim().toLowerCase();
					if (level === 2 && title === "compact instructions") {
						capturing = true;
						continue;
					}
					if (capturing && level <= 2) {
						capturing = false;
					}
				}
			}
			if (capturing) captured.push(line);
		}
		const trimmed = captured.join("\n").trim();
		if (trimmed) sections.push(trimmed);
	}
	if (sections.length === 0) return undefined;
	const combined = sections.join("\n\n");
	return combined.length > MAX_COMPACT_INSTRUCTIONS_CHARS
		? sliceHead(combined, MAX_COMPACT_INSTRUCTIONS_CHARS)
		: combined;
}

/**
 * Truncate text to a maximum character length for summarization.
 * Keeps the beginning and appends a truncation marker.
 */
function truncateForSummary(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const head = sliceHead(text, maxChars);
	const truncatedChars = text.length - head.length;
	return `${head}\n\n[... ${truncatedChars} more characters truncated]`;
}

/**
 * Serialize LLM messages to text for summarization.
 * This prevents the model from treating it as a conversation to continue.
 * Call convertToLlm() first to handle custom message types.
 *
 * Tool results are truncated to keep the summarization request within
 * reasonable token budgets. Full content is not needed for summarization.
 *
 * Thinking is omitted. Providers return summaries of the real reasoning, and
 * replayed thinking is often not part of the model's live context: for example,
 * a block that does not match its request is dropped. Including it can make the
 * summarization request larger than the context it summarizes. Visible text,
 * tool calls, and tool results record what happened.
 */
export function serializeConversation(messages: Message[]): string {
	const parts: string[] = [];

	for (const msg of messages) {
		if (msg.role === "user") {
			const content = redactSecrets(contentText(msg.content, ""));
			if (content) parts.push(`[User]: ${content}`);
		} else if (msg.role === "assistant") {
			const toolCalls: string[] = [];

			for (const block of msg.content) {
				if (block.type === "toolCall") {
					const argsStr = Object.entries(block.arguments)
						.map(([k, v]) => `${k}=${redactSecrets(JSON.stringify(v) ?? "undefined")}`)
						.join(", ");
					toolCalls.push(`${block.name}(${argsStr})`);
				}
			}

			if (msg.content.some((block) => block.type === "text")) {
				parts.push(`[Assistant]: ${redactSecrets(contentText(msg.content))}`);
			}
			if (toolCalls.length > 0) {
				parts.push(`[Assistant tool calls]: ${toolCalls.join("; ")}`);
			}
		} else if (msg.role === "toolResult") {
			const content = redactSecrets(contentText(msg.content, ""));
			if (content) {
				parts.push(`[Tool result]: ${truncateForSummary(content, TOOL_RESULT_MAX_CHARS)}`);
			}
		}
	}

	return parts.join("\n\n");
}

// ============================================================================
// Summarization System Prompt
// ============================================================================

export const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;
