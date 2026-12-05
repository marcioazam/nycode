import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stripAnsi } from "../../src/text/ansi.ts";
import { isSafePromptPath, sanitizeBinaryOutput, stripInvisibleChars } from "../../src/text/sanitize-invisible.ts";

describe("text sanitizer properties", () => {
	it("sanitizeBinaryOutput is idempotent and leaves no removable control character", () => {
		fc.assert(
			fc.property(fc.string({ unit: "binary" }), (text) => {
				const once = sanitizeBinaryOutput(text);
				expect(sanitizeBinaryOutput(once)).toBe(once);
				expect(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFF9-\uFFFB]/.test(once)).toBe(false);
			}),
		);
	});

	it("a path accepted by isSafePromptPath survives stripping unchanged and holds no control character", () => {
		fc.assert(
			fc.property(fc.string({ unit: "binary" }), (path) => {
				if (!isSafePromptPath(path)) return;
				expect(stripInvisibleChars(path)).toBe(path);
				expect(/[<>\x00-\x1F\x7F-\x9F\u2028\u2029]/.test(path)).toBe(false);
			}),
		);
	});

	// Not idempotent by design: "\x1b[\x1b[31m31m" strips to a new escape, so only the bounds are asserted.
	it("stripAnsi never grows its input", () => {
		fc.assert(
			fc.property(fc.string({ unit: "binary" }), (text) => {
				expect(stripAnsi(text).length).toBeLessThanOrEqual(text.length);
			}),
		);
	});
});
