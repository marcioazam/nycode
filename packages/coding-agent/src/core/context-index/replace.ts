// Large tool output kept out of the conversation (experimental.contextIndex): above 8 KiB, the output is indexed and
// the model gets its head, the chunks that best match what the user last asked, its tail, and a handle to search the
// rest with context_search. Short output, a short error, images, a paged read (offset/limit) and the tools listed
// here stay as they are.
import type { ContextIndex } from "./store.ts";

export const REPLACE_TRIGGER_BYTES = 8192;
const SHORT_ERROR_BYTES = 4096;
const HEAD_BYTES = 1500;
const TAIL_BYTES = 1500;
const EXCERPT_BYTES = 4096;
const EXCLUDED = new Set(["context_search", "question", "todo", "memory"]);

export type ReplaceDecision =
	| { kind: "passthrough"; reason: string }
	| { kind: "replaced"; handle: string; text: string };

/** A tool result as the hook sees it. */
export interface ToolOutput {
	readonly toolName: string;
	readonly input: Record<string, unknown>;
	readonly content: ReadonlyArray<{ type: string; text?: string }>;
	readonly isError: boolean;
	/** Set when another tool (e.g. a codemode script) made the call: its intermediate results stay intact. */
	readonly parentToolCallId?: string;
}

/** The receipt line `postReplace` appends; a result that already ends with one must not be indexed again. */
const RECEIPT_LINE_RE = /\[context index: \d+ bytes of [^\n]* output indexed as ctx-\d+;[^\n]*\]$/;

function head(text: string, maxBytes: number): string {
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= maxBytes) return text;
	let end = Math.max(0, maxBytes);
	while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
	return buf.subarray(0, end).toString("utf8");
}

function tail(text: string, maxBytes: number): string {
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= maxBytes) return text;
	let start = Math.max(0, buf.length - maxBytes);
	while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start++;
	return buf.subarray(start).toString("utf8");
}

/** Whether to replace the output, and with what. `intent` is the user's latest request (ranks the excerpts). */
export function postReplace(index: ContextIndex, output: ToolOutput, intent: string): ReplaceDecision {
	if (output.parentToolCallId) return { kind: "passthrough", reason: "nested tool call" };
	if (EXCLUDED.has(output.toolName)) return { kind: "passthrough", reason: "excluded tool" };
	if (output.content.some((c) => c.type !== "text")) return { kind: "passthrough", reason: "non-text content" };
	if (output.toolName === "read" && (output.input.offset !== undefined || output.input.limit !== undefined))
		return { kind: "passthrough", reason: "paged read" };
	const text = output.content.map((c) => c.text ?? "").join("\n");
	if (RECEIPT_LINE_RE.test(text.trimEnd())) return { kind: "passthrough", reason: "already indexed" };
	const bytes = Buffer.byteLength(text);
	if (output.isError && bytes < SHORT_ERROR_BYTES) return { kind: "passthrough", reason: "short error" };
	if (bytes <= REPLACE_TRIGGER_BYTES) return { kind: "passthrough", reason: "small" };
	const handle = index.add(output.toolName, text);
	let budget = EXCERPT_BYTES;
	const excerpts: string[] = [];
	for (const hit of intent.trim() ? index.search(intent, { handle, limit: 8 }) : []) {
		const size = Buffer.byteLength(hit.text);
		if (size > budget) continue;
		budget -= size;
		excerpts.push(`--- chunk ${hit.chunk} ---\n${hit.text}`);
	}
	const parts = [
		head(text, HEAD_BYTES),
		"…",
		...(excerpts.length > 0 ? [`[chunks matching the request]\n${excerpts.join("\n")}`, "…"] : []),
		tail(text, TAIL_BYTES),
		`[context index: ${bytes} bytes of ${output.toolName} output indexed as ${handle}; context_search({"query": "...", "handle": "${handle}"}) finds the rest]`,
	];
	return { kind: "replaced", handle, text: parts.join("\n") };
}
