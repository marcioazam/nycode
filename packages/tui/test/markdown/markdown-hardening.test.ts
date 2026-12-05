import assert from "node:assert";
import { afterEach, describe, it } from "node:test";
import { Markdown, resetCapabilitiesCache, setCapabilities, visibleWidth } from "../../src/index.ts";
import { blockLatexStart, DISPLAY_MATH_LIMIT, tokenizeBlockLatex } from "../../src/markdown/latex-tokenizer.ts";
import { parseMarkdown } from "../../src/markdown/markdown-parser.ts";
import { defaultMarkdownTheme } from "../test-themes.ts";
import { stripAnsi } from "./support/markdown-test-support.ts";

const render = (source: string, width = 80, paddingX = 0) =>
	new Markdown(source, paddingX, 0, defaultMarkdownTheme).render(width);

describe("Markdown hardening", () => {
	afterEach(() => resetCapabilitiesCache());

	// Nesting recursion must stay inside the stack: past it the text renders as plain wrapped lines.
	it("renders absurdly deep nesting without throwing", () => {
		const depth = 5000;
		for (const source of [
			`${">".repeat(depth)}x`,
			`${"> ".repeat(depth)}x`,
			`${"- ".repeat(depth)}x`,
			`${"1. ".repeat(depth)}x`,
			`${"*a ".repeat(depth)}x`,
		]) {
			let lines: readonly string[] = [];
			assert.doesNotThrow(
				() => {
					lines = render(source);
				},
				source.slice(0, 8),
			);
			assert.ok(lines.length > 0 && lines.every((line) => visibleWidth(line) <= 80));
			assert.ok(stripAnsi(lines.join("")).includes("x"), source.slice(0, 8));
		}
	});

	it("never renders a line wider than the width, whatever the padding", () => {
		for (const width of [1, 2, 3, 4, 5]) {
			for (const paddingX of [0, 1, 2, 5]) {
				const lines = render("hi there", width, paddingX);
				assert.ok(
					lines.every((line) => visibleWidth(line) <= width),
					`width ${width} padding ${paddingX}: ${JSON.stringify(lines)}`,
				);
				assert.ok(stripAnsi(lines.join("")).includes("h"), `width ${width} padding ${paddingX}`);
			}
		}
	});

	describe("terminal control sequences in the source", () => {
		const SGR = /\x1b\[[0-9;]*m/g;
		const OSC8 = /\x1b\]8;;[^\x07\x1b]*\x1b\\/g;
		const sources: Record<string, string> = {
			text: "a \x1b]52;c;SGVsbG8=\x07 b \x1b[2J c \x9b2J d \x9d52;c;QQ==\x07",
			"code span": "`x\x1b]52;c;QQ==\x07y`",
			"code block": "```\n\x1b[2J\x1b]0;title\x07\n```",
			"code language": "```js\x1b]0;title\x07\ncode\n```",
			link: "[a](https://example.com/\x1b]52;c;QQ==\x07x)",
			autolink: "<https://example.com/\x1b[2J>",
			"bare url": "https://example.com/\x1b]52;c;QQ==\x07 after",
			heading: "# title \x1b]52;c;QQ==\x07",
			table: "| a |\n|---|\n| \x1b]52;c;QQ==\x07 |",
			blockquote: "> quote \x1b[2J",
			"link title": '[a](https://example.com "t\x1b]52;c;QQ==\x07")',
		};

		for (const hyperlinks of [false, true]) {
			for (const [name, source] of Object.entries(sources)) {
				it(`${name} reaches the output without control characters (hyperlinks ${hyperlinks})`, () => {
					setCapabilities({ images: null, trueColor: false, hyperlinks });
					const output = render(source).join("\n").replace(SGR, "").replace(OSC8, "");
					assert.doesNotMatch(output, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/, JSON.stringify(output));
					assert.ok(!output.includes("SGVsbG8="), "OSC payload must be dropped, not shown");
				});
			}
		}

		it("keeps tabs and newlines", () => {
			assert.deepStrictEqual(
				render("a\tb\n\nc").map((line) => stripAnsi(line).trimEnd()),
				["a   b", "", "c"],
			);
		});

		it("scans a long run of unterminated sequences in one pass", () => {
			for (const unit of ["\x1b]", "\x1b_", "\x1bP", "\x1b[", "\x1b"]) {
				assert.doesNotThrow(() => render(`${unit.repeat(300_000)}text`), JSON.stringify(unit));
			}
		});
	});

	// An unclosed "$$" at a block start used to scan, and swallow, the whole rest of the document.
	it("bounds how far an unclosed $$ looks for math", () => {
		const source = `$$\n${"a".repeat(10_000)} =\n\n# Heading`;
		const lines = render(source).map((line) => stripAnsi(line).trimEnd());
		assert.ok(lines.includes("Heading"), JSON.stringify(lines.slice(-3)));
	});

	it("renders a pending $$ that holds math right away", () => {
		const lines = render("$$\nx = 1\n\n# Heading").map((line) => stripAnsi(line).trimEnd());
		assert.deepStrictEqual(lines, ["$$", "x = 1", "", "# Heading"]);
	});

	// The block start of the math extension cut paragraphs at their second character when it began a delimiter.
	it("keeps a paragraph whole when an inline delimiter follows its first character", () => {
		for (const source of ["a$$b$$ c", "x\\[y\\] z", "a\\(b\\) c"]) {
			assert.strictEqual(render(source).length, 1, JSON.stringify(render(source)));
		}
	});

	describe("work is linear in the source length", () => {
		/** The longest single read of a string, in characters, by `indexOf` or a regular expression during `run`. */
		function longestRead(run: () => void): number {
			const exec = RegExp.prototype.exec;
			const indexOf = String.prototype.indexOf;
			let longest = 0;
			RegExp.prototype.exec = function (this: RegExp, input: string): RegExpExecArray | null {
				longest = Math.max(longest, input.length);
				return exec.call(this, input);
			};
			String.prototype.indexOf = function (this: string, search: string, from?: number): number {
				const result = indexOf.call(this, search, from);
				longest = Math.max(longest, (result >= 0 ? result : this.length) - (from ?? 0));
				return result;
			};
			try {
				run();
			} finally {
				RegExp.prototype.exec = exec;
				String.prototype.indexOf = indexOf;
			}
			return longest;
		}

		// The lexer asks the math extension at every opener of the source, so one ask must not read the rest of it.
		for (const [name, unit] of [
			["$$ lines", "$$\n"],
			["blank-separated \\[ openers", "\\[\n\n"],
			["$$ openers with no closing line", "$$ x\n\n"],
		] as const) {
			it(`one ask reads a bounded window: ${name}`, () => {
				const source = unit.repeat(20_000);
				assert.ok(source.length > 4 * DISPLAY_MATH_LIMIT);
				assert.ok(longestRead(() => tokenizeBlockLatex(source)) <= DISPLAY_MATH_LIMIT, "tokenizer");
			});
		}

		it("the block start stops at the end of the paragraph", () => {
			const source = "\\[\n\n".repeat(20_000);
			assert.ok(longestRead(() => blockLatexStart(source.slice(1))) <= 8);
		});

		// Cutting a paragraph at every opener line made marked match its setext-heading rule against the whole rest of
		// the source once per line.
		it("does not cut a paragraph of openers that start no math block", () => {
			assert.strictEqual(parseMarkdown("$$\n".repeat(20_000)).length, 1);
		});

		it("still cuts a paragraph where a math block starts", () => {
			assert.deepStrictEqual(
				parseMarkdown("text\n$$\nx = 1\n$$\nmore").map((token) => token.type),
				["paragraph", "latexBlock", "paragraph"],
			);
		});

		it("recognizes display math up to the window and plain text beyond it", () => {
			const closed = (length: number) => `$$\n${"x + ".repeat(length / 4)}1\n$$`;
			assert.strictEqual(tokenizeBlockLatex(closed(DISPLAY_MATH_LIMIT - 100))?.type, "latexBlock");
			assert.strictEqual(tokenizeBlockLatex(closed(DISPLAY_MATH_LIMIT + 100)), undefined);
		});
	});
});
