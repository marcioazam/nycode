// Grapheme and word segmentation, with a fast path for runs of standalone code units.

// segmenters (shared instance)
export const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * Get the shared grapheme segmenter instance.
 */
export function getGraphemeSegmenter(): Intl.Segmenter {
	return graphemeSegmenter;
}

/**
 * Get the shared word segmenter instance.
 */
export function getWordSegmenter(): Intl.Segmenter {
	return wordSegmenter;
}

/**
 * Whether a UTF-16 unit always forms a grapheme cluster on its own: printable ASCII, Latin,
 * punctuation, arrows, box drawing, symbols, kana, CJK ideographs and fullwidth forms. These ranges
 * hold no combining marks, joiners, variation selectors, Hangul jamo or surrogates, so no Unicode
 * grapheme rule can join two of them.
 */
function isStandaloneGraphemeUnit(code: number): boolean {
	if (code >= 0x20 && code <= 0x7e) return true;
	if (code >= 0xa0 && code <= 0x2ff) return code !== 0xad;
	if (code >= 0x2010 && code <= 0x2bff) {
		// Line and bidi controls, invisible operators and combining marks for symbols.
		return (
			!(code >= 0x2028 && code <= 0x202e) &&
			!(code >= 0x2060 && code <= 0x206f) &&
			!(code >= 0x20d0 && code <= 0x20ff)
		);
	}
	return (
		(code >= 0x3040 && code <= 0x3096) ||
		(code >= 0x30a0 && code <= 0x30ff) ||
		(code >= 0x4e00 && code <= 0x9fff) ||
		(code >= 0xff01 && code <= 0xff60)
	);
}

function isStandaloneGraphemeRun(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (!isStandaloneGraphemeUnit(text.charCodeAt(i))) return false;
	}
	return true;
}

/**
 * Segment a run that contains complex units. A standalone unit whose neighbours are standalone too
 * is its own cluster, since no grapheme rule joins two standalone units. Only the stretches between
 * such units go through Intl.Segmenter; cutting there is safe because both cut edges are boundaries.
 */
function* segmentGraphemes(text: string): Generator<string> {
	const standalone = (index: number) =>
		index < 0 || index >= text.length || isStandaloneGraphemeUnit(text.charCodeAt(index));
	let complexStart = -1;
	for (let i = 0; i < text.length; i++) {
		if (standalone(i) && standalone(i - 1) && standalone(i + 1)) {
			if (complexStart >= 0) {
				for (const { segment } of graphemeSegmenter.segment(text.slice(complexStart, i))) yield segment;
				complexStart = -1;
			}
			yield text[i]!;
		} else if (complexStart < 0) {
			complexStart = i;
		}
	}
	if (complexStart >= 0) {
		for (const { segment } of graphemeSegmenter.segment(text.slice(complexStart))) yield segment;
	}
}

/**
 * Grapheme clusters of a text run without ANSI codes. Standalone units are split per character:
 * Intl.Segmenter costs about 15x more than the slicing it serves, which made one non-ASCII
 * character slow down every row of a fullscreen frame.
 */
export function graphemesOf(text: string): Iterable<string> {
	return isStandaloneGraphemeRun(text) ? text : segmentGraphemes(text);
}

export function* graphemeSegments(text: string): Generator<string> {
	for (const { segment } of graphemeSegmenter.segment(text)) yield segment;
}
