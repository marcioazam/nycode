import assert from "node:assert";
import { afterEach, describe, it } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { resetCapabilitiesCache, setCapabilities } from "../../src/image/terminal-image.ts";
import { Markdown } from "../../src/markdown/markdown.ts";
import type { MarkdownTheme } from "../../src/markdown/markdown-types.ts";
import { defaultMarkdownTheme } from "../test-themes.ts";
import { chalk, stripAnsi } from "./support/markdown-test-support.ts";

describe("Markdown component", () => {
	// Capabilities are process-global: never leak one test's setCapabilities into the next.
	afterEach(() => resetCapabilitiesCache());

	describe("Transforms", () => {
		it("caches transformed Markdown by source and available width", () => {
			const calls: Array<{ source: string; availableWidth: number }> = [];
			const markdown = new Markdown("source", 2, 0, defaultMarkdownTheme, undefined, {
				transform: (source, availableWidth) => {
					calls.push({ source, availableWidth });
					return `${source} ${availableWidth}`;
				},
			});

			assert.deepStrictEqual(
				markdown.render(80).map((line) => stripAnsi(line).trim()),
				["source 76"],
			);
			markdown.render(80);
			assert.deepStrictEqual(
				markdown.render(60).map((line) => stripAnsi(line).trim()),
				["source 56"],
			);
			assert.deepStrictEqual(calls, [
				{ source: "source", availableWidth: 76 },
				{ source: "source", availableWidth: 56 },
			]);

			markdown.setText("updated");
			assert.deepStrictEqual(
				markdown.render(60).map((line) => stripAnsi(line).trim()),
				["updated 56"],
			);
			assert.deepStrictEqual(calls.at(-1), { source: "updated", availableWidth: 56 });

			markdown.invalidate();
			markdown.render(60);
			assert.deepStrictEqual(calls.at(-1), { source: "updated", availableWidth: 56 });
			assert.strictEqual(calls.length, 4);
		});
	});

	describe("Block reuse", () => {
		afterEach(() => resetCapabilitiesCache());

		function countingTheme(calls: string[]): MarkdownTheme {
			return {
				...defaultMarkdownTheme,
				highlightCode: (code, lang) => {
					calls.push(`${lang}:${code}`);
					return code.split("\n").map((line) => chalk.green(line));
				},
			};
		}

		it("highlights a code block once across streamed text and resizes, and again after invalidate", () => {
			const calls: string[] = [];
			const markdown = new Markdown("```ts\nx\n```", 0, 0, countingTheme(calls));
			markdown.render(80);
			markdown.setText("```ts\nx\n```\n\nafter");
			markdown.render(40);
			assert.deepStrictEqual(calls, ["ts:x"]);
			markdown.invalidate();
			markdown.render(40);
			assert.deepStrictEqual(calls, ["ts:x", "ts:x"]);
		});

		it("holds rendered blocks weakly, so a full garbage collection releases them", async () => {
			setFlagsFromString("--expose-gc");
			const gc = runInNewContext("gc") as () => void;
			const calls: string[] = [];
			const markdown = new Markdown("```ts\nx\n```", 0, 0, countingTheme(calls));
			markdown.render(80);
			// A WeakRef keeps its target alive until the current job ends.
			await new Promise((resolve) => setImmediate(resolve));
			gc();
			markdown.render(40);
			assert.deepStrictEqual(calls, ["ts:x", "ts:x"]);
		});

		it("renders a block again when the block after it changes its spacing", () => {
			const markdown = new Markdown("# Title", 0, 0, defaultMarkdownTheme);
			markdown.render(80);
			markdown.setText("# Title\nfoo");
			assert.deepStrictEqual(
				markdown.render(80).map((line) => stripAnsi(line).trim()),
				["Title", "", "foo"],
			);
		});

		it("follows changed reference link definitions", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: false });
			const markdown = new Markdown("[a][x]\n\n[x]: https://one.example", 0, 0, defaultMarkdownTheme);
			markdown.render(80);
			markdown.setText("[a][x]\n\n[x]: https://two.example");
			const rendered = stripAnsi(markdown.render(80).join("\n"));
			assert.ok(rendered.split(/[\s()]+/).some((part) => part === "https://two.example"));
		});
	});

	describe("Images", () => {
		it("keeps hard breaks after an inline image as separate rows", () => {
			setCapabilities({ images: "kitty", trueColor: false, hyperlinks: false });
			const image = "\x1b_Ga=T,f=100,q=2,c=20,r=3,C=1;AAAA\x1b\\";
			// Terminal sequences enter only through `transform` (extension transformers): Markdown strips them from its source.
			const transformed = `\`${image}\`  \n\` \`  \n\` \`\n\n- one`;
			const markdown = new Markdown("source", 0, 0, defaultMarkdownTheme, undefined, {
				transform: () => transformed,
			});
			const lines = markdown.render(80);
			assert.ok(lines.every((line) => !line.includes("\n")));
			assert.ok(lines[0]?.includes(image));
			assert.deepStrictEqual(
				lines.slice(1).map((line) => stripAnsi(line).trim()),
				["", "", "", "- one"],
			);
		});
	});

	describe("Combined features", () => {
		it("should render lists and tables together", () => {
			const markdown = new Markdown(
				`# Test Document

- Item 1
  - Nested item
- Item 2

| Col1 | Col2 |
| --- | --- |
| A | B |`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));

			// Check heading
			assert.ok(plainLines.some((line) => line.includes("Test Document")));
			// Check list
			assert.ok(plainLines.some((line) => line.includes("- Item 1")));
			assert.ok(plainLines.some((line) => line.includes("    - Nested item")));
			// Check table
			assert.ok(plainLines.some((line) => line.includes("Col1")));
			assert.ok(plainLines.some((line) => line.includes("│")));
		});
	});

	describe("Backslash escapes", () => {
		it("should normalize escaped punctuation by default", () => {
			const markdown = new Markdown(String.raw`"\"`, 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, [`""`]);
		});

		it("should preserve source backslash escapes when configured", () => {
			const markdown = new Markdown(String.raw`"\"`, 0, 0, defaultMarkdownTheme, undefined, {
				preserveBackslashEscapes: true,
			});

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, [String.raw`"\"`]);
		});
	});

	describe("HTML-like tags in text", () => {
		it("should render content with HTML-like tags as text", () => {
			// When the model emits something like <thinking>content</thinking> in regular text,
			// marked might treat it as HTML and hide the content
			const markdown = new Markdown(
				"This is text with <thinking>hidden content</thinking> that should be visible",
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join(" ");

			// The content inside the tags should be visible
			assert.ok(
				joinedPlain.includes("hidden content") || joinedPlain.includes("<thinking>"),
				"Should render HTML-like tags or their content as text, not hide them",
			);
		});

		it("should render HTML tags in code blocks correctly", () => {
			const markdown = new Markdown("```html\n<div>Some HTML</div>\n```", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join("\n");

			// HTML in code blocks should be visible
			assert.ok(
				joinedPlain.includes("<div>") && joinedPlain.includes("</div>"),
				"Should render HTML in code blocks",
			);
		});
	});

	describe("HTML comments", () => {
		// Regression tests for https://github.com/earendil-works/pi/issues/11710
		function renderPlain(text: string): string[] {
			return new Markdown(text, 0, 0, defaultMarkdownTheme).render(60).map((line) => stripAnsi(line).trimEnd());
		}

		it("hides block and inline comments without extra spacing", () => {
			assert.deepStrictEqual(
				renderPlain(
					"## [1.0.0]\n\n<!-- release-notes:start -->\nFixed a bug.\n\nSee <!-- todo: link --> the docs.",
				),
				renderPlain("## [1.0.0]\n\nFixed a bug.\n\nSee the docs."),
			);
		});

		it("drops one blank line around comment-only blocks", () => {
			assert.deepStrictEqual(
				renderPlain(
					"<!-- start -->\n\n## [1.0.0]\n\n<!-- a -->\n\n- item\n\n<!-- b -->\n\n## [0.9.0]\n\n<!-- end -->",
				),
				renderPlain("## [1.0.0]\n\n- item\n\n## [0.9.0]"),
			);
		});

		it("hides multi-line and unclosed comments", () => {
			assert.deepStrictEqual(renderPlain("<!--\nmulti\nline\n-->\ntext"), renderPlain("text"));
			assert.deepStrictEqual(renderPlain("text\n\n<!-- streaming"), renderPlain("text"));
		});

		it("hides comments in blockquotes and list items", () => {
			assert.deepStrictEqual(
				renderPlain("> q\n>\n> <!-- c -->\n>\n> r\n\n- a\n\n  <!-- c -->\n\n  b\n- <!-- c --> item"),
				renderPlain("> q\n>\n> r\n\n- a\n\n  b\n- item"),
			);
		});

		it("keeps other HTML and the text after a comment in a block", () => {
			assert.deepStrictEqual(renderPlain("with <tag> markers"), ["with <tag> markers"]);
			assert.deepStrictEqual(renderPlain("<!-- c --> trailing text"), ["trailing text"]);
			assert.deepStrictEqual(renderPlain("<div>\n<!-- c -->a</div>"), ["<div>", "a</div>"]);
		});
	});

	describe("Streaming code fences", () => {
		it("stabilizes partial closing fence rendering", () => {
			const cases = [
				{
					input: "```ts\nconst x = 1;\n``",
					expected: ["```ts", "  const x = 1;", "```"],
				},
				{
					input: "```md\nnot a closing fence:\n``\n```",
					expected: ["```md", "  not a closing fence:", "  ``", "```"],
				},
				{
					input: "```ts\n``",
					expected: ["```ts", "", "```"],
				},
				{
					input: "````\n```",
					expected: ["```", "", "```"],
				},
				{
					input: "~~~~~\n~~~~",
					expected: ["```", "", "```"],
				},
				{
					input: "```md\nnot a closing fence:\n``\n```\n\nafter",
					expected: ["```md", "  not a closing fence:", "  ``", "```", "", "after"],
				},
			];

			for (const { input, expected } of cases) {
				const markdown = new Markdown(input, 0, 0, defaultMarkdownTheme);
				const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

				assert.deepStrictEqual(lines, expected);
			}

			const partial = new Markdown("```ts\nconst x = 1;\n``", 0, 0, defaultMarkdownTheme);
			const complete = new Markdown("```ts\nconst x = 1;\n```", 0, 0, defaultMarkdownTheme);

			assert.strictEqual(partial.render(80).length, complete.render(80).length);
		});
	});
});
