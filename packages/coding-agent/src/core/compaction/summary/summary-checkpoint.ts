/**
 * Safe extraction of the checkpoint from a summarization response (ZCode audit finding 11).
 *
 * Problem: models sometimes open with a preamble ("Sure, here is the summary:") or wrap the
 * checkpoint in `<analysis>`/`<summary>` tags. Persisting the raw text stores that noise in every
 * later context. The prompts ask for a fixed Markdown format, so text before the first expected
 * heading is not part of the checkpoint.
 *
 * Extraction uses only slicing (no `String.replace` with a dynamic replacement string), so `$'`,
 * `$&` and `$$` inside summaries are kept literally.
 */

const SUMMARY_OPEN = "<summary>";
const SUMMARY_CLOSE = "</summary>";

/**
 * Return the checkpoint part of `rawText`: the body of a `<summary>` block when present (an
 * unclosed block runs to the end), else the text from the first `headings` match at a line start,
 * else the trimmed text. Never returns an empty string for non-empty input.
 */
export function extractSummaryCheckpoint(rawText: string, headings: readonly string[]): string {
	const trimmed = rawText.trim();
	const open = trimmed.indexOf(SUMMARY_OPEN);
	if (open >= 0) {
		const bodyStart = open + SUMMARY_OPEN.length;
		const close = trimmed.indexOf(SUMMARY_CLOSE, bodyStart);
		const body = (close >= 0 ? trimmed.slice(bodyStart, close) : trimmed.slice(bodyStart)).trim();
		if (body.length > 0) return body;
	}
	const headingStart = firstHeadingIndex(trimmed, headings);
	return headingStart > 0 ? trimmed.slice(headingStart) : trimmed;
}

/** Index of the first line that starts with one of `headings`, or -1. */
function firstHeadingIndex(text: string, headings: readonly string[]): number {
	let best = -1;
	for (const heading of headings) {
		const index = text.startsWith(heading) ? 0 : text.indexOf(`\n${heading}`);
		if (index < 0) continue;
		const start = index === 0 && text.startsWith(heading) ? 0 : index + 1;
		if (best < 0 || start < best) best = start;
	}
	return best;
}

/** Headings that open the history and update checkpoints. */
export const HISTORY_CHECKPOINT_HEADINGS = ["## Goal"] as const;
/** Heading that opens the split-turn prefix checkpoint. */
export const TURN_PREFIX_CHECKPOINT_HEADINGS = ["## Original Request"] as const;
