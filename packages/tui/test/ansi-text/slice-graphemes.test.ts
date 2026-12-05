import assert from "node:assert";
import { describe, it } from "node:test";
import { getGraphemeCellRange, getOsc8LinkAtColumn, sliceWithWidth } from "../../src/ansi-text/ansi-text.ts";

// #9549: slicing splits standalone characters without Intl.Segmenter; clusters must stay intact.
describe("grapheme slicing", () => {
	it("slices box drawing, arrows and CJK by cell", () => {
		const line = "│ a → 中文 ✓ │";
		assert.deepStrictEqual(sliceWithWidth(line, 0, 6, true), { text: "│ a → ", width: 6 });
		assert.deepStrictEqual(sliceWithWidth(line, 6, 4, true), { text: "中文", width: 4 });
		assert.deepStrictEqual(sliceWithWidth(line, 7, 3, true), { text: "文", width: 2 });
		assert.deepStrictEqual(getGraphemeCellRange(line, 7), { start: 6, end: 8 });
	});

	it("keeps clusters that join standalone characters", () => {
		// A ZWJ joins the heart to the preceding emoji; the combining accent joins its base letter.
		const family = "x👨\u200d❤y";
		assert.strictEqual(sliceWithWidth(family, 1, 2, true).text, "👨\u200d❤");
		const accented = "→e\u0301→";
		assert.deepStrictEqual(sliceWithWidth(accented, 1, 1, true), { text: "e\u0301", width: 1 });
		assert.deepStrictEqual(getGraphemeCellRange(accented, 2), { start: 2, end: 3 });
	});
});

describe("getOsc8LinkAtColumn", () => {
	it("returns the link under a column, counting wide graphemes and tabs by their cells", () => {
		const line = `日\t\x1b]8;;https://a.example\x1b\\ab\x1b]8;;\x1b\\ \x1b]8;id=1;https://b.example\x07c\x1b]8;;\x07`;
		// Columns: 日 0-1, tab 2-4, "ab" 5-6 (link a), space 7, "c" 8 (link b).
		assert.strictEqual(getOsc8LinkAtColumn(line, 1), undefined);
		assert.strictEqual(getOsc8LinkAtColumn(line, 4), undefined);
		assert.strictEqual(getOsc8LinkAtColumn(line, 5), "https://a.example");
		assert.strictEqual(getOsc8LinkAtColumn(line, 6), "https://a.example");
		assert.strictEqual(getOsc8LinkAtColumn(line, 7), undefined);
		assert.strictEqual(getOsc8LinkAtColumn(line, 8), "https://b.example");
		assert.strictEqual(getOsc8LinkAtColumn(line, 9), undefined);
	});
});
