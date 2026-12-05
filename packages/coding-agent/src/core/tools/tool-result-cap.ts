/**
 * Central cap for tool results from tools that are not built-in (extension and MCP tools). Built-in tools
 * already truncate at 50 KB, and `read` with `allow_large` exceeds that on purpose, so they are never changed.
 */

import { writeOutputFile } from "../../fs/output-files.ts";
import type { ToolResultContent } from "../../image/tool-result-images.ts";
import { allToolNames } from "./index.ts";
import { sliceHead, sliceTail } from "./truncate.ts";

const CAP_THRESHOLD_CHARS = 50_000;
const EDGE_CHARS = 20_000;
const MARKER_WINDOW_CHARS = 2_000;
/** Bounded quantifiers keep the scan linear on text with many `[`. */
const TRUNCATION_MARKER = /\[[^\]\n]{0,200}(?:truncated|omitted)[^\]\n]{0,200}\]/i;

/** A result that already carries a bracketed truncation notice at its head or tail is left alone. */
function hasTruncationMarker(text: string): boolean {
	return (
		TRUNCATION_MARKER.test(text.slice(-MARKER_WINDOW_CHARS)) ||
		TRUNCATION_MARKER.test(text.slice(0, MARKER_WINDOW_CHARS))
	);
}

export async function capToolResultContent(
	toolName: string,
	content: ToolResultContent[],
	writeFile: typeof writeOutputFile = writeOutputFile,
): Promise<ToolResultContent[]> {
	if ([...allToolNames].some((name) => name === toolName)) return content;
	const firstText = content.findIndex((block) => block.type === "text");
	if (firstText === -1) return content;
	const text = content.map((block) => (block.type === "text" ? block.text : "")).join("");
	if (text.length <= CAP_THRESHOLD_CHARS || hasTruncationMarker(text)) return content;

	// Cut at code points: a lone surrogate at an edge is invalid UTF-16 that providers reject.
	const head = sliceHead(text, EDGE_CHARS);
	const tail = sliceTail(text, EDGE_CHARS);
	const omitted = text.length - head.length - tail.length;
	let saved: string;
	try {
		saved = `full output saved to ${await writeFile("nycode-tool-output", ".txt", text)}`;
	} catch (error) {
		saved = `full output could not be saved: ${error instanceof Error ? error.message : String(error)}`;
	}
	const capped = `${head}\n\n[... ${omitted} characters omitted; ${saved}]\n\n${tail}`;
	// The capped text replaces the first text block; other text blocks are folded into it, images stay.
	return content.flatMap((block, index): ToolResultContent[] =>
		block.type !== "text" ? [block] : index === firstText ? [{ ...block, text: capped }] : [],
	);
}
