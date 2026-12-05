// Translation between Agent Client Protocol messages and nycode sessions (audit finding 21, phase 2).
// Protocol: https://agentclientprotocol.com (version 1, JSON-RPC 2.0, newline-delimited on stdio).

import { isAbsolute, resolve } from "node:path";
import type { AgentMessage } from "@nycode/agent-core";
import type { ImageContent } from "@nycode/ai";
import type { AgentSessionEvent } from "../../core/agent-session/agent-session-types.ts";
import type { McpServerConfig } from "../../core/mcp/mcp-servers.ts";

/** The ACP major version this agent speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** One ACP content block of a prompt as it arrives on the wire; fields are checked where read. */
export type AcpContentBlock = { type: string; [field: string]: unknown };

/** A prompt as Nycode takes it: the text and any images. Wire input: unknown block types and entries that are not objects are skipped. */
export function promptFromBlocks(blocks: readonly unknown[]): { text: string; images: ImageContent[] } {
	const parts: string[] = [];
	const images: ImageContent[] = [];
	const str = (value: unknown) => (typeof value === "string" ? value : undefined);
	for (const entry of blocks) {
		if (typeof entry !== "object" || entry === null) continue;
		const block = entry as AcpContentBlock;
		switch (block.type) {
			case "text":
				parts.push(str(block.text) ?? "");
				break;
			case "image": {
				const data = str(block.data);
				const mimeType = str(block.mimeType);
				if (data && mimeType) images.push({ type: "image", data, mimeType });
				break;
			}
			case "resource": {
				const resource = (block.resource ?? {}) as Record<string, unknown>;
				const uri = str(resource.uri) ?? "resource";
				const text = str(resource.text);
				parts.push(text === undefined ? `[${uri}]` : `<resource uri="${uri}">\n${text}\n</resource>`);
				break;
			}
			case "resource_link": {
				const uri = str(block.uri) ?? "";
				parts.push(`[${str(block.name) ?? uri}](${uri})`);
				break;
			}
		}
	}
	return { text: parts.join("\n\n"), images };
}

/**
 * The MCP servers of `session/new` as Nycode server configs: stdio (`command`, `args`, `env` as
 * name/value pairs) and HTTP (`type: "http"`, `url`, `headers`). SSE, deprecated by MCP, and
 * malformed entries are skipped. Wire input: every field is checked.
 */
export function mcpServersFromAcp(list: unknown): Array<{ name: string; config: McpServerConfig }> {
	if (!Array.isArray(list)) return [];
	const pairs = (value: unknown) =>
		Object.fromEntries(
			(Array.isArray(value) ? value : [])
				.filter(
					(pair): pair is { name: string; value: string } =>
						typeof pair?.name === "string" && typeof pair?.value === "string",
				)
				.map((pair) => [pair.name, pair.value]),
		);
	const servers: Array<{ name: string; config: McpServerConfig }> = [];
	for (const entry of list as Array<Record<string, unknown>>) {
		if (typeof entry?.name !== "string") continue;
		if (entry.type === "http" && typeof entry.url === "string") {
			servers.push({ name: entry.name, config: { url: entry.url, headers: pairs(entry.headers) } });
		} else if (entry.type === undefined && typeof entry.command === "string") {
			const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
			servers.push({ name: entry.name, config: { command: entry.command, args, env: pairs(entry.env) } });
		}
	}
	return servers;
}

/** ACP tool kinds: lets the client pick an icon and a layout for the call. */
export function toolKind(toolName: string): string {
	switch (toolName) {
		case "read":
		case "ls":
			return "read";
		case "edit":
		case "write":
		case "edit_lines":
			return "edit";
		case "grep":
		case "find":
			return "search";
		case "bash":
		case "powershell":
			return "execute";
		case "web_fetch":
		case "web_search":
			return "fetch";
		default:
			return "other";
	}
}

/** The `session/update` payload for a session event, or undefined for events ACP has no use for. `args` are the
 * arguments the call started with, for the diff an `edit` reports when it ends. */
export function updateForEvent(
	event: AgentSessionEvent,
	call?: { cwd: string; args: unknown },
): Record<string, unknown> | undefined {
	if (event.type === "message_update") {
		const update = event.assistantMessageEvent;
		if (update.type === "text_delta") return chunk("agent_message_chunk", update.delta);
		if (update.type === "thinking_delta") return chunk("agent_thought_chunk", update.delta);
		return undefined;
	}
	if (event.type === "tool_execution_start") {
		return {
			sessionUpdate: "tool_call",
			toolCallId: event.toolCallId,
			title: toolTitle(event.toolName, event.args),
			kind: toolKind(event.toolName),
			status: "in_progress",
			rawInput: event.args,
		};
	}
	if (event.type === "tool_execution_end") {
		const content = (event.result?.content ?? []) as Array<{ type: string; text?: string }>;
		const text = content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
		const diffs = !event.isError && call ? editDiffs(event.toolName, call.args, call.cwd) : [];
		return {
			sessionUpdate: "tool_call_update",
			toolCallId: event.toolCallId,
			status: event.isError ? "failed" : "completed",
			content: [...(text ? [{ type: "content", content: { type: "text", text } }] : []), ...diffs],
		};
	}
	return undefined;
}

/** ACP `diff` content for an edit call, one per replacement, taken from its arguments (no file read). */
export function editDiffs(toolName: string, args: unknown, cwd: string): Array<Record<string, unknown>> {
	if (toolName !== "edit") return [];
	const input = (args ?? {}) as { path?: unknown; edits?: unknown };
	if (typeof input.path !== "string" || !Array.isArray(input.edits)) return [];
	const path = isAbsolute(input.path) ? input.path : resolve(cwd, input.path);
	return (input.edits as Array<{ oldText?: unknown; newText?: unknown }>).flatMap((edit) =>
		typeof edit?.oldText === "string" && typeof edit.newText === "string"
			? [{ type: "diff", path, oldText: edit.oldText, newText: edit.newText }]
			: [],
	);
}

/** Whether a model error means the client must authenticate (ACP `auth_required`). */
export function isAuthError(message: string): boolean {
	return /api key|credential|not authenticated|authentication|unauthori[sz]ed|\b401\b|\blog ?in\b/i.test(message);
}

function chunk(kind: string, text: string): Record<string, unknown> {
	return { sessionUpdate: kind, content: { type: "text", text } };
}

function toolTitle(toolName: string, args: unknown): string {
	const input = (args ?? {}) as Record<string, unknown>;
	const subject = input.path ?? input.command ?? input.url ?? input.pattern ?? input.query;
	return typeof subject === "string" ? `${toolName} ${subject.slice(0, 120)}` : toolName;
}

/** The permission modes a client can pick (session/set_mode), named as Nycode's `NYCODE_PERMISSION_MODE` values. */
export const ACP_MODES: ReadonlyArray<{ id: string; name: string; description: string }> = [
	{ id: "default", name: "Ask", description: "Asks before risky actions" },
	{
		id: "acceptEdits",
		name: "Accept edits",
		description: "Edits files without asking; other risky actions still ask",
	},
	{ id: "plan", name: "Plan", description: "Read-only: no edits and no commands that change files" },
];

/** The `modes` of a session/new or session/load response. */
export interface AcpModeState {
	currentModeId: string;
	availableModes: ReadonlyArray<{ id: string; name: string; description: string }>;
}

/** The session/update notifications that replay a saved conversation (session/load): what was said and done, with
 * tool calls already finished. Live-only notices (custom messages) are not replayed. */
export function replayUpdates(messages: readonly AgentMessage[], cwd: string): Array<Record<string, unknown>> {
	const updates: Array<Record<string, unknown>> = [];
	const calls = new Map<string, { name: string; args: unknown }>();
	for (const message of messages) {
		if (message.role === "user") {
			const blocks: ReadonlyArray<{ type: "text"; text: string } | ImageContent> =
				typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
			for (const block of blocks)
				if (block.type === "text")
					updates.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: block.text } });
				else if (block.type === "image")
					updates.push({
						sessionUpdate: "user_message_chunk",
						content: { type: "image", data: block.data, mimeType: block.mimeType },
					});
		} else if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type === "text") updates.push(chunk("agent_message_chunk", block.text));
				else if (block.type === "thinking") updates.push(chunk("agent_thought_chunk", block.thinking));
				else if (block.type === "toolCall") {
					calls.set(block.id, { name: block.name, args: block.arguments });
					updates.push({
						sessionUpdate: "tool_call",
						toolCallId: block.id,
						title: toolTitle(block.name, block.arguments),
						kind: toolKind(block.name),
						status: "in_progress",
						rawInput: block.arguments,
					});
				}
			}
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId);
			const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
			updates.push({
				sessionUpdate: "tool_call_update",
				toolCallId: message.toolCallId,
				status: message.isError ? "failed" : "completed",
				content: [
					...(text ? [{ type: "content", content: { type: "text", text } }] : []),
					...(call && !message.isError ? editDiffs(call.name, call.args, cwd) : []),
				],
			});
		}
	}
	return updates;
}

/** ACP stop reason for a finished prompt turn. */
export function stopReasonFor(cancelled: boolean, lastStopReason: string | undefined): string {
	if (cancelled || lastStopReason === "aborted") return "cancelled";
	if (lastStopReason === "length") return "max_tokens";
	return "end_turn";
}
