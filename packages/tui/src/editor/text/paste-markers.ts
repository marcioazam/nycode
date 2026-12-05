/** Regex matching paste markers like `[paste #1 +123 lines]` or `[paste #2 1234 chars]`. */
const PASTE_MARKER_REGEX = /\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]/g;

/** Non-global version for single-segment testing. */
const PASTE_MARKER_SINGLE = /^\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]$/;

/** Check if a segment is a paste marker (i.e. was merged by segmentWithMarkers). */
export function isPasteMarker(segment: string): boolean {
	return segment.length >= 10 && PASTE_MARKER_SINGLE.test(segment);
}

/** Id of a segment that is a whole paste marker, or undefined. */
export function pasteMarkerId(segment: string): number | undefined {
	const match = PASTE_MARKER_SINGLE.exec(segment);
	return match ? Number(match[1]) : undefined;
}

/**
 * A segmenter that wraps Intl.Segmenter and merges graphemes that fall
 * within paste markers into single atomic segments.  This makes cursor
 * movement, deletion, word-wrap, etc. treat paste markers as single units.
 *
 * Only markers whose numeric ID exists in `validIds` (a set of ids or the paste registry) are merged.
 */
export function segmentWithMarkers(
	text: string,
	baseSegmenter: Intl.Segmenter,
	validIds: Pick<ReadonlySet<number>, "size" | "has">,
): Iterable<Intl.SegmentData> {
	// Fast path: no paste markers in the text or no valid IDs.
	if (validIds.size === 0 || !text.includes("[paste #")) {
		return baseSegmenter.segment(text);
	}

	// Find all marker spans with valid IDs.
	const markers: Array<{ start: number; end: number }> = [];
	for (const m of text.matchAll(PASTE_MARKER_REGEX)) {
		if (!validIds.has(Number(m[1]))) continue;
		markers.push({ start: m.index, end: m.index + m[0].length });
	}
	if (markers.length === 0) {
		return baseSegmenter.segment(text);
	}

	// Build merged segment list.
	const result: Intl.SegmentData[] = [];
	let markerIdx = 0;
	let marker = markers[0];

	for (const seg of baseSegmenter.segment(text)) {
		// Skip past markers that are entirely before this segment.
		while (marker && marker.end <= seg.index) {
			markerIdx++;
			marker = markers[markerIdx];
		}

		if (marker && seg.index >= marker.start) {
			// This segment falls inside a marker: the first one emits the merged segment, the rest are skipped.
			if (seg.index === marker.start) {
				result.push({ segment: text.slice(marker.start, marker.end), index: marker.start, input: text });
			}
		} else {
			result.push(seg);
		}
	}

	return result;
}

/** Replace every marker whose id is registered with its paste content, in one pass. */
export function expandPasteMarkers(text: string, pastes: ReadonlyMap<number, string>): string {
	if (pastes.size === 0 || !text.includes("[paste #")) {
		return text;
	}
	return text.replace(PASTE_MARKER_REGEX, (fullMatch, idGroup: string) => pastes.get(Number(idGroup)) ?? fullMatch);
}

/** True when any line still holds a marker with this id. */
export function hasPasteMarker(lines: readonly string[], id: number): boolean {
	return lines.some(
		(line) => line.includes("[paste #") && [...line.matchAll(PASTE_MARKER_REGEX)].some((m) => Number(m[1]) === id),
	);
}

/** Rewrite markers whose id is in `shifted` to id - 1, leaving lookalikes with other ids untouched. */
export function renumberPasteMarkers(text: string, shifted: ReadonlySet<number>): string {
	return text.replace(PASTE_MARKER_REGEX, (fullMatch, idGroup: string, suffixGroup: string | undefined) => {
		const id = Number(idGroup);
		return shifted.has(id) ? `[paste #${id - 1}${suffixGroup ?? ""}]` : fullMatch;
	});
}
