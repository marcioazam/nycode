import * as Diff from "diff";
import { sanitizeDiffDisplayText } from "../../../../text/ansi.ts";
import { theme } from "../../theme/instance/theme-instance.ts";

/**
 * Parse diff line to extract prefix, line number, and content.
 * Format: "+123 content" or "-123 content" or " 123 content" or "     ..."
 */
function parseDiffLine(line: string): { prefix: string; lineNum: string; content: string } | null {
	// `(\s*\d*)\s` backtracks on a long run of spaces. Scan the line once.
	// charAt is "" past the end, which is neither a space nor a digit.
	const prefix = line.charAt(0);
	if (prefix !== "+" && prefix !== "-" && !isDiffSpace(prefix)) return null;
	let index = 1;
	const numberStart = index;
	while (isDiffSpace(line.charAt(index))) index++;
	const digitsStart = index;
	while (line.charAt(index) >= "0" && line.charAt(index) <= "9" && index < line.length) index++;
	if (isDiffSpace(line.charAt(index))) {
		return { prefix, lineNum: line.slice(numberStart, index), content: line.slice(index + 1) };
	}
	// No digits: the last whitespace of the run is the separator, and the earlier ones are the line number.
	if (digitsStart > numberStart && index === digitsStart) {
		return { prefix, lineNum: line.slice(numberStart, digitsStart - 1), content: line.slice(digitsStart) };
	}
	return null;
}

function isDiffSpace(character: string): boolean {
	return (
		character === " " ||
		character === "\t" ||
		character === "\n" ||
		character === "\r" ||
		character === "\f" ||
		character === "\v"
	);
}

/**
 * Sanitize untrusted diff text (ANSI, bidi controls, C0/C1, invisible tags) and replace tabs with spaces.
 */
function sanitizeDiffLine(text: string): string {
	return sanitizeDiffDisplayText(text).replace(/\t/g, "   ");
}

/**
 * Compute word-level diff and render with inverse on changed parts.
 * Separates common indentation before diffing so a leading insertion cannot consume it.
 */
function renderIntraLineDiff(oldContent: string, newContent: string): { removedLine: string; addedLine: string } {
	let commonIndentLength = 0;
	while (
		commonIndentLength < oldContent.length &&
		oldContent[commonIndentLength] === newContent[commonIndentLength] &&
		/\s/.test(oldContent.charAt(commonIndentLength))
	) {
		commonIndentLength++;
	}

	const commonIndent = oldContent.slice(0, commonIndentLength);
	const wordDiff = Diff.diffWords(oldContent.slice(commonIndentLength), newContent.slice(commonIndentLength));
	let removedLine = commonIndent;
	let addedLine = commonIndent;
	let isFirstRemoved = true;
	let isFirstAdded = true;

	for (const part of wordDiff) {
		if (part.removed) {
			let value = part.value;
			// Strip leading whitespace from the first removed part
			if (isFirstRemoved) {
				const leadingWs = value.match(/^(\s*)/)?.[1] || "";
				value = value.slice(leadingWs.length);
				removedLine += leadingWs;
				isFirstRemoved = false;
			}
			if (value) {
				removedLine += theme.inverse(value);
			}
		} else if (part.added) {
			let value = part.value;
			// Strip leading whitespace from the first added part
			if (isFirstAdded) {
				const leadingWs = value.match(/^(\s*)/)?.[1] || "";
				value = value.slice(leadingWs.length);
				addedLine += leadingWs;
				isFirstAdded = false;
			}
			if (value) {
				addedLine += theme.inverse(value);
			}
		} else {
			removedLine += part.value;
			addedLine += part.value;
		}
	}

	return { removedLine, addedLine };
}

export interface RenderDiffOptions {
	/** File path (unused, kept for API compatibility). Callers pass a possibly missing path as is. */
	filePath?: string | undefined;
}

/**
 * Render a diff string with colored lines and intra-line change highlighting.
 * - Context lines: dim/gray
 * - Removed lines: red, with inverse on changed tokens
 * - Added lines: green, with inverse on changed tokens
 */
export function renderDiff(diffText: string, _options: RenderDiffOptions = {}): string {
	const lines = diffText.split("\n").map((line) => ({ line, parsed: parseDiffLine(line) }));
	const result: string[] = [];

	// `lines[i]` is undefined past the end, which ends each loop.
	let i = 0;
	for (let entry = lines[i]; entry !== undefined; entry = lines[i]) {
		const { line, parsed } = entry;

		if (!parsed) {
			result.push(theme.fg("toolDiffContext", sanitizeDiffLine(line)));
			i++;
			continue;
		}

		if (parsed.prefix === "-") {
			// Collect consecutive removed lines, then the added lines right after them
			const removedLines: { lineNum: string; content: string }[] = [];
			for (let next = lines[i]; next?.parsed?.prefix === "-"; next = lines[++i]) removedLines.push(next.parsed);
			const addedLines: { lineNum: string; content: string }[] = [];
			for (let next = lines[i]; next?.parsed?.prefix === "+"; next = lines[++i]) addedLines.push(next.parsed);

			// Only do intra-line diffing when there's exactly one removed and one added line
			// (indicating a single line modification). Otherwise, show lines as-is.
			const [removed, ...moreRemoved] = removedLines;
			const [added, ...moreAdded] = addedLines;
			if (removed && added && moreRemoved.length === 0 && moreAdded.length === 0) {
				const { removedLine, addedLine } = renderIntraLineDiff(
					sanitizeDiffLine(removed.content),
					sanitizeDiffLine(added.content),
				);

				result.push(theme.fg("toolDiffRemoved", `-${removed.lineNum} ${removedLine}`));
				result.push(theme.fg("toolDiffAdded", `+${added.lineNum} ${addedLine}`));
			} else {
				// Show all removed lines first, then all added lines
				for (const removedEntry of removedLines) {
					result.push(
						theme.fg("toolDiffRemoved", `-${removedEntry.lineNum} ${sanitizeDiffLine(removedEntry.content)}`),
					);
				}
				for (const addedEntry of addedLines) {
					result.push(theme.fg("toolDiffAdded", `+${addedEntry.lineNum} ${sanitizeDiffLine(addedEntry.content)}`));
				}
			}
		} else if (parsed.prefix === "+") {
			// Standalone added line
			result.push(theme.fg("toolDiffAdded", `+${parsed.lineNum} ${sanitizeDiffLine(parsed.content)}`));
			i++;
		} else {
			// Context line
			result.push(theme.fg("toolDiffContext", ` ${parsed.lineNum} ${sanitizeDiffLine(parsed.content)}`));
			i++;
		}
	}

	return result.join("\n");
}
