// Text output of the LSP extension: tool result formatting and the diagnostics message renderer.
import { Box, Spacer, Text } from "@nycode/tui";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "../../core/tools/truncate.ts";
import { sanitizarTextoPlano } from "../_shared/ui/a11y.ts";

const TRUNCATION_FOOTER_RESERVE_BYTES = 256;

function sliceUtf8Bytes(text: string, maxBytes: number): string {
	const buf = Buffer.from(text, "utf-8");
	if (buf.length <= maxBytes) return text;
	let end = maxBytes;
	while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
	return buf.subarray(0, end).toString("utf-8");
}

/** An LSP result as tool text, truncated to the tool output limits. */
export function formatUnknownResult(value: unknown): string {
	if (value === null || value === undefined) return "No result";
	const raw = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
	const initial = truncateHead(raw);
	if (!initial.truncated) return raw;
	const head = truncateHead(raw, {
		maxLines: DEFAULT_MAX_LINES - 2,
		maxBytes: DEFAULT_MAX_BYTES - TRUNCATION_FOOTER_RESERVE_BYTES,
	});
	if (head.firstLineExceedsLimit) {
		const prefix = sliceUtf8Bytes(raw, DEFAULT_MAX_BYTES - TRUNCATION_FOOTER_RESERVE_BYTES);
		return `${prefix}\n\n[Output truncated: exceeded ${formatSize(DEFAULT_MAX_BYTES)} limit (${formatSize(initial.totalBytes)} total)]`;
	}
	const reason = head.truncatedBy === "lines" ? `${DEFAULT_MAX_LINES} lines` : formatSize(DEFAULT_MAX_BYTES);
	return `${head.content}\n\n[Output truncated: showing ${head.outputLines} of ${initial.totalLines} lines (${formatSize(head.outputBytes)} of ${formatSize(initial.totalBytes)}, ${reason} limit)]`;
}

/** A plain text tool result. */
export function textToolResult(text: string) {
	return { content: [{ type: "text" as const, text }], details: {} };
}

function customMessageText(content: unknown, details: unknown): string {
	if (details && typeof details === "object" && "summary" in details && typeof details.summary === "string") {
		return details.summary;
	}
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter(
			(item): item is { type: string; text: string } =>
				!!item &&
				typeof item === "object" &&
				"type" in item &&
				item.type === "text" &&
				"text" in item &&
				typeof item.text === "string",
		)
		.map((item) => item.text)
		.join("\n");
}

/** Renders `lsp-diagnostics` messages in the transcript. */
export function registerDiagnosticsRenderer(nycode: ExtensionAPI): void {
	nycode.registerMessageRenderer("lsp-diagnostics", (message, _options, theme) => {
		const text = sanitizarTextoPlano(customMessageText(message.content, message.details));
		const box = new Box(1, 1, (value) => theme.bg("toolSuccessBg", value));
		box.addChild(new Text(theme.fg("toolTitle", theme.bold("lsp_diagnostics")), 0, 0));
		if (text.trim()) {
			box.addChild(new Spacer(1));
			box.addChild(new Text(theme.fg("toolOutput", text), 0, 0));
		}
		return box;
	});
}
