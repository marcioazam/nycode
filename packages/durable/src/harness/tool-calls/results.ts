// What a tool call yields: harness errors and diagnostics, the result entry of a call, nested-call results, bounded content.

import type { ImageContent, TextContent, ToolCall, ToolResultMessage } from "@nycode/ai";
import { ownedSlice } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import { boundOutput, type OutputLimits } from "@nycode/chord/output";
import { ToolResultEntry } from "../../definitions/entries.ts";
import type { Tx } from "../../session-types.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "../../truncate.ts";
import type { ConversationId, TaskId, TaskOutcome, TypedEntry } from "../../types.ts";
import type { NestedToolSlot, NestedToolSummary, ToolSlot } from "../documents/live.ts";
import { recordUsage } from "../documents/usage.ts";
import type { NestedToolExecutionResult, ToolDiagnostic, ToolExecutionResult, ToolRegistration } from "../types.ts";
import type { ToolTaskResult } from "./task-types.ts";

export type Content = (TextContent | ImageContent)[];

/** The tool's output limits, the defaults filled in; all defaults when the tool did not resolve. */
export function outputLimits(tool: ToolRegistration | undefined): OutputLimits {
	return {
		maxBytes: tool?.outputLimits?.maxBytes ?? DEFAULT_MAX_BYTES,
		maxLines: tool?.outputLimits?.maxLines ?? DEFAULT_MAX_LINES,
		retain: tool?.outputLimits?.retain ?? "head",
	};
}

export function invalid(message: string): ToolExecutionResult {
	return harnessError("invalid_arguments", message);
}

/**
 * A nested call's result, as stored and returned: strict JSON, without `output`, which only the model reads, and
 * without `control`, which only model-issued calls apply.
 */
export function nestedResult(
	taskId: TaskId,
	result: ToolExecutionResult,
	durationMs: number | undefined,
): NestedToolExecutionResult {
	const nested = {
		taskId,
		structuredOutput: result.structuredOutput,
		isError: result.isError ?? false,
		details: result.details,
		diagnostics: result.diagnostics ?? [],
		usage: result.usage,
		durationMs,
	};
	return copyJson(nested as unknown as JsonValue, {
		omitUndefinedProperties: true,
	}) as unknown as NestedToolExecutionResult;
}

/**
 * What programs get of a tool's output when it declares no schema: one text item as its string, one image as itself,
 * nothing as `""`, and anything else as the content list.
 */
export function outputValue(output: Content): string | ImageContent | Content {
	if (output.length === 0) return "";
	if (output.length > 1) return output;
	const [only] = output;
	if (only === undefined) return "";
	return only.type === "text" ? only.text : only;
}

/** What the caller gets for a nested call without a stored result: one the scheduler faulted or orphaned. */
export function fallbackResult(
	taskId: TaskId,
	name: string,
	outcome: TaskOutcome<ToolTaskResult>,
): NestedToolExecutionResult {
	const message =
		outcome.status === "faulted"
			? `Tool ${name} failed: ${outcome.error.message}`
			: outcome.status === "orphaned"
				? `Tool ${name} could not resume: ${outcome.reason}`
				: `Tool ${name} ended without a result`;
	const error = harnessError(outcome.status, message);
	return { taskId, isError: true, diagnostics: error.diagnostics ?? [] };
}

/**
 * How a tool task ends; the result entry is appended either way. `failed` (execution threw or was interrupted)
 * records cancellation intent for the conversations the call owns; a result with `isError` still completes.
 */
export type Ending =
	| { readonly status: "completed" | "aborted" }
	| { readonly status: "failed"; readonly message: string; readonly reason?: string };

export const COMPLETED: Ending = { status: "completed" };

/**
 * An error result from the slot's durable partial output, details, and diagnostics, ending with `code`; and the
 * truncation diagnostic of that output, when its bounds dropped some, which the caller adds after `afterTool`.
 */
export function fromSlot(
	slot: Readonly<ToolSlot | NestedToolSlot> | undefined,
	code: string,
	message: string,
): { readonly result: ToolExecutionResult; readonly truncation?: ToolDiagnostic } {
	const droppedBytes = slot?.droppedBytes ?? 0;
	const result: ToolExecutionResult = {
		output: slot?.output === undefined || slot.output === "" ? [] : [{ type: "text", text: slot.output }],
		isError: true,
		...(slot?.details === undefined ? {} : { details: slot.details }),
		diagnostics: [...(slot?.diagnostics ?? []), toolDiagnostic(code, message)],
	};
	if (droppedBytes === 0) return { result };
	return { result, truncation: truncated({ droppedBytes, droppedLines: slot?.droppedLines ?? 0 }) };
}

/** An error result the Harness writes itself: no content and one `error` diagnostic with `code`. */
export function harnessError(code: string, message: string): ToolExecutionResult {
	return { output: [], isError: true, diagnostics: [toolDiagnostic(code, message)] };
}

export function toolDiagnostic(code: string, message: string): ToolDiagnostic {
	return { severity: "error", code, message };
}

/** The Harness's truncation diagnostic; `retain` is unknown when rebuilt from a slot after recovery. */
export function truncated(
	dropped: { readonly droppedLines: number; readonly droppedBytes: number },
	retain?: "head" | "tail",
): ToolDiagnostic {
	const kept = retain === undefined ? "" : ` to its ${retain === "head" ? "beginning" : "end"}`;
	return {
		severity: "warn",
		code: "truncated",
		message: `Output truncated${kept}: ${dropped.droppedLines} lines, ${dropped.droppedBytes} bytes dropped`,
	};
}

/** Error text a nested call's summary keeps. */
const MAX_SUMMARY_ERROR_CHARS = 500;

/**
 * How a nested call ended, for its slot: error text, from its diagnostics or else its `output`, bounded. The bound is a
 * copy, so the slot never keeps a large output alive through a slice of it.
 */
export function summaryOf(result: NestedToolExecutionResult, output: Content): NestedToolSummary {
	const error = result.isError ? ownedSlice(errorTextOf(result, output), 0, MAX_SUMMARY_ERROR_CHARS) : "";
	return {
		isError: result.isError,
		...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
		...(result.usage === undefined ? {} : { usage: result.usage }),
		...(error === "" ? {} : { error }),
	};
}

/** The error messages of a nested result, else the text items of its output, joined with newlines. */
function errorTextOf(result: NestedToolExecutionResult, output: Content): string {
	const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
	if (errors.length > 0) return errors.map((diagnostic) => diagnostic.message).join("\n");
	return output.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
}

/**
 * Append a `nycode.tool-result` entry. The content ends with the rendered diagnostics, so the stored message is exactly
 * what the model sees; `data` keeps the structured list. A result's usage is added to `nycode.usage` in the same commit.
 */
export async function appendToolResult(
	tx: Tx,
	conversationId: ConversationId,
	call: ToolCall,
	result: ToolExecutionResult,
	meta: { readonly timestamp: number; readonly durationMs?: number | undefined },
): Promise<TypedEntry<{ diagnostics: ToolDiagnostic[] }>> {
	const { timestamp, durationMs } = meta;
	const diagnostics = [...(result.diagnostics ?? [])];
	const content: Content = [...(result.output ?? [])];
	if (diagnostics.length > 0) content.push({ type: "text", text: renderDiagnostics(diagnostics) });
	const message = {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content,
		...(result.details === undefined ? {} : { details: result.details }),
		...(result.usage === undefined ? {} : { usage: result.usage }),
		isError: result.isError ?? false,
		...(durationMs === undefined ? {} : { durationMs }),
		timestamp,
	} as ToolResultMessage;
	if (result.usage !== undefined) await recordUsage(tx, conversationId, "tools", call.name, result.usage);
	return tx.appendEntry(ToolResultEntry, conversationId, { model: [message], data: { diagnostics } });
}

function renderDiagnostics(diagnostics: readonly ToolDiagnostic[]): string {
	return `<harness>\n${diagnostics.map((diagnostic) => `[${diagnostic.severity}] ${diagnostic.message}`).join("\n")}\n</harness>`;
}

/**
 * Bound the text of result content. When the joined text exceeds the limits, the text items are replaced by one bounded
 * item at the position of the first (head) or last (tail) text item; other content is kept.
 */
export function boundContent(
	content: Content,
	limits: OutputLimits,
): { content: Content; droppedBytes: number; droppedLines: number } {
	const texts = content.filter((item): item is TextContent => item.type === "text");
	const bounded = boundOutput(texts.map((item) => item.text).join(""), limits);
	if (bounded.droppedBytes === 0) return { content, droppedBytes: 0, droppedLines: 0 };
	const keep = limits.retain === "head" ? texts[0] : texts.at(-1);
	const result: Content = [];
	for (const item of content) {
		if (item.type !== "text") result.push(item);
		else if (item === keep) result.push({ ...item, text: bounded.text });
	}
	return { content: result, droppedBytes: bounded.droppedBytes, droppedLines: bounded.droppedLines };
}
