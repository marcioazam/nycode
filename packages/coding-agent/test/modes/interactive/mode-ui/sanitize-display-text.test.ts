import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	sanitizeDisplayLine,
	sanitizeDisplayLines,
} from "../../../../src/modes/interactive/mode-ui/display-text/sanitize-display-text.ts";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

describe("sanitizeDisplayLine", () => {
	it("removes an OSC 52 clipboard write", () => {
		expect(sanitizeDisplayLine("a\u001b]52;c;ZXZpbA==\u0007b")).toBe("ab");
	});

	it("removes CSI sequences and turns the remaining control characters, newlines included, into one space", () => {
		expect(sanitizeDisplayLine("\u001b[31mred\u001b[0m\r\nnext\tcell")).toBe("red next cell");
	});

	it("leaves plain text alone", () => {
		expect(sanitizeDisplayLine("src/app.ts: 12 errors")).toBe("src/app.ts: 12 errors");
	});

	it("never returns a control character", () => {
		fc.assert(fc.property(fc.string({ unit: "binary" }), (text) => !CONTROL.test(sanitizeDisplayLine(text))));
	});
});

describe("sanitizeDisplayLines", () => {
	it("keeps line breaks and sanitizes every line", () => {
		expect(sanitizeDisplayLines("one\u001b]0;title\u0007\ntwo\u0001x")).toBe("one\ntwo x");
	});

	it("leaves no control character besides the line break", () => {
		fc.assert(
			fc.property(
				fc.string({ unit: "binary" }),
				(text) => !CONTROL.test(sanitizeDisplayLines(text).replaceAll("\n", "")),
			),
		);
	});
});
