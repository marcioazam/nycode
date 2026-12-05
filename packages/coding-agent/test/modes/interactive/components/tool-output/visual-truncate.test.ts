import { describe, expect, it } from "vitest";
import {
	truncateToVisualLines,
	VisualLinePreview,
} from "../../../../../src/modes/interactive/components/tool-output/visual-truncate.ts";

const text = "one\ntwo\nthree\nfour";

describe("truncateToVisualLines", () => {
	it("keeps the last or the first lines and counts the rest", () => {
		expect(truncateToVisualLines(text, 2, 20).visualLines.map((line) => line.trim())).toEqual(["three", "four"]);
		expect(truncateToVisualLines(text, 2, 20, 0, "start").visualLines.map((line) => line.trim())).toEqual([
			"one",
			"two",
		]);
		expect(truncateToVisualLines(text, 2, 20).skippedCount).toBe(2);
	});

	it("counts wrapped visual lines, not logical ones", () => {
		const result = truncateToVisualLines("x".repeat(30), 2, 10);
		expect(result.visualLines).toHaveLength(2);
		expect(result.skippedCount).toBe(1);
	});

	// slice(-0) is slice(0): a limit of 0 used to show every line while counting them all as skipped.
	it("shows nothing and skips everything when the limit is 0", () => {
		expect(truncateToVisualLines(text, 0, 20)).toEqual({ visualLines: [], skippedCount: 4 });
	});

	it("returns nothing for empty text", () => {
		expect(truncateToVisualLines("", 3, 20)).toEqual({ visualLines: [], skippedCount: 0 });
	});
});

describe("VisualLinePreview", () => {
	it("puts the hint before kept end lines and after kept start lines", () => {
		const formatHint = (hidden: number) => `... ${hidden} more`;
		const end = new VisualLinePreview({ text, maxVisualLines: 1, keep: "end", formatHint }).render(20);
		expect(end.map((line) => line.trim())).toEqual(["... 3 more", "four"]);
		const start = new VisualLinePreview({ text, maxVisualLines: 1, keep: "start", formatHint }).render(20);
		expect(start.map((line) => line.trim())).toEqual(["one", "... 3 more"]);
	});
});
