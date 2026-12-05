import type { TokenizerExtension } from "marked";
import type { LatexToken } from "./markdown-types.ts";

function isEscaped(source: string, index: number): boolean {
	let backslashes = 0;
	for (let position = index - 1; position >= 0 && source[position] === "\\"; position--) {
		backslashes++;
	}
	return backslashes % 2 === 1;
}

function findClosingDelimiter(source: string, closing: string, start: number): number {
	let index = source.indexOf(closing, start);
	while (index >= 0 && isEscaped(source, index)) {
		index = source.indexOf(closing, index + closing.length);
	}
	return index;
}

// Display math, closed or still streaming in, is at most this many characters. A longer rest is plain text: the
// tokenizer runs at every opener of the source, so searching the whole rest for a closer would be quadratic in the
// source length, and nobody writes a formula that long for a terminal.
export const DISPLAY_MATH_LIMIT = 8192;

function looksLikePendingDollarMath(source: string): boolean {
	return /\\[A-Za-z]+|[_^=+*/<>()[\]|±≤≥≠≈∈→⇒∞∫∑√-]/.test(source);
}

function tokenizeInlineLatex(source: string): LatexToken | undefined {
	let opening = "";
	let closing = "";
	if (source.startsWith("$$")) {
		opening = "$$";
		closing = "$$";
	} else if (source.startsWith("\\(")) {
		opening = "\\(";
		closing = "\\)";
	} else if (source.startsWith("\\[")) {
		opening = "\\[";
		closing = "\\]";
	} else if (source.startsWith("$") && !/^\$\s/.test(source)) {
		opening = "$";
		closing = "$";
	} else {
		return undefined;
	}

	const closingIndex = findClosingDelimiter(source, closing, opening.length);
	if (
		closingIndex >= 0 &&
		opening === "$" &&
		(/\s$/.test(source.slice(opening.length, closingIndex)) ||
			/^\d/.test(source.slice(closingIndex + 1)) ||
			(/^[A-Z_][A-Z0-9_]*(?:[^A-Za-z0-9_\s])?$/.test(source.slice(opening.length, closingIndex)) &&
				/^[A-Za-z_][A-Za-z0-9_]*/.test(source.slice(closingIndex + 1))) ||
			source.slice(opening.length, closingIndex).includes("`"))
	) {
		return undefined;
	}

	if (closingIndex < 0) {
		const pendingSource = source.slice(opening.length);
		// A closed dollar formula cannot span lines, and "$" before a digit is usually currency: neither can
		// be a formula still streaming, so leave the rest of the paragraph to Markdown.
		if (
			opening.startsWith("\\") ||
			(!/^\d/.test(pendingSource) && !pendingSource.includes("\n") && looksLikePendingDollarMath(pendingSource))
		) {
			return { type: "latex", raw: source, text: pendingSource, pending: true };
		}
		return undefined;
	}

	const text = source.slice(opening.length, closingIndex);
	if (!text || text.includes("\n")) {
		return undefined;
	}

	const raw = source.slice(0, closingIndex + closing.length);
	return { type: "latex", raw, text };
}

const TABLE_DELIMITER_ROW_REGEX = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

// A GFM table starts with a header row followed by a delimiter row such as "|---|---|" or "| --- |".
// The header needs a "|" only when the delimiter has none: a pipe-free delimiter without a pipe in the
// header is a thematic break, not a table.
function containsTableStart(source: string): boolean {
	// Walks the lines and stops at the first table: it must not split the whole source for every opener.
	let start = 0;
	let end = source.indexOf("\n");
	while (end >= 0) {
		const next = source.indexOf("\n", end + 1);
		const delimiterRow = source.slice(end + 1, next < 0 ? source.length : next);
		if (
			(delimiterRow.includes("|") || source.slice(start, end).includes("|")) &&
			TABLE_DELIMITER_ROW_REGEX.test(delimiterRow)
		) {
			return true;
		}
		start = end + 1;
		end = next;
	}
	return false;
}

const DOLLAR_BLOCK_OPENER = /^ {0,3}\$\$[ \t]*(?:\n)?/;
const BRACKET_BLOCK_OPENER = /^ {0,3}\\\[[ \t]*(?:\n)?/;
const DOLLAR_BLOCK = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*?)\$\$[ \t]*(?:\n|$)/;
const BRACKET_BLOCK = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*?)\\\][ \t]*(?:\n|$)/;

/** The closed display math at the start of `head`, or undefined when `closer` is missing. */
function closedBody(head: string, opener: RegExp, closer: string, pattern: RegExp): RegExpExecArray | undefined {
	return opener.test(head) && head.indexOf(closer, 2) >= 0 ? (pattern.exec(head) ?? undefined) : undefined;
}

/** The text after a block opener when `head` is the whole source: a longer one is no streaming formula. */
function pendingBody(head: string, complete: boolean, opener: RegExp): string | undefined {
	const match = complete ? opener.exec(head) : null;
	return match ? head.slice(match[0].length) || undefined : undefined;
}

// Every read below is of `head`, at most DISPLAY_MATH_LIMIT characters: the work of one call does not depend on how
// much source follows, so a document of many openers is linear.
export function tokenizeBlockLatex(source: string): LatexToken | undefined {
	const head = source.slice(0, DISPLAY_MATH_LIMIT);
	const complete = head.length === source.length;
	// A match that reaches the end of a cut window ends there only because the window does.
	const closed = (pattern: RegExpExecArray | undefined) =>
		pattern && (complete || pattern[0].length < head.length) ? pattern : undefined;

	// Display math never spans a table. Without this check, an unclosed "$$" or "\[" pairs with a later
	// opener or stays pending, swallowing the table. See https://github.com/earendil-works/pi/issues/11159.
	const dollarMatch = closed(closedBody(head, DOLLAR_BLOCK_OPENER, "$$", DOLLAR_BLOCK));
	if (dollarMatch?.[1] && !containsTableStart(dollarMatch[1])) {
		return { type: "latexBlock", raw: dollarMatch[0], text: dollarMatch[1].trim() };
	}

	const bracketMatch = closed(closedBody(head, BRACKET_BLOCK_OPENER, "\\]", BRACKET_BLOCK));
	if (bracketMatch?.[1] && !containsTableStart(bracketMatch[1])) {
		return { type: "latexBlock", raw: bracketMatch[0], text: bracketMatch[1].trim() };
	}

	const pendingBracket = pendingBody(head, complete, BRACKET_BLOCK_OPENER);
	if (pendingBracket && !containsTableStart(pendingBracket)) {
		return { type: "latexBlock", raw: source, text: pendingBracket, pending: true };
	}
	const pendingDollar = pendingBody(head, complete, DOLLAR_BLOCK_OPENER);
	if (pendingDollar && looksLikePendingDollarMath(pendingDollar) && !containsTableStart(pendingDollar)) {
		return { type: "latexBlock", raw: source, text: pendingDollar, pending: true };
	}
	return undefined;
}

const BLOCK_OPENER_LINE = /^ {0,3}(?:\$\$|\\\[)/;

/**
 * Where the current paragraph is interrupted by display math: the first line, after the first, that starts a math
 * block. marked calls this with everything after the first character of the rest of the source, once per block.
 * Only the lines of the current paragraph are walked (a blank line ends it), and only an opener that does start
 * a block is a stop: cutting at one that does not would split a paragraph line by line, and every piece would
 * make marked match its setext-heading rule against the whole rest of the source.
 */
export function blockLatexStart(source: string): number | undefined {
	let lineStart = source.indexOf("\n") + 1;
	while (lineStart > 0 && lineStart < source.length) {
		const next = source.indexOf("\n", lineStart);
		const line = source.slice(lineStart, next < 0 ? source.length : next);
		if (line.trim() === "") {
			return undefined;
		}
		if (BLOCK_OPENER_LINE.test(line) && tokenizeBlockLatex(source.slice(lineStart))) {
			return lineStart;
		}
		lineStart = next < 0 ? 0 : next + 1;
	}
	return undefined;
}

export const LATEX_MARKDOWN_EXTENSIONS: readonly TokenizerExtension[] = [
	{
		name: "latexBlock",
		level: "block",
		start: blockLatexStart,
		tokenizer: tokenizeBlockLatex,
	},
	{
		name: "latex",
		level: "inline",
		// One scan that stops at the first opener: three separate indexOf calls each read to the end of the source
		// when their opener is absent, and marked calls this once per text token.
		start(source) {
			return /\$|\\[([]/.exec(source)?.index;
		},
		tokenizer: tokenizeInlineLatex,
	},
];
