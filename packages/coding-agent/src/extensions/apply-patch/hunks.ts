// Locates the hunks of an `*** Update File:` operation in a file and produces the patched text. Pure: no file access.

import type { TextReplacement } from "../../core/tools/file-mutation/diff/edit-diff-windows.ts";
import {
	applyReplacementsToOriginal,
	normalizeForFuzzyMatch,
	normalizeToLF,
} from "../../core/tools/file-mutation/edit-diff.ts";
import { splitBom } from "../../text/bom.ts";
import type { Chunk, HunkLine } from "../_shared/patch/parser.ts";

/** Ways two lines count as equal, strictest first: a hunk written with drifted whitespace or quotes still lands. */
const LINE_MATCHERS: Array<(a: string, b: string) => boolean> = [
	(a, b) => a === b,
	(a, b) => a.trimEnd() === b.trimEnd(),
	(a, b) => a.trim() === b.trim(),
	(a, b) => normalizeForFuzzyMatch(a).trim() === normalizeForFuzzyMatch(b).trim(),
];

/**
 * `original` with the hunks applied. Each hunk must match exactly one place at or after the end of the previous
 * hunk; a hunk that matches nowhere or in several places throws, so a patch never lands on a guess. Text outside
 * the hunks keeps its bytes, line endings included.
 */
export function applyChunks(original: string, chunks: Chunk[], displayPath: string): string {
	const { bom, text } = splitBom(original);
	const content = normalizeToLF(text);
	const trailingNewline = content.endsWith("\n");
	const lines = (trailingNewline ? content.slice(0, -1) : content).split("\n");
	if (content === "") lines.length = 0;
	// starts[k] is the offset of line k; the sentinel is the end of the text.
	const starts = [0];
	for (const line of lines) starts.push((starts[starts.length - 1] ?? 0) + line.length + 1);
	starts[lines.length] = content.length;

	const replacements: TextReplacement[] = [];
	let cursor = 0;
	for (const chunk of chunks) {
		if (chunk.anchor !== undefined) {
			const anchor = chunk.anchor.trim();
			const found = lines.findIndex((line, k) => k >= cursor && line.trim() === anchor);
			if (found === -1) throw new Error(`Patch for ${displayPath}: the "@@ ${chunk.anchor}" line was not found.`);
			cursor = found + 1;
		}
		const old = chunk.lines.filter((l) => l.kind !== "add");
		if (old.length === 0) {
			// Nothing to match: insert after the anchor, or at the end of the file.
			const at = chunk.anchor === undefined ? lines.length : cursor;
			replacements.push(insertion(content, starts, at, trailingNewline, lines.length, addedText(chunk.lines)));
			cursor = at;
			continue;
		}
		const at = locate(lines, old, cursor, chunk.atEnd, displayPath);
		// Kept lines come from the file, not the patch, so a whitespace-drifted hunk does not rewrite its context.
		const next: string[] = [];
		let seen = 0;
		for (const line of chunk.lines) {
			if (line.kind === "add") next.push(line.text);
			else {
				if (line.kind === "keep") next.push(lines[at + seen] ?? "");
				seen++;
			}
		}
		const end = at + old.length;
		const eol = end < lines.length || trailingNewline ? "\n" : "";
		replacements.push({
			matchIndex: starts[at] ?? 0,
			matchLength: (starts[end] ?? content.length) - (starts[at] ?? 0),
			newText: next.length > 0 ? next.join("\n") + eol : "",
		});
		cursor = end;
	}
	return bom + applyReplacementsToOriginal(text, replacements);
}

const addedText = (lines: HunkLine[]): string[] => lines.flatMap((l) => (l.kind === "add" ? [l.text] : []));

function insertion(
	content: string,
	starts: number[],
	at: number,
	trailingNewline: boolean,
	lineCount: number,
	added: string[],
): TextReplacement {
	const body = `${added.join("\n")}\n`;
	if (at >= lineCount) {
		// Appending to a file whose last line has no line break needs one first.
		const needsBreak = content !== "" && !trailingNewline;
		return { matchIndex: content.length, matchLength: 0, newText: needsBreak ? `\n${body}` : body };
	}
	return { matchIndex: starts[at] ?? 0, matchLength: 0, newText: body };
}

/** The line where `old` matches, at or after `from`; throws for no match and for several. */
function locate(lines: string[], old: HunkLine[], from: number, atEnd: boolean, displayPath: string): number {
	const first = atEnd ? Math.max(from, lines.length - old.length) : from;
	for (const equal of LINE_MATCHERS) {
		const hits: number[] = [];
		for (let at = first; at + old.length <= lines.length; at++) {
			if (old.every((line, k) => equal(lines[at + k] ?? "", line.text))) hits.push(at);
		}
		const valid = atEnd ? hits.filter((at) => at + old.length === lines.length) : hits;
		if (valid.length === 1) return valid[0] ?? 0;
		if (valid.length > 1) {
			throw new Error(
				`Patch for ${displayPath}: a hunk matches ${valid.length} places (lines ${valid.map((at) => at + 1).join(", ")}). Add more context lines or an "@@ <line>" anchor so it matches one.`,
			);
		}
	}
	const preview = old
		.slice(0, 3)
		.map((l) => l.text)
		.join("\\n");
	throw new Error(
		`Patch for ${displayPath}: a hunk's context was not found${atEnd ? " at the end of the file" : from > 0 ? " after the previous hunk" : ""} (starts with "${preview}"). Read the file again and rebuild the hunk from its current text.`,
	);
}
