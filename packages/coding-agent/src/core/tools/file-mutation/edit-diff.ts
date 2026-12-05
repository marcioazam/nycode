/**
 * Matching of edits against a file's text, and the preview of an edit for the TUI.
 */

import { constants } from "fs";
import { access, readFile } from "fs/promises";
import { assertSafeLocalFilePath } from "../../../fs/safe-file-io.ts";
import { splitBom } from "../../../text/bom.ts";
import { resolveToCwd } from "../path-resolution.ts";
import { countLineFeeds } from "./diff/display-diff.ts";
import { generateEditDiff, type TextReplacement } from "./diff/edit-diff-windows.ts";
import { missHint } from "./edit-miss-hint.ts";
import { decodeEditableBuffer } from "./encoding/editable-text.ts";

export function normalizeToLF(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Apply replacements matched in `normalizeToLF(originalContent)` to `originalContent` itself.
 * Text outside the replaced ranges keeps its bytes, including its line endings. Line breaks in
 * the new text get the line ending of the line where the replaced range starts. The result,
 * normalized to LF, equals the replacements applied to the normalized content.
 */
export function applyReplacementsToOriginal(originalContent: string, replacements: TextReplacement[]): string {
	// Only CRLF changes length when normalizing: the LF of the n-th CRLF (at original offset p) is at
	// p - n in the normalized text. Adding the number of CRLFs before a normalized offset gives the
	// original offset, and a range that covers that LF covers the whole CRLF.
	let crlfBefore = 0;
	let nextCrlf = originalContent.indexOf("\r\n");
	const toOriginal = (offset: number): number => {
		while (nextCrlf !== -1 && nextCrlf - crlfBefore < offset) {
			crlfBefore++;
			nextCrlf = originalContent.indexOf("\r\n", nextCrlf + 2);
		}
		return offset + crlfBefore;
	};

	const parts: string[] = [];
	let endsWithCr = false;
	const push = (part: string): void => {
		if (part.length === 0) return;
		// A CR before a seam and an LF after it would merge into one CRLF line break, for example a kept
		// lone CR followed by inserted text that starts with LF, or both sides of a deleted range. Adding
		// an LF turns the CR into a CRLF of its own, so the written file has the line breaks the diff shows.
		if (endsWithCr && part[0] === "\n") parts.push("\n");
		parts.push(part);
		endsWithCr = part[part.length - 1] === "\r";
	};
	let position = 0;
	for (const replacement of replacements) {
		const start = toOriginal(replacement.matchIndex);
		push(originalContent.slice(position, start));
		const ending = getLineEndingAt(originalContent, start);
		push(ending === "\n" ? replacement.newText : replacement.newText.replaceAll("\n", ending));
		position = toOriginal(replacement.matchIndex + replacement.matchLength);
	}
	push(originalContent.slice(position));
	return parts.join("");
}

/**
 * Line ending of the line containing `offset`: its own LF or CRLF, or that of the line before
 * for an unterminated last line. A lone CR only counts in files without any LF (classic Mac
 * line endings); elsewhere it is more likely a control character inside a line.
 */
function getLineEndingAt(content: string, offset: number): "\r\n" | "\n" | "\r" {
	let lineFeed = content.indexOf("\n", offset);
	if (lineFeed === -1) lineFeed = content.lastIndexOf("\n", offset);
	if (lineFeed === -1) return content.includes("\r") ? "\r" : "\n";
	return content[lineFeed - 1] === "\r" ? "\r\n" : "\n";
}

/**
 * Normalize text for fuzzy matching. Applies progressive transformations:
 * - Strip trailing whitespace from each line
 * - Normalize smart quotes to ASCII equivalents
 * - Normalize Unicode dashes/hyphens to ASCII hyphen
 * - Normalize special Unicode spaces to regular space
 */
export function normalizeForFuzzyMatch(text: string): string {
	return (
		text
			.normalize("NFKC")
			// Strip trailing whitespace per line
			.split("\n")
			.map((line) => line.trimEnd())
			.join("\n")
			// Smart single quotes → '
			.replace(/[\u2018\u2019\u201A\u201B]/g, "'")
			// Smart double quotes → "
			.replace(/[\u201C\u201D\u201E\u201F]/g, '"')
			// Various dashes/hyphens → -
			// U+2010 hyphen, U+2011 non-breaking hyphen, U+2012 figure dash,
			// U+2013 en-dash, U+2014 em-dash, U+2015 horizontal bar, U+2212 minus
			.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
			// Special spaces → regular space
			// U+00A0 NBSP, U+2002-U+200A various spaces, U+202F narrow NBSP,
			// U+205F medium math space, U+3000 ideographic space
			.replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
	);
}

function splitLinesWithEndings(content: string): string[] {
	return content.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

interface LineSpan {
	start: number;
	end: number;
}

interface MatchedEdit extends TextReplacement {
	editIndex: number;
}

function spanAt(lines: LineSpan[], index: number): LineSpan {
	const line = lines[index];
	if (line === undefined) throw new Error("Replacement range is outside the base content.");
	return line;
}

function getLineSpans(content: string): LineSpan[] {
	let offset = 0;
	return splitLinesWithEndings(content).map((line) => {
		const span = { start: offset, end: offset + line.length };
		offset = span.end;
		return span;
	});
}

function getReplacementLineRange(lines: LineSpan[], replacement: TextReplacement) {
	const replacementStart = replacement.matchIndex;
	const replacementEnd = replacement.matchIndex + replacement.matchLength;

	const startLine = lines.findIndex((line) => replacementStart >= line.start && replacementStart < line.end);
	if (startLine === -1) {
		throw new Error("Replacement range is outside the base content.");
	}

	let endLine = startLine;
	while (spanAt(lines, endLine).end < replacementEnd) {
		endLine++;
	}

	return { startLine, endLine: endLine + 1 };
}

function applyReplacements(content: string, replacements: TextReplacement[], offset = 0): string {
	let result = content;
	for (const replacement of replacements.toReversed()) {
		const matchIndex = replacement.matchIndex - offset;
		result =
			result.substring(0, matchIndex) + replacement.newText + result.substring(matchIndex + replacement.matchLength);
	}
	return result;
}

/**
 * Turn replacements matched against `baseContent` into replacements of
 * `originalContent` that keep unchanged line blocks from the original.
 *
 * This is useful when `baseContent` is a normalized view of the original. Each
 * replacement is widened to the lines it actually touches, and those touched
 * lines are rewritten from the normalized base; all other lines keep their
 * original text. The actual replacement ranges drive preservation so
 * duplicate normalized lines cannot be aligned to the wrong occurrence.
 */
function widenReplacementsToLines(
	originalContent: string,
	baseContent: string,
	replacements: MatchedEdit[],
): MatchedEdit[] {
	const originalLines = getLineSpans(originalContent);
	const baseLines = getLineSpans(baseContent);
	if (originalLines.length !== baseLines.length) {
		throw new Error("Cannot preserve unchanged lines because the base content has a different line count.");
	}

	const groups: Array<{ startLine: number; endLine: number; replacements: [MatchedEdit, ...MatchedEdit[]] }> = [];
	const sortedReplacements = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex);
	for (const replacement of sortedReplacements) {
		const range = getReplacementLineRange(baseLines, replacement);
		const current = groups[groups.length - 1];
		if (current && range.startLine < current.endLine) {
			current.endLine = Math.max(current.endLine, range.endLine);
			current.replacements.push(replacement);
			continue;
		}
		groups.push({ ...range, replacements: [replacement] });
	}

	return groups.map((group) => {
		const groupStartOffset = spanAt(baseLines, group.startLine).start;
		const groupEndOffset = spanAt(baseLines, group.endLine - 1).end;
		const originalStart = spanAt(originalLines, group.startLine).start;
		return {
			editIndex: group.replacements[0].editIndex,
			matchIndex: originalStart,
			matchLength: spanAt(originalLines, group.endLine - 1).end - originalStart,
			newText: applyReplacements(
				baseContent.slice(groupStartOffset, groupEndOffset),
				group.replacements,
				groupStartOffset,
			),
		};
	});
}

export interface FuzzyMatchResult {
	/** Whether a match was found */
	found: boolean;
	/** The index where the match starts (in the content that should be used for replacement) */
	index: number;
	/** Length of the matched text */
	matchLength: number;
	/** Whether fuzzy matching was used (false = exact match) */
	usedFuzzyMatch: boolean;
	/**
	 * The content to use for replacement operations.
	 * When exact match: original content. When fuzzy match: normalized content.
	 */
	contentForReplacement: string;
}

export interface Edit {
	oldText: string;
	newText: string;
	replaceAll?: boolean;
}

export interface AppliedEditsResult {
	baseContent: string;
	newContent: string;
	/** Sorted replacements of `baseContent` that turn it into `newContent` */
	replacements: TextReplacement[];
}

/**
 * Find oldText in content, trying exact match first, then fuzzy match.
 * When fuzzy matching is used, the returned contentForReplacement is the
 * fuzzy-normalized version of the content (trailing whitespace stripped,
 * Unicode quotes/dashes normalized to ASCII).
 */
export function fuzzyFindText(content: string, oldText: string): FuzzyMatchResult {
	// Try exact match first
	const exactIndex = content.indexOf(oldText);
	if (exactIndex !== -1) {
		return {
			found: true,
			index: exactIndex,
			matchLength: oldText.length,
			usedFuzzyMatch: false,
			contentForReplacement: content,
		};
	}

	// Try fuzzy match - work entirely in normalized space
	const fuzzyContent = normalizeForFuzzyMatch(content);
	const fuzzyOldText = normalizeForFuzzyMatch(oldText);
	const fuzzyIndex = fuzzyContent.indexOf(fuzzyOldText);

	if (fuzzyIndex === -1) {
		return {
			found: false,
			index: -1,
			matchLength: 0,
			usedFuzzyMatch: false,
			contentForReplacement: content,
		};
	}

	// When fuzzy matching, return offsets in normalized space. Callers can use
	// the normalized content to compute replacements, then decide how much of
	// that normalized output should be written back.
	return {
		found: true,
		index: fuzzyIndex,
		matchLength: fuzzyOldText.length,
		usedFuzzyMatch: true,
		contentForReplacement: fuzzyContent,
	};
}

const MAX_DUPLICATE_LINES_SHOWN = 10;

function findAllOccurrences(content: string, needle: string): number[] {
	const indices: number[] = [];
	let cursor = 0;
	while (true) {
		const pos = content.indexOf(needle, cursor);
		if (pos === -1) break;
		indices.push(pos);
		cursor = pos + needle.length;
	}
	return indices;
}

function getOccurrenceLineNumbers(content: string, offsets: readonly number[]): number[] {
	const lines: number[] = [];
	let lineNum = 1;
	let lastOffset = 0;
	const limit = Math.min(offsets.length, MAX_DUPLICATE_LINES_SHOWN);
	for (let i = 0; i < limit; i++) {
		const idx = offsets[i];
		lineNum += countLineFeeds(content, lastOffset, idx);
		lastOffset = idx;
		lines.push(lineNum);
	}
	return lines;
}

function getNotFoundError(path: string, editIndex: number, totalEdits: number, hint?: string): Error {
	const suffix = hint ? `\n${hint}` : "";
	if (totalEdits === 1) {
		return new Error(
			`Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines. Re-read the relevant line range with the read tool before retrying.${suffix}`,
		);
	}
	return new Error(
		`Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines. Re-read the relevant line range with the read tool before retrying.${suffix}`,
	);
}

function getDuplicateError(
	path: string,
	editIndex: number,
	totalEdits: number,
	occurrences: number,
	lines: readonly number[],
): Error {
	const lineHint =
		lines.length > 0 ? ` (at lines ${lines.join(", ")}${occurrences > lines.length ? ", ..." : ""})` : "";
	if (totalEdits === 1) {
		return new Error(
			`Found ${occurrences} occurrences of the text in ${path}${lineHint}. The text must be unique. Include surrounding lines in oldText to match uniquely.`,
		);
	}
	return new Error(
		`Found ${occurrences} occurrences of edits[${editIndex}] in ${path}${lineHint}. Each oldText must be unique. Include surrounding lines in oldText to match uniquely.`,
	);
}

function getEmptyOldTextError(path: string, editIndex: number, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(`oldText must not be empty in ${path}.`);
	}
	return new Error(`edits[${editIndex}].oldText must not be empty in ${path}.`);
}

function getNoChangeError(path: string, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`,
		);
	}
	return new Error(`No changes made to ${path}. The replacements produced identical content.`);
}

function assertNonOverlapping(matches: MatchedEdit[], path: string): void {
	matches.sort((a, b) => a.matchIndex - b.matchIndex);
	let previous: MatchedEdit | undefined;
	for (const current of matches) {
		if (previous && previous.matchIndex + previous.matchLength > current.matchIndex) {
			throw new Error(
				`edits[${previous.editIndex}] and edits[${current.editIndex}] overlap in ${path}. Merge them into one edit or target disjoint regions.`,
			);
		}
		previous = current;
	}
}

/**
 * Apply one or more exact-text (or per-edit fuzzy fallback) replacements to LF-normalized content.
 *
 * Each edit is resolved independently against the original content: exact matches stay in exact
 * byte coordinates and check exact uniqueness, while only edits that require fuzzy fallback are
 * widened to line spans via `widenReplacementsToLines`.
 */
export function applyEditsToNormalizedContent(
	normalizedContent: string,
	edits: Edit[],
	path: string,
	options?: { missHint?: boolean },
): AppliedEditsResult {
	const normalizedEdits = edits.map((edit) => ({
		oldText: normalizeToLF(edit.oldText),
		newText: normalizeToLF(edit.newText),
		replaceAll: edit.replaceAll === true,
	}));

	for (const [i, edit] of normalizedEdits.entries()) {
		if (edit.oldText.length === 0) {
			throw getEmptyOldTextError(path, i, normalizedEdits.length);
		}
	}

	// experimental.editMissHint: what the model needs to retry without re-reading the file.
	const notFound = (i: number, edit: { oldText: string; newText: string }): Error =>
		getNotFoundError(
			path,
			i,
			normalizedEdits.length,
			options?.missHint ? missHint(normalizedContent, edit.oldText, edit.newText) : undefined,
		);

	let cachedFuzzyContent: string | undefined;
	const getFuzzyContent = (): string => {
		cachedFuzzyContent ??= normalizeForFuzzyMatch(normalizedContent);
		return cachedFuzzyContent;
	};

	const exactMatched: MatchedEdit[] = [];
	const fuzzyMatched: MatchedEdit[] = [];

	for (const [i, edit] of normalizedEdits.entries()) {
		const exactHits = findAllOccurrences(normalizedContent, edit.oldText);
		if (exactHits.length > 0) {
			if (!edit.replaceAll && exactHits.length > 1) {
				throw getDuplicateError(
					path,
					i,
					normalizedEdits.length,
					exactHits.length,
					getOccurrenceLineNumbers(normalizedContent, exactHits),
				);
			}
			for (const matchIndex of exactHits) {
				exactMatched.push({ editIndex: i, matchIndex, matchLength: edit.oldText.length, newText: edit.newText });
			}
			continue;
		}

		const fuzzyContent = getFuzzyContent();
		const fuzzyOldText = normalizeForFuzzyMatch(edit.oldText);
		if (fuzzyOldText.length === 0) {
			throw notFound(i, edit);
		}
		const fuzzyHits = findAllOccurrences(fuzzyContent, fuzzyOldText);
		if (fuzzyHits.length === 0) {
			throw notFound(i, edit);
		}
		if (!edit.replaceAll && fuzzyHits.length > 1) {
			throw getDuplicateError(
				path,
				i,
				normalizedEdits.length,
				fuzzyHits.length,
				getOccurrenceLineNumbers(fuzzyContent, fuzzyHits),
			);
		}
		for (const matchIndex of fuzzyHits) {
			fuzzyMatched.push({ editIndex: i, matchIndex, matchLength: fuzzyOldText.length, newText: edit.newText });
		}
	}

	let widenedFuzzy: MatchedEdit[] = [];
	if (fuzzyMatched.length > 0) {
		assertNonOverlapping(fuzzyMatched, path);
		widenedFuzzy = widenReplacementsToLines(normalizedContent, getFuzzyContent(), fuzzyMatched);
	}

	const replacements: MatchedEdit[] = [...exactMatched, ...widenedFuzzy];
	assertNonOverlapping(replacements, path);

	const baseContent = normalizedContent;
	const newContent = applyReplacements(baseContent, replacements);

	if (baseContent === newContent) {
		throw getNoChangeError(path, normalizedEdits.length);
	}

	return { baseContent, newContent, replacements };
}

export interface EditDiffResult {
	diff: string;
	firstChangedLine: number | undefined;
}

export interface EditDiffError {
	error: string;
}

/**
 * Compute the diff for one or more edit operations without applying them.
 * Used for preview rendering in the TUI before the tool executes.
 */
export async function computeEditsDiff(
	path: string,
	edits: Edit[],
	cwd: string,
): Promise<EditDiffResult | EditDiffError> {
	const absolutePath = resolveToCwd(path, cwd);

	try {
		// The preview reads what the edit would read, so it takes the same path guard: a model-supplied
		// /dev/zero or named pipe must not hang or exhaust the TUI before the edit even runs.
		assertSafeLocalFilePath(absolutePath, "write");

		// Check if file exists and is readable
		try {
			await access(absolutePath, constants.R_OK);
		} catch (error: unknown) {
			const errorMessage = error instanceof Error && "code" in error ? `Error code: ${error.code}` : String(error);
			return { error: `Could not edit file: ${path}. ${errorMessage}.` };
		}

		// Read the file the way the edit does, so a UTF-16 file previews instead of failing to match
		const { rawContent } = decodeEditableBuffer(await readFile(absolutePath), path);

		// Strip BOM before matching (LLM won't include invisible BOM in oldText)
		const { text: content } = splitBom(rawContent);
		const normalizedContent = normalizeToLF(content);
		const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(normalizedContent, edits, path);

		// Generate the diff
		const { diff, firstChangedLine } = generateEditDiff(path, baseContent, newContent, replacements);
		return { diff, firstChangedLine };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}
