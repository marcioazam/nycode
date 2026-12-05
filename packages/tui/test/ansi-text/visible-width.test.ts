import assert from "node:assert";
import { describe, it } from "node:test";
import fc from "fast-check";
import {
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "../../src/ansi-text/ansi-text.ts";

describe("visibleWidth", () => {
	it("measures styled ASCII without counting escape sequences", () => {
		assert.strictEqual(visibleWidth("\x1b[38;5;4mhello\x1b[39m world"), 11);
		assert.strictEqual(visibleWidth("\x1b]8;;https://example.com\x07link\x1b]8;;\x07"), 4);
		assert.strictEqual(visibleWidth("\x1b]133;A\x1b\\prompt"), 6);
		assert.strictEqual(visibleWidth("\x1b_nycode:c\x07cursor"), 6);
	});

	it("counts tabs as three columns in styled text", () => {
		assert.strictEqual(visibleWidth("\x1b[1ma\tb\x1b[22m"), 5);
	});

	it("measures styled non-ASCII text", () => {
		assert.strictEqual(visibleWidth("\x1b[31m日本\x1b[39m ok"), 7);
		assert.strictEqual(visibleWidth("\x1b[31m─→\x1b[39m"), 2);
	});

	it("treats unterminated escape sequences as zero-width control characters", () => {
		assert.strictEqual(visibleWidth("\x1b[31"), 3);
		assert.strictEqual(visibleWidth("a\x1b"), 1);
	});

	// U09F-001: a terminal ends an OSC or APC string at any ESC, so the CSI and the text after it are not part of it.
	it("does not let an OSC or APC string interrupted by another escape swallow the text after it", () => {
		assert.strictEqual(stripTerminalSequences("\x1b]0;t\x1b[31mred\x07"), "]0;tred\x07");
		assert.strictEqual(stripTerminalSequences("\x1b_a\x1b[1mbold\x1b\\"), "_abold\\");
		assert.ok(visibleWidth("\x1b]8;;https://x\x1b[31mred\x07") >= 3);
		// A string terminated by ST still counts as one zero-width sequence.
		assert.strictEqual(visibleWidth("\x1b]0;title\x1b\\red"), 3);
	});

	// U09F-008: a stray ESC kept by the strip joined the text after a removed sequence into a new escape sequence.
	it("drops a stray ESC instead of joining it with the text after a removed sequence", () => {
		assert.strictEqual(stripTerminalSequences("\x1b\x1b[0m[2J"), "[2J");
		assert.strictEqual(stripTerminalSequences("\x1b[\x1b]0;title\x07a"), "[a");
		assert.strictEqual(stripTerminalSequences("a\x1b"), "a");
	});

	it("treats CSI sequences across the full ECMA-48 final-byte range as zero-width", () => {
		assert.strictEqual(visibleWidth("\x1b[1Ahello\x1b[s"), 5);
		assert.strictEqual(visibleWidth("\x1b[?25l\x1b[2 qhi\x1b[?25h"), 2);
		assert.strictEqual(visibleWidth("\x1b[1A日本\x1b[s"), 4);
		assert.strictEqual(stripTerminalSequences("\x1b[1Ahello\x1b[s"), "hello");
	});
});

// Text built from fragments that stress the parsers: wide and combining graphemes, emoji, tabs, SGR, OSC 8 links,
// terminated and unterminated OSC/APC strings, and stray ESC bytes.
const FRAGMENTS = [
	"a",
	"Z",
	" ",
	"\t",
	"日",
	"🙂",
	"🇨🇳",
	"e\u0301",
	"\x1b[31m",
	"\x1b[1;4m",
	"\x1b[0m",
	"\x1b[38;2;1;2;3m",
	"\x1b]8;;https://x.example\x1b\\",
	"\x1b]8;;\x1b\\",
	"\x1b]0;title\x07",
	"\x1b_nycode:c\x07",
	"\x1b]",
	"\x1b_",
	"\x1b",
	"\x1b[",
];
const terminalText = fc.array(fc.constantFrom(...FRAGMENTS), { maxLength: 40 }).map((parts) => parts.join(""));
const RUNS = { numRuns: 500, seed: 9 };

describe("visible width properties", () => {
	it("stripping terminal sequences is idempotent and keeps the visible width", () => {
		fc.assert(
			fc.property(terminalText, (text) => {
				const stripped = stripTerminalSequences(text);
				assert.strictEqual(stripTerminalSequences(stripped), stripped);
				assert.strictEqual(visibleWidth(stripped), visibleWidth(text));
			}),
			RUNS,
		);
	});

	it("truncation never exceeds the requested width, whatever the ellipsis", () => {
		fc.assert(
			fc.property(terminalText, terminalText, fc.integer({ min: 1, max: 30 }), (text, ellipsis, width) => {
				assert.ok(visibleWidth(truncateToWidth(text, width)) <= width);
				assert.ok(visibleWidth(truncateToWidth(text, width, "…")) <= width);
				assert.ok(visibleWidth(truncateToWidth(text, width, ellipsis)) <= width, JSON.stringify(ellipsis));
			}),
			RUNS,
		);
	});

	// A grapheme wider than the width gets a line of its own, so wrapping is bounded from the widest fragment (tab, 3).
	it("wrapping never exceeds a width that fits every grapheme", () => {
		fc.assert(
			fc.property(terminalText, fc.integer({ min: 3, max: 30 }), (text, width) => {
				for (const line of wrapTextWithAnsi(text, width)) {
					assert.ok(visibleWidth(line) <= width, JSON.stringify(line));
				}
			}),
			RUNS,
		);
	});
});
