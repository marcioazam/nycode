// Public entry point for terminal text: cell width, escape sequences, OSC 8 links, wrapping, truncation and slicing.

export {
	extractAnsiCode,
	normalizeTerminalOutput,
	replaceControlCharacters,
	stripTerminalSequences,
} from "./ansi-sequences.ts";
export { applyBackgroundToLine, getActiveBackgroundAnsi } from "./ansi-style-tracker.ts";
export { extractSegments, getGraphemeCellRange, sliceByColumn, sliceWithWidth } from "./column-slicing.ts";
export {
	autocompleteBoundaryRegex,
	autocompleteSeparatorRegex,
	cjkBreakRegex,
	cjkPunctuationRegex,
	isPunctuationChar,
	isWhitespaceChar,
	PUNCTUATION_REGEX,
} from "./measure/character-classes.ts";
export { visibleWidth } from "./measure/display-width.ts";
export { getGraphemeSegmenter, getWordSegmenter } from "./measure/grapheme-segmentation.ts";
export { getOsc8LinkAtColumn } from "./osc8-hyperlinks.ts";
export { truncateToWidth } from "./truncate-to-width.ts";
export { flattenLines, wrapTextWithAnsi } from "./word-wrap.ts";
