// Parses the rendered screen the 3D easter eggs dissolve into cells with resolved colors.

import { indexedColor, visibleWidth } from "@nycode/tui";
import { valueAt } from "../value-at.ts";
import { mix, type Rgb, toRgb } from "./color.ts";

export interface ScreenCell {
	text: string;
	/** 1 or 2 for a grapheme, 0 for the second column of a wide grapheme. */
	width: number;
	fg: Rgb;
	/** Undefined when the cell uses the terminal's default background. */
	bg: Rgb | undefined;
	/** Seconds until the cell turns into braille dust. */
	delay: number;
	/** Number of braille dots the glyph turns into. */
	ink: number;
	seed: number;
}

/** Braille dots a glyph turns into, a rough measure of how much ink it has. */
export function glyphInk(text: string, seed: number): number {
	if (text.trim() === "") return 0;
	if (/^[.,:;'`\-_·]$/.test(text)) return 2;
	if (/^[\u2500-\u257f]$/.test(text)) return 3;
	return 4 + Math.floor(seed * 3);
}

const segmenter = new Intl.Segmenter();

/** Parse rendered lines into cells with resolved colors. Other escape sequences (OSC, APC, cursor) are skipped. */
export function parseScreen(
	lines: readonly string[],
	width: number,
	foreground: Rgb,
	background: Rgb,
): Array<Array<ScreenCell>> {
	const palette = (index: number): Rgb => toRgb(indexedColor(index));
	return lines.map((line) => {
		const cells: ScreenCell[] = [];
		let fg: Rgb | undefined;
		let bg: Rgb | undefined;
		let dim = false;
		let inverse = false;
		const applySgr = (params: string) => {
			const codes = params === "" ? ["0"] : params.split(";");
			for (let i = 0; i < codes.length; i++) {
				const parts = valueAt(codes, i)
					.split(":")
					.map((part) => Number.parseInt(part, 10));
				const code = parts[0] ?? 0;
				if (code === 38 || code === 48) {
					// Extended color, either as `38;5;n` / `38;2;r;g;b` or colon sub-parameters.
					let args: number[];
					if (parts.length > 1) {
						args = parts.slice(1).filter((part) => !Number.isNaN(part));
						// `38:2::r:g:b` has an empty color space id, dropped above.
					} else {
						const kind = Number.parseInt(codes[i + 1] ?? "", 10);
						const count = kind === 5 ? 2 : kind === 2 ? 4 : 1;
						args = codes.slice(i + 1, i + 1 + count).map((part) => Number.parseInt(part, 10));
						i += count;
					}
					let color: Rgb | undefined;
					if (args[0] === 5 && args[1] !== undefined) color = palette(args[1]);
					else if (args[0] === 2 && args.length >= 4)
						color = [valueAt(args, 1), valueAt(args, 2), valueAt(args, 3)];
					if (color) {
						if (code === 38) fg = color;
						else bg = color;
					}
				} else if (code === 0) {
					fg = undefined;
					bg = undefined;
					dim = false;
					inverse = false;
				} else if (code === 2) dim = true;
				else if (code === 22) dim = false;
				else if (code === 7) inverse = true;
				else if (code === 27) inverse = false;
				else if (code >= 30 && code <= 37) fg = palette(code - 30);
				else if (code >= 90 && code <= 97) fg = palette(code - 90 + 8);
				else if (code === 39) fg = undefined;
				else if (code >= 40 && code <= 47) bg = palette(code - 40);
				else if (code >= 100 && code <= 107) bg = palette(code - 100 + 8);
				else if (code === 49) bg = undefined;
			}
		};
		const pushText = (text: string) => {
			for (const { segment } of segmenter.segment(text)) {
				const glyphWidth = visibleWidth(segment);
				if (glyphWidth === 0 || cells.length + glyphWidth > width) continue;
				let cellFg = fg ?? foreground;
				let cellBg = bg;
				if (inverse) {
					cellFg = bg ?? background;
					cellBg = fg ?? foreground;
				}
				if (dim) cellFg = mix(cellFg, cellBg ?? background, 0.4);
				const cell = { text: segment, width: glyphWidth, fg: cellFg, bg: cellBg, delay: 0, ink: 0, seed: 0 };
				cells.push(cell);
				if (glyphWidth === 2) cells.push({ ...cell, text: "", width: 0 });
			}
		};
		let i = 0;
		while (i < line.length) {
			const sequenceStart = line.indexOf("\x1b", i);
			if (sequenceStart === -1) {
				pushText(line.slice(i));
				break;
			}
			if (sequenceStart > i) pushText(line.slice(i, sequenceStart));
			const kind = line[sequenceStart + 1];
			if (kind === "[") {
				let end = sequenceStart + 2;
				while (end < line.length && (line.charCodeAt(end) < 0x40 || line.charCodeAt(end) > 0x7e)) end++;
				if (line[end] === "m") applySgr(line.slice(sequenceStart + 2, end));
				i = end + 1;
			} else if (kind === "]" || kind === "_" || kind === "P" || kind === "^") {
				// String sequences end at BEL or ST (ESC \).
				const bell = line.indexOf("\x07", sequenceStart + 2);
				const st = line.indexOf("\x1b\\", sequenceStart + 2);
				if (bell === -1 && st === -1) break;
				i = bell !== -1 && (st === -1 || bell < st) ? bell + 1 : st + 2;
			} else {
				i = sequenceStart + 2;
			}
		}
		return cells;
	});
}
