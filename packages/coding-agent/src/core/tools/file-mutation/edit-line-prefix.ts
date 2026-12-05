/**
 * Line-number prefixes a model may copy into an edit's oldText from a numbered listing, such as `cat -n` output
 * (`     12\tcode`) or `12→code` and `12|code` views (ZCode audit finding 24, `NYCODE_EDIT_MATCHERS=1`).
 * The read tool emits no line numbers, so this only helps with text copied from such listings.
 */

import { type Edit, fuzzyFindText, normalizeToLF } from "./edit-diff.ts";

/** Lines of a text that all carry a line-number prefix with the same separator. */
interface PrefixedLines {
	numbers: number[];
	/** The lines without their prefixes. */
	lines: string[];
	/** The text's trailing line break, kept as it is. */
	trailing: string;
}

/**
 * `edits` where each oldText that matches only without line-number prefixes loses them, and its newText too when
 * every line of it carries one. An oldText qualifies only when every line has a prefix with one separator and the
 * numbers are consecutive, so text that merely starts with digits stays as it is.
 */
export function stripLineNumberPrefixes(normalizedContent: string, edits: Edit[]): Edit[] {
	return edits.map((edit) => {
		const oldText = normalizeToLF(edit.oldText);
		if (fuzzyFindText(normalizedContent, oldText).found) return edit;
		const prefixedOld = parsePrefixedLines(oldText);
		if (!prefixedOld || !areConsecutive(prefixedOld.numbers)) return edit;
		const strippedOld = joinLines(prefixedOld);
		if (!fuzzyFindText(normalizedContent, strippedOld).found) return edit;
		const prefixedNew = parsePrefixedLines(normalizeToLF(edit.newText));
		return { oldText: strippedOld, newText: prefixedNew ? joinLines(prefixedNew) : edit.newText };
	});
}

function areConsecutive(numbers: number[]): boolean {
	const first = numbers.at(0);
	return first !== undefined && numbers.every((value, index) => value === first + index);
}

const LINE_NUMBER_PREFIX = /^ *(\d+)(\t|→|\|)/;

/** The lines of `text` without their prefixes, or undefined unless every line has one with the same separator. */
function parsePrefixedLines(text: string): PrefixedLines | undefined {
	const trailing = text.endsWith("\n") ? "\n" : "";
	const body = trailing ? text.slice(0, -1) : text;
	if (body.length === 0) return undefined;
	const numbers: number[] = [];
	const lines: string[] = [];
	let separator: string | undefined;
	for (const line of body.split("\n")) {
		const match = LINE_NUMBER_PREFIX.exec(line);
		if (!match || (separator !== undefined && match[2] !== separator)) return undefined;
		separator = match[2];
		numbers.push(Number(match[1]));
		lines.push(line.slice(match[0].length));
	}
	return { numbers, lines, trailing };
}

function joinLines(prefixed: PrefixedLines): string {
	return prefixed.lines.join("\n") + prefixed.trailing;
}
