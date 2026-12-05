import { describe, expect, it } from "vitest";
import { exceedsHighlightLimits, highlight } from "../../src/syntax-highlight/syntax-highlight.ts";

// Audit 38: huge code or very long lines are shown uncolored instead of stalling highlight.js.
describe("syntax highlight limits", () => {
	it("flags a long line, too many lines and too many characters", () => {
		expect(exceedsHighlightLimits("const a = 1;\nconst b = 2;")).toBe(false);
		expect(exceedsHighlightLimits(`a\n${"x".repeat(5000)}\nb`)).toBe(true);
		expect(exceedsHighlightLimits("x".repeat(5000))).toBe(true);
		expect(exceedsHighlightLimits("a\n".repeat(10_001))).toBe(true);
		expect(exceedsHighlightLimits(`${"y".repeat(100)}\n`.repeat(6000))).toBe(true);
	});

	it("returns oversized code unchanged and quickly", () => {
		const minified = `var a=${"1+".repeat(100_000)}1;`;
		const start = performance.now();
		expect(highlight(minified, { language: "javascript" })).toBe(minified);
		expect(performance.now() - start).toBeLessThan(200);
	});
});
