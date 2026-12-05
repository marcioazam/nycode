import { visibleWidth } from "../../ansi-text/ansi-text.ts";
import { wordWrapLine } from "./word-wrap-line.ts";

/** One wrapped row of a logical line: `length` code units starting at `startCol`. */
export interface VisualLine {
	logicalLine: number;
	startCol: number;
	length: number;
}

/** One row as render draws it; `cursorPos` is the cursor offset inside `text` when `hasCursor`. */
export interface LayoutLine {
	text: string;
	hasCursor: boolean;
	cursorPos?: number;
}

/** Marker-aware grapheme segmentation of one logical line. */
export type SegmentLine = (line: string) => Intl.SegmentData[];

/**
 * Build a mapping from visual lines to logical positions.
 * Returns an array where each element represents a visual line with:
 * - logicalLine: index into the editor lines
 * - startCol: starting column in the logical line
 * - length: length of this visual line segment
 */
export function buildVisualLineMap(lines: readonly string[], width: number, segmentLine: SegmentLine): VisualLine[] {
	const visualLines: VisualLine[] = [];

	for (const [i, line] of lines.entries()) {
		if (line.length === 0) {
			// Empty line still takes one visual line
			visualLines.push({ logicalLine: i, startCol: 0, length: 0 });
		} else if (visibleWidth(line) <= width) {
			visualLines.push({ logicalLine: i, startCol: 0, length: line.length });
		} else {
			// Line needs wrapping - use word-aware wrapping
			for (const chunk of wordWrapLine(line, width, segmentLine(line))) {
				visualLines.push({ logicalLine: i, startCol: chunk.startIndex, length: chunk.endIndex - chunk.startIndex });
			}
		}
	}

	return visualLines;
}

/** True when visual line `index` is the last row of its logical line. */
export function isLastRowOfLine(visualLines: readonly VisualLine[], index: number): boolean {
	return index === visualLines.length - 1 || visualLines[index + 1]?.logicalLine !== visualLines[index]?.logicalLine;
}

/**
 * Find the visual line index that contains the given logical position.
 */
export function findVisualLineAt(visualLines: readonly VisualLine[], line: number, col: number): number {
	for (const [i, vl] of visualLines.entries()) {
		if (vl.logicalLine !== line) continue;
		const offset = col - vl.startCol;
		// Cursor is in this segment if it's within range. For the last
		// segment of a logical line, cursor can be at length (end position)
		if (offset >= 0 && (offset < vl.length || (isLastRowOfLine(visualLines, i) && offset === vl.length))) {
			return i;
		}
	}
	return visualLines.length - 1;
}

/** Wrap every logical line to `width` and mark the row holding the cursor. */
export function layoutText(
	lines: readonly string[],
	cursorLine: number,
	cursorCol: number,
	width: number,
	segmentLine: SegmentLine,
): LayoutLine[] {
	if (lines.length === 0 || (lines.length === 1 && lines[0] === "")) {
		// Empty editor
		return [{ text: "", hasCursor: true, cursorPos: 0 }];
	}

	const layoutLines: LayoutLine[] = [];
	for (const [i, line] of lines.entries()) {
		const isCurrentLine = i === cursorLine;

		if (visibleWidth(line) <= width) {
			// Line fits in one layout line
			layoutLines.push(
				isCurrentLine ? { text: line, hasCursor: true, cursorPos: cursorCol } : { text: line, hasCursor: false },
			);
			continue;
		}

		// Line needs wrapping - use word-aware wrapping
		const chunks = wordWrapLine(line, width, segmentLine(line));
		for (const [chunkIndex, chunk] of chunks.entries()) {
			// Last chunk: the cursor belongs here if >= startIndex. Other chunks: if in [startIndex, endIndex),
			// clamped to the text length in case the cursor sits in trimmed whitespace.
			const hasCursorInChunk =
				isCurrentLine &&
				cursorCol >= chunk.startIndex &&
				(chunkIndex === chunks.length - 1 || cursorCol < chunk.endIndex);
			if (hasCursorInChunk) {
				const offset = cursorCol - chunk.startIndex;
				const cursorPos = chunkIndex === chunks.length - 1 ? offset : Math.min(offset, chunk.text.length);
				layoutLines.push({ text: chunk.text, hasCursor: true, cursorPos });
			} else {
				layoutLines.push({ text: chunk.text, hasCursor: false });
			}
		}
	}

	return layoutLines;
}
