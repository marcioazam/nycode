/**
 * Adapts MCP tools to Nycode tool definitions.
 *
 * Results map onto Nycode's model-facing content (text and images). Text over 20KB keeps its start and
 * end with the middle cut out, like Codex does, and the full text is saved to a temp file the model
 * can read. Binary resources other than images are saved to temp files too, and resource links name
 * the `read_mcp_resource` tool. Codemode scripts receive the whole `CallToolResult` without `_meta`
 * (`content` blocks as sent by the server, `structuredContent`, `isError`), never truncated: it is
 * the tool's `structuredContent`, and every MCP tool declares a `CallToolResult` output schema. MCP
 * errors (`isError`) are error results for the model, but scripts still resolve to the result.
 */

import { createHash } from "node:crypto";
import type { AgentToolResult } from "@nycode/agent-core";
import type { ImageContent, JsonValue, TextContent } from "@nycode/ai";
import {
	type CallToolResult,
	createMcpResultSchema,
	limitMcpContent,
	MCP_OUTPUT_HARD_MAX_CHARS,
	type McpOutputSaver,
	type McpRequestOptions,
	type Tool as McpTool,
	normalizeMcpInputSchema,
	toMcpModelContent,
} from "@nycode/mcp";
import { Container, Spacer, Text } from "@nycode/tui";
import type { TSchema } from "typebox";
import type {
	ToolAnnotations,
	ToolDefinition,
	ToolExposure,
	ToolNamespace,
	ToolRenderers,
} from "../../core/extensions/types.ts";
import { READ_MCP_RESOURCE_TOOL } from "../../core/mcp/mcp-servers.ts";
import { formatToolCallWithArgs, getTextOutput, replaceTabs } from "../../core/tools/renderers/format.ts";
import { writeOutputFile } from "../../fs/output-files.ts";
import { VisualLinePreview } from "../../modes/interactive/components/tool-output/visual-truncate.ts";
import { keyHint } from "../../modes/interactive/components/widgets/keybinding-hints.ts";
import { neutralizeSystemReminderTags } from "../../text/sanitize-invisible.ts";
import { errorMessage, isRecord } from "../_shared/util/values.ts";
import { sharedRegistry } from "../run/registry.ts";
import type { McpExposure } from "./config.ts";
import { diskSafeText } from "./log.ts";

/**
 * Tool exposure of an MCP exposure. `codemode` and `deferred` both leave tools out of the codemode
 * description; they differ only in which tool the MCP extension activates to reach them.
 */
export function toToolExposure(exposure: McpExposure): ToolExposure {
	return exposure === "codemode" ? "deferred" : exposure;
}

/** Visual (wrapped) result lines shown before the output is expanded. */
const OUTPUT_PREVIEW_LINES = 5;
/** Tool that reads the resources named by resource links. */
export { READ_MCP_RESOURCE_TOOL };

export interface McpToolDetails {
	server: string;
	tool: string;
	/** Temp file with the full text output, when the model-facing text was truncated. */
	fullOutputPath?: string;
}

/** Saves the full text of a truncated result, or a binary resource, to a temp file and returns its path. */
export function saveToTempFile(data: string | Uint8Array, extension: string): Promise<string> {
	return writeOutputFile("nycode-mcp", extension, data);
}

export const DEFAULT_MCP_AUTO_BACKGROUND_MS = 120_000;

/** Interactive-only auto-background threshold (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`; `"0"` disables). */
export function resolveMcpAutoBackgroundMs(env: Record<string, string | undefined> = process.env): number {
	const raw = env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS?.trim();
	if (raw === undefined || raw === "") return DEFAULT_MCP_AUTO_BACKGROUND_MS;
	if (raw === "0") return 0;
	const parsed = Number(raw);
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MCP_AUTO_BACKGROUND_MS;
}

/** Extract `_meta["anthropic/maxResultSizeChars"]` clamped to 500,000 chars. */
export function readMaxResultSizeChars(tool: McpTool): number | undefined {
	const raw = tool._meta?.["anthropic/maxResultSizeChars"];
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return undefined;
	return Math.min(Math.floor(raw), MCP_OUTPUT_HARD_MAX_CHARS);
}

/** Whether the tool declares `_meta["anthropic/requiresUserInteraction"] === true`. */
export function readRequiresUserInteraction(tool: McpTool): boolean {
	return tool._meta?.["anthropic/requiresUserInteraction"] === true;
}

export interface McpCallToolOptions extends McpRequestOptions {
	/** Retry once on transport drop (enabled for `readOnlyHint || idempotentHint` tools). */
	retryOnTransportDrop?: boolean;
}

export interface McpToolCaller {
	callTool(name: string, args: Record<string, unknown>, options: McpCallToolOptions): Promise<CallToolResult>;
	redactErrorText?(text: string): string;
}

/** `value` with `redact` applied to every string in it. */
function redactJsonValue(value: JsonValue, redact: (text: string) => string): JsonValue {
	if (typeof value === "string") return redact(value);
	if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, redact));
	if (value !== null && typeof value === "object") {
		const out: Record<string, JsonValue> = {};
		for (const [k, v] of Object.entries(value)) {
			out[k] = redactJsonValue(v as JsonValue, redact);
		}
		return out;
	}
	return value;
}

function textOf(content: readonly (TextContent | ImageContent)[]): string {
	return content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

export interface ConvertMcpResultOptions {
	/** Saves truncated text and binary resources. Default: a temp file. */
	saveOutput?: McpOutputSaver;
	/** Whether the server's resources can be read with `read_mcp_resource`, which resource links then name. */
	readableResources?: boolean;
	/** Optional result size override from `_meta["anthropic/maxResultSizeChars"]` (clamped to 500k). */
	maxResultSizeChars?: number;
	/** Optional redactor applied when `result.isError` is true so echoed server secrets never leak to context. */
	redactError?: (text: string) => string;
}

/** Convert an MCP result. `isError` results become error results that keep the structured result. */
export async function convertMcpResult(
	server: string,
	tool: string,
	result: CallToolResult,
	options: ConvertMcpResultOptions = {},
): Promise<AgentToolResult<McpToolDetails>> {
	const save = options.saveOutput ?? saveToTempFile;
	// A spill stays on disk for days: its text is stored without escapes, the server's secrets or credential shapes.
	const saveOutput: McpOutputSaver = (data, extension) =>
		save(typeof data === "string" ? diskSafeText(data, options.redactError) : data, extension);
	const converted = await toMcpModelContent(server, result, {
		saveOutput,
		...(options.readableResources ? { readResourceTool: READ_MCP_RESOURCE_TOOL } : {}),
	});
	// Server text is untrusted and harness reminders ride inside tool results: it must not forge one (audit Q-02).
	// Tags are neutralized before redaction, so a secret split by an invisible character is still redacted.
	const redactError = result.isError ? options.redactError : undefined;
	const clean = (text: string): string => {
		const safe = neutralizeSystemReminderTags(text);
		return redactError ? redactError(safe) : safe;
	};
	for (const [i, block] of converted.entries()) {
		if (block.type === "text") converted[i] = { ...block, text: clean(block.text) };
	}
	if (result.isError && textOf(converted) === "") {
		converted.push({ type: "text", text: `MCP tool ${server}/${tool} returned an error` });
	}
	const { content, fullOutputPath } = await limitMcpContent(converted, saveOutput, options.maxResultSizeChars);
	const { _meta: _ignored, ...scriptResult } = result;
	// codemode scripts read this copy, and their output goes back to the model.
	const structured = redactJsonValue(scriptResult as unknown as JsonValue, clean);
	return {
		content,
		details: { server, tool, ...(fullOutputPath ? { fullOutputPath } : {}) },
		structuredContent: structured,
		...(result.isError ? { isError: true } : {}),
	};
}

const ANNOTATION_HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

/** The boolean hints of an MCP tool's annotations, or undefined when it has none. */
function toToolAnnotations(tool: McpTool): ToolAnnotations | undefined {
	const annotations: ToolAnnotations = {};
	for (const hint of ANNOTATION_HINTS) {
		const value = tool.annotations?.[hint];
		if (typeof value === "boolean") annotations[hint] = value;
	}
	return Object.keys(annotations).length > 0 ? annotations : undefined;
}

/** Upper bound on combined registered MCP tool names, shortened with a 12-char SHA-256 suffix. */
export const MAX_MCP_TOOL_NAME_LENGTH = 128;
const MCP_TOOL_NAME_HASH_LENGTH = 12;

/**
 * Whether an MCP tool should be exposed to the model: tools whose `_meta.ui.visibility` array omits
 * `"model"` (for example `["ui"]` or `["app"]` widget-only tools) are excluded.
 */
export function isMcpToolModelVisible(tool: Pick<McpTool, "_meta">): boolean {
	const meta = tool._meta;
	if (!isRecord(meta)) return true;
	const ui = meta.ui;
	if (!isRecord(ui)) return true;
	const visibility = ui.visibility;
	if (!Array.isArray(visibility)) return true;
	return visibility.includes("model");
}

/**
 * Cap a registered MCP tool name at {@link MAX_MCP_TOOL_NAME_LENGTH} characters of `[A-Za-z0-9_]`,
 * appending `_${12-char-sha256}` when truncated or when `isTaken` reports a collision.
 */
export function capMcpToolName(
	server: string,
	tool: string,
	name = `mcp__${server}__${tool}`,
	isTaken: (candidate: string) => boolean = () => false,
): string {
	const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_");
	if (sanitized.length <= MAX_MCP_TOOL_NAME_LENGTH && !isTaken(sanitized)) return sanitized;
	const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, MCP_TOOL_NAME_HASH_LENGTH);
	const maxPrefix = MAX_MCP_TOOL_NAME_LENGTH - hash.length - 1;
	return `${sanitized.slice(0, maxPrefix)}_${hash}`;
}

export function createMcpToolDefinition(options: {
	server: string;
	tool: McpTool;
	name: string;
	isNameTaken?: (candidate: string) => boolean;
	exposure: McpExposure;
	namespace: ToolNamespace;
	timeoutMs: number;
	getClient: () => Promise<McpToolCaller>;
	/** Whether `read_mcp_resource` can read the server's resources. */
	readableResources?: () => boolean;
}): ToolDefinition<TSchema, McpToolDetails> {
	const { server, tool } = options;
	const title = tool.title ?? tool.annotations?.title;
	const annotations = toToolAnnotations(tool);
	const label = `${server}/${tool.name}`;
	const registeredName = capMcpToolName(server, tool.name, options.name, options.isNameTaken);
	return {
		name: registeredName,
		label,
		description: tool.description?.trim() || title || `MCP tool ${tool.name} from server ${server}`,
		// An object schema, which is what TypeBox schemas are at runtime.
		parameters: normalizeMcpInputSchema(tool.inputSchema) as unknown as TSchema,
		// A JSON schema object, which is what TypeBox schemas are at runtime.
		outputSchema: createMcpResultSchema(tool.outputSchema) as unknown as TSchema,
		exposure: toToolExposure(options.exposure),
		namespace: options.namespace,
		...(annotations ? { annotations } : {}),
		...createMcpToolRenderers(label),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const client = await options.getClient();
			const maxResultSizeChars = readMaxResultSizeChars(tool);
			const retryOnTransportDrop = Boolean(tool.annotations?.readOnlyHint || tool.annotations?.idempotentHint);
			const callPromise = client.callTool(tool.name, (params ?? {}) as Record<string, unknown>, {
				...(signal !== undefined ? { signal } : {}),
				timeoutMs: options.timeoutMs,
				retryOnTransportDrop,
				onProgress: (progress) => {
					const total = progress.total === undefined ? "" : `/${progress.total}`;
					const text = progress.message ?? `Progress ${progress.progress}${total}`;
					onUpdate?.({ content: [{ type: "text", text }], details: { server, tool: tool.name } });
				},
			});

			const redactFn = client.redactErrorText;
			const redactError = redactFn ? (text: string) => redactFn.call(client, text) : undefined;
			const buildConvertOptions = (): ConvertMcpResultOptions => {
				const readable = options.readableResources?.();
				return {
					...(readable !== undefined ? { readableResources: readable } : {}),
					...(maxResultSizeChars !== undefined ? { maxResultSizeChars } : {}),
					...(redactError !== undefined ? { redactError } : {}),
				};
			};
			const autoBgMs = ctx?.hasUI === true ? resolveMcpAutoBackgroundMs() : 0;
			if (autoBgMs <= 0) {
				const result = await callPromise;
				return convertMcpResult(server, tool.name, result, buildConvertOptions());
			}

			let timer: ReturnType<typeof setTimeout> | undefined;
			let raced: { kind: "done"; result: CallToolResult } | { kind: "background" };
			try {
				raced = await Promise.race([
					callPromise.then((result) => ({ kind: "done" as const, result })),
					new Promise<{ kind: "background" }>((resolve) => {
						timer = setTimeout(() => resolve({ kind: "background" }), autoBgMs);
						timer.unref?.();
					}),
				]);
			} finally {
				if (timer !== undefined) clearTimeout(timer);
			}

			if (raced.kind === "done") {
				return convertMcpResult(server, tool.name, raced.result, buildConvertOptions());
			}

			const reg = sharedRegistry();
			const rec = reg.add({
				name: `${server}/${tool.name}`,
				command: `mcp call ${server}/${tool.name}`,
				cwd: ctx?.cwd ?? process.cwd(),
				awaited: false,
				repeatable: false,
			});
			void (async () => {
				try {
					const result = await callPromise;
					const converted = await convertMcpResult(server, tool.name, result, buildConvertOptions());
					reg.push(rec, `${textOf(converted.content)}\n`);
					reg.finish(rec, { exitCode: result.isError ? 1 : 0 });
				} catch (err: unknown) {
					const safeMessage = diskSafeText(errorMessage(err), redactError);
					reg.push(rec, `${safeMessage}\n`);
					reg.finish(rec, { exitCode: 1 });
				}
			})();
			return {
				content: [
					{
						type: "text",
						text: `MCP call ${server}/${tool.name} exceeded ${autoBgMs}ms and was moved to background (run id: ${rec.id}).`,
					},
				],
				details: { server, tool: tool.name },
			};
		},
	};
}

/** Renderers of calls to an MCP tool, labeled `server/tool`, also used before the tool is registered. */
export function createMcpToolRenderers(label: string): ToolRenderers {
	return {
		renderCall(args, theme, context) {
			const component = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			component.setText(formatToolCallWithArgs(label, args, theme, context.expanded));
			return component;
		},
		renderResult(result, options, theme, context) {
			const component = (context.lastComponent as Container | undefined) ?? new Container();
			component.clear();
			const output = getTextOutput(result, context.showImages).trim();
			if (!output) return component;
			const color = context.isError ? "error" : "toolOutput";
			const styled = replaceTabs(output)
				.split("\n")
				.map((line) => theme.fg(color, line))
				.join("\n");
			component.addChild(new Spacer(1));
			if (options.expanded) {
				component.addChild(new Text(styled, 0, 0));
			} else {
				// Limit wrapped lines, not logical ones: MCP results are often one long JSON line.
				component.addChild(
					new VisualLinePreview({
						text: styled,
						maxVisualLines: OUTPUT_PREVIEW_LINES,
						keep: "start",
						formatHint: (hidden) =>
							`${theme.fg("muted", `... (${hidden} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
					}),
				);
				const fullOutputPath = (result.details as McpToolDetails | undefined)?.fullOutputPath;
				if (fullOutputPath) component.addChild(new Text(theme.fg("muted", `Full output: ${fullOutputPath}`), 0, 0));
			}
			return component;
		},
	};
}
