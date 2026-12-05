/**
 * Shared diff computation utilities for the edit and similar tools.
 *
 * Divergent copy of `packages/coding-agent/src/core/tools/file-mutation/edit-diff.ts`. The copy stays because
 * neither package may depend on the other: durable is platform-neutral (this module runs in workerd and
 * browsers) and the coding-agent original imports Node `fs` modules and the TUI diff preview. Extracting a
 * shared package is an owner decision not yet taken. The divergence, beyond the shared matching core: this
 * copy has no `replaceAll` in its `Edit` contract, no `missHint` not-found hints, no occurrence line numbers
 * and no `computeEditsDiff` with encoding detection (UTF-16 decoding); durable's `edit` instead rejects input
 * that is not valid UTF-8. Fixes to the shared core (`normalizeToLF`, `applyReplacementsToOriginal`, the fuzzy
 * matching of `applyEditsToNormalizedContent`) must be mirrored in both files.
 */

import * as Diff from "diff";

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
		if (endsWithCr && part.startsWith("\n")) parts.push("\n");
		parts.push(part);
		endsWithCr = part.endsWith("\r");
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
function normalizeForFuzzyMatch(text: string): string {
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

interface MatchedEdit {
	editIndex: number;
	matchIndex: number;
	matchLength: number;
	newText: string;
}

/** Replacement of `matchLength` characters at `matchIndex` with `newText`. */
type TextReplacement = Pick<MatchedEdit, "matchIndex" | "matchLength" | "newText">;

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

	// The first line from startLine whose end reaches the replacement's end.
	const endOffset = lines.slice(startLine).findIndex((line) => line.end >= replacementEnd);
	if (endOffset === -1) {
		throw new Error("Replacement range is outside the base content.");
	}

	return { startLine, endLine: startLine + endOffset + 1 };
}

/** The line at `index`; the ranges come from getReplacementLineRange over the same lines, so a miss is a bug. */
function lineSpanAt(lines: LineSpan[], index: number): LineSpan {
	const line = lines[index];
	if (line === undefined) {
		throw new Error(`Internal error: line ${index} is outside the ${lines.length} lines of the base content.`);
	}
	return line;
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

	const groups: Array<{ startLine: number; endLine: number; editIndex: number; replacements: MatchedEdit[] }> = [];
	const sortedReplacements = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex);
	for (const replacement of sortedReplacements) {
		const range = getReplacementLineRange(baseLines, replacement);
		const current = groups.at(-1);
		if (current && range.startLine < current.endLine) {
			current.endLine = Math.max(current.endLine, range.endLine);
			current.replacements.push(replacement);
			continue;
		}
		groups.push({ ...range, editIndex: replacement.editIndex, replacements: [replacement] });
	}

	return groups.map((group) => {
		const groupStartOffset = lineSpanAt(baseLines, group.startLine).start;
		const groupEndOffset = lineSpanAt(baseLines, group.endLine - 1).end;
		const originalStart = lineSpanAt(originalLines, group.startLine).start;
		return {
			editIndex: group.editIndex,
			matchIndex: originalStart,
			matchLength: lineSpanAt(originalLines, group.endLine - 1).end - originalStart,
			newText: applyReplacements(
				baseContent.slice(groupStartOffset, groupEndOffset),
				group.replacements,
				groupStartOffset,
			),
		};
	});
}

export interface Edit {
	oldText: string;
	newText: string;
}

interface AppliedEditsResult {
	baseContent: string;
	newContent: string;
	/** Sorted, disjoint replacements of `baseContent` that turn it into `newContent` */
	replacements: TextReplacement[];
}

/** Start of every occurrence of `needle` in `content`, not overlapping each other. */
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

/** Strip UTF-8 BOM if present, return both the BOM (if any) and the text without it */
export function stripBom(content: string): { bom: string; text: string } {
	return content.startsWith("\uFEFF") ? { bom: "\uFEFF", text: content.slice(1) } : { bom: "", text: content };
}

function getNotFoundError(path: string, editIndex: number, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`,
		);
	}
	return new Error(
		`Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines.`,
	);
}

function getDuplicateError(path: string, editIndex: number, totalEdits: number, occurrences: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`Found ${occurrences} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`,
		);
	}
	return new Error(
		`Found ${occurrences} occurrences of edits[${editIndex}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`,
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

/** Sorts `matches` by position and rejects two that share any text. */
function assertNonOverlapping(matches: MatchedEdit[], path: string): void {
	matches.sort((a, b) => a.matchIndex - b.matchIndex);
	let previous: MatchedEdit | undefined;
	for (const current of matches) {
		if (previous !== undefined && previous.matchIndex + previous.matchLength > current.matchIndex) {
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
 * widened to line spans via `widenReplacementsToLines`, so lines no fuzzy edit touches keep their
 * original characters.
 */
export function applyEditsToNormalizedContent(
	normalizedContent: string,
	edits: Edit[],
	path: string,
): AppliedEditsResult {
	const normalizedEdits = edits.map((edit) => ({
		oldText: normalizeToLF(edit.oldText),
		newText: normalizeToLF(edit.newText),
	}));

	for (const [i, edit] of normalizedEdits.entries()) {
		if (edit.oldText.length === 0) {
			throw getEmptyOldTextError(path, i, normalizedEdits.length);
		}
	}

	let cachedFuzzyContent: string | undefined;
	const getFuzzyContent = (): string => {
		cachedFuzzyContent ??= normalizeForFuzzyMatch(normalizedContent);
		return cachedFuzzyContent;
	};

	const exactMatched: MatchedEdit[] = [];
	const fuzzyMatched: MatchedEdit[] = [];

	for (const [i, edit] of normalizedEdits.entries()) {
		const exactHits = findAllOccurrences(normalizedContent, edit.oldText);
		const [exactIndex] = exactHits;
		if (exactIndex !== undefined) {
			if (exactHits.length > 1) {
				throw getDuplicateError(path, i, normalizedEdits.length, exactHits.length);
			}
			exactMatched.push({
				editIndex: i,
				matchIndex: exactIndex,
				matchLength: edit.oldText.length,
				newText: edit.newText,
			});
			continue;
		}

		const fuzzyOldText = normalizeForFuzzyMatch(edit.oldText);
		// Text that is only trailing whitespace normalizes to nothing, which "matches" at offset 0.
		if (fuzzyOldText.length === 0) {
			throw getNotFoundError(path, i, normalizedEdits.length);
		}
		const fuzzyHits = findAllOccurrences(getFuzzyContent(), fuzzyOldText);
		const [fuzzyIndex] = fuzzyHits;
		if (fuzzyIndex === undefined) {
			throw getNotFoundError(path, i, normalizedEdits.length);
		}
		if (fuzzyHits.length > 1) {
			throw getDuplicateError(path, i, normalizedEdits.length, fuzzyHits.length);
		}
		fuzzyMatched.push({
			editIndex: i,
			matchIndex: fuzzyIndex,
			matchLength: fuzzyOldText.length,
			newText: edit.newText,
		});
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

/** Generate a standard unified patch. */
export function generateUnifiedPatch(path: string, oldContent: string, newContent: string, contextLines = 4): string {
	return Diff.createTwoFilesPatch(path, path, oldContent, newContent, undefined, undefined, {
		context: contextLines,
		headerOptions: Diff.FILE_HEADERS_ONLY,
	});
}

/**
 * Generate a display-oriented diff string with line numbers and context.
 * Returns both the diff string and the first changed line number (in the new file).
 */
export function generateDiffString(
	oldContent: string,
	newContent: string,
	contextLines = 4,
): { diff: string; firstChangedLine: number | undefined } {
	const parts = Diff.diffLines(oldContent, newContent);
	const output: string[] = [];

	const oldLines = oldContent.split("\n");
	const newLines = newContent.split("\n");
	const maxLineNum = Math.max(oldLines.length, newLines.length);
	const lineNumWidth = String(maxLineNum).length;

	let oldLineNum = 1;
	let newLineNum = 1;
	let lastWasChange = false;
	let firstChangedLine: number | undefined;

	for (const [i, part] of parts.entries()) {
		const raw = part.value.split("\n");
		if (raw[raw.length - 1] === "") {
			raw.pop();
		}

		if (part.added || part.removed) {
			// Capture the first changed line (in the new file)
			if (firstChangedLine === undefined) {
				firstChangedLine = newLineNum;
			}

			// Show the change
			for (const line of raw) {
				if (part.added) {
					const lineNum = String(newLineNum).padStart(lineNumWidth, " ");
					output.push(`+${lineNum} ${line}`);
					newLineNum++;
				} else {
					// removed
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(`-${lineNum} ${line}`);
					oldLineNum++;
				}
			}
			lastWasChange = true;
		} else {
			// Context lines - only show a few before/after changes
			const next = parts[i + 1];
			const nextPartIsChange = next !== undefined && (next.added || next.removed);
			const hasLeadingChange = lastWasChange;
			const hasTrailingChange = nextPartIsChange;

			if (hasLeadingChange && hasTrailingChange) {
				if (raw.length <= contextLines * 2) {
					for (const line of raw) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}
				} else {
					const leadingLines = raw.slice(0, contextLines);
					const trailingLines = raw.slice(raw.length - contextLines);
					const skippedLines = raw.length - leadingLines.length - trailingLines.length;

					for (const line of leadingLines) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}

					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;

					for (const line of trailingLines) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}
				}
			} else if (hasLeadingChange) {
				const shownLines = raw.slice(0, contextLines);
				const skippedLines = raw.length - shownLines.length;

				for (const line of shownLines) {
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(` ${lineNum} ${line}`);
					oldLineNum++;
					newLineNum++;
				}

				if (skippedLines > 0) {
					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;
				}
			} else if (hasTrailingChange) {
				const skippedLines = Math.max(0, raw.length - contextLines);
				if (skippedLines > 0) {
					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;
				}

				for (const line of raw.slice(skippedLines)) {
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(` ${lineNum} ${line}`);
					oldLineNum++;
					newLineNum++;
				}
			} else {
				// Skip these context lines entirely
				oldLineNum += raw.length;
				newLineNum += raw.length;
			}

			lastWasChange = false;
		}
	}

	return { diff: output.join("\n"), firstChangedLine };
}
