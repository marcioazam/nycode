import type { AgentMessage } from "@nycode/agent-core";
import type { ImageContent, TextContent, ThinkingContent, ToolCall } from "@nycode/ai";
import type { SessionTreeNode } from "../../../../../core/session/session-manager.ts";
import { formatReadLineRange } from "../../../../../core/tools/renderers/format.ts";
import { shortenHomePath } from "../../../../../fs/paths.ts";
import { sanitizeDisplayLine } from "../../../mode-ui/display-text/sanitize-display-text.ts";
import { theme } from "../../../theme/instance/theme-instance.ts";

/** Tool call info for lookup */
export interface ToolCallInfo {
	name: string;
	arguments: Record<string, unknown>;
}

type EntryContent = string | ReadonlyArray<TextContent | ImageContent | ThinkingContent | ToolCall>;

/**
 * Text of a session entry shown in the tree: messages, labels, model ids and tool arguments come from the session file
 * and the model, so escape sequences and control characters (newlines and tabs included) become spaces.
 */
const clean = (text: string): string => sanitizeDisplayLine(text).trim();

/** The content of a message, for the roles that carry one. */
function messageContent(message: AgentMessage): EntryContent | undefined {
	switch (message.role) {
		case "user":
		case "assistant":
		case "toolResult":
		case "custom":
			return message.content;
		default:
			return undefined;
	}
}

/** The text blocks of a content, joined. */
export function fullText(content: EntryContent | undefined): string {
	if (content === undefined) return "";
	if (typeof content === "string") return content;
	let result = "";
	for (const block of content) {
		if (block.type === "text") result += block.text;
	}
	return result;
}

/** Whether a content has a text block with something besides whitespace. */
export function hasTextContent(content: EntryContent): boolean {
	if (typeof content === "string") return content.trim().length > 0;
	return content.some((block) => block.type === "text" && block.text.trim().length > 0);
}

const previewText = (content: EntryContent | undefined): string => fullText(content).slice(0, 200);

/** The tool calls of the assistant messages in a tree, by call id, for the tool results that answer them. */
export function collectToolCall(node: SessionTreeNode, toolCalls: Map<string, ToolCallInfo>): void {
	const entry = node.entry;
	if (entry.type !== "message" || entry.message.role !== "assistant") return;
	for (const block of entry.message.content) {
		if (block.type === "toolCall") toolCalls.set(block.id, { name: block.name, arguments: block.arguments });
	}
}

/** Searchable text of a node: its label, its role or kind and its text. */
export function searchableText(node: SessionTreeNode): string {
	const entry = node.entry;
	const parts: string[] = [];

	if (node.label) {
		parts.push(node.label);
	}

	switch (entry.type) {
		case "message": {
			const msg = entry.message;
			parts.push(msg.role);
			const content = messageContent(msg);
			if (content) parts.push(previewText(content));
			if (msg.role === "bashExecution") parts.push(msg.command);
			break;
		}
		case "custom_message":
			// A plain-text custom message is searched whole; block content by its preview, as messages are.
			parts.push(entry.customType, typeof entry.content === "string" ? entry.content : previewText(entry.content));
			break;
		case "compaction":
			parts.push("compaction");
			break;
		case "branch_summary":
			parts.push("branch summary", entry.summary);
			break;
		case "session_info":
			parts.push("title");
			if (entry.name) parts.push(entry.name);
			break;
		case "model_change":
			parts.push("model", entry.modelId);
			break;
		case "thinking_level_change":
			parts.push("thinking", entry.thinkingLevel);
			break;
		case "custom":
			parts.push("custom", entry.customType);
			break;
		case "context_edit":
			parts.push("context edit", entry.replacement === null ? "omit" : "replace", entry.targetId);
			break;
		case "label":
			parts.push("label", entry.label ?? "");
			break;
	}

	return parts.join(" ");
}

/** The text a node's row shows, styled; bold when selected. */
export function entryDisplayText(
	node: SessionTreeNode,
	isSelected: boolean,
	toolCalls: ReadonlyMap<string, ToolCallInfo>,
): string {
	const entry = node.entry;
	let result: string;

	switch (entry.type) {
		case "message": {
			const msg = entry.message;
			if (msg.role === "user") {
				result = theme.fg("accent", "user: ") + clean(previewText(msg.content));
			} else if (msg.role === "assistant") {
				const textContent = clean(previewText(msg.content));
				if (textContent) {
					result = theme.fg("success", "assistant: ") + textContent;
				} else if (msg.stopReason === "aborted") {
					result = theme.fg("success", "assistant: ") + theme.fg("muted", "(aborted)");
				} else if (msg.errorMessage) {
					result = theme.fg("success", "assistant: ") + theme.fg("error", clean(msg.errorMessage).slice(0, 80));
				} else {
					result = theme.fg("success", "assistant: ") + theme.fg("muted", "(no content)");
				}
			} else if (msg.role === "toolResult") {
				const toolCall = toolCalls.get(msg.toolCallId);
				result = toolCall
					? theme.fg("muted", clean(formatToolCall(toolCall.name, toolCall.arguments)))
					: theme.fg("muted", `[${clean(msg.toolName)}]`);
			} else if (msg.role === "bashExecution") {
				result = theme.fg("dim", `[bash]: ${clean(msg.command)}`);
			} else {
				result = theme.fg("dim", `[${msg.role}]`);
			}
			break;
		}
		case "custom_message":
			result = theme.fg("customMessageLabel", `[${clean(entry.customType)}]: `) + clean(fullText(entry.content));
			break;
		case "compaction": {
			const tokens = Math.round(entry.tokensBefore / 1000);
			result = theme.fg("borderAccent", `[compaction: ${tokens}k tokens]`);
			break;
		}
		case "branch_summary":
			result = theme.fg("warning", `[branch summary]: `) + clean(entry.summary);
			break;
		case "model_change":
			result = theme.fg("dim", `[model: ${clean(entry.modelId)}]`);
			break;
		case "thinking_level_change":
			result = theme.fg("dim", `[thinking: ${entry.thinkingLevel}]`);
			break;
		case "custom":
			result = theme.fg("dim", `[custom: ${clean(entry.customType)}]`);
			break;
		case "context_edit":
			result = theme.fg(
				"dim",
				`[context ${entry.replacement === null ? "omit" : "replace"}: ${clean(entry.targetId)}]`,
			);
			break;
		case "label":
			result = theme.fg("dim", `[label: ${entry.label === undefined ? "(cleared)" : clean(entry.label)}]`);
			break;
		case "session_info":
			result = entry.name
				? [theme.fg("dim", "[title: "), theme.fg("dim", clean(entry.name)), theme.fg("dim", "]")].join("")
				: [theme.fg("dim", "[title: "), theme.italic(theme.fg("dim", "empty")), theme.fg("dim", "]")].join("");
			break;
		default:
			result = "";
	}

	return isSelected ? theme.bold(result) : result;
}

/** A node's label for its row, without terminal sequences. */
export const labelText = (label: string): string => clean(label);

/** The text Ctrl+X copies for a node, or undefined when it has none. */
export function entryCopyText(node: SessionTreeNode): string | undefined {
	const entry = node.entry;
	let text: string | undefined;

	switch (entry.type) {
		case "message":
			if (entry.message.role === "bashExecution") {
				text = entry.message.command;
			} else {
				text = fullText(messageContent(entry.message));
				if (!text && entry.message.role === "assistant") {
					text = entry.message.errorMessage;
				}
			}
			break;
		case "custom_message":
			text = fullText(entry.content);
			break;
		case "compaction":
			text = entry.summary;
			break;
		case "branch_summary":
			text = entry.summary;
			break;
	}

	return text?.trim() ? text : undefined;
}

/** A label timestamp: the time today, the day and time this year, else the short date. */
export function formatLabelTimestamp(timestamp: string): string {
	const date = new Date(timestamp);
	const now = new Date();
	const hours = date.getHours().toString().padStart(2, "0");
	const minutes = date.getMinutes().toString().padStart(2, "0");
	const time = `${hours}:${minutes}`;

	if (
		date.getFullYear() === now.getFullYear() &&
		date.getMonth() === now.getMonth() &&
		date.getDate() === now.getDate()
	) {
		return time;
	}

	const month = date.getMonth() + 1;
	const day = date.getDate();
	if (date.getFullYear() === now.getFullYear()) {
		return `${month}/${day} ${time}`;
	}

	const year = date.getFullYear().toString().slice(-2);
	return `${year}/${month}/${day} ${time}`;
}

function formatToolCall(name: string, args: Record<string, unknown>): string {
	const shortenPath = (p: string): string => shortenHomePath(p, process.env.HOME || process.env.USERPROFILE || "");

	switch (name) {
		case "read": {
			const path = shortenPath(String(args.path || args.file_path || ""));
			return `[read: ${path}${formatReadLineRange(args.offset, args.limit)}]`;
		}
		case "write": {
			const path = shortenPath(String(args.path || args.file_path || ""));
			return `[write: ${path}]`;
		}
		case "edit": {
			const path = shortenPath(String(args.path || args.file_path || ""));
			return `[edit: ${path}]`;
		}
		case "bash": {
			const rawCmd = String(args.command || "");
			const cmd = rawCmd
				.replace(/[\n\t]/g, " ")
				.trim()
				.slice(0, 50);
			return `[bash: ${cmd}${rawCmd.length > 50 ? "..." : ""}]`;
		}
		case "grep": {
			const pattern = String(args.pattern || "");
			const path = shortenPath(String(args.path || "."));
			return `[grep: /${pattern}/ in ${path}]`;
		}
		case "find": {
			const pattern = String(args.pattern || "");
			const path = shortenPath(String(args.path || "."));
			return `[find: ${pattern} in ${path}]`;
		}
		case "ls": {
			const path = shortenPath(String(args.path || "."));
			return `[ls: ${path}]`;
		}
		default: {
			// Custom tool - show name and truncated JSON args
			const argsStr = JSON.stringify(args).slice(0, 40);
			return `[${name}: ${argsStr}${JSON.stringify(args).length > 40 ? "..." : ""}]`;
		}
	}
}
