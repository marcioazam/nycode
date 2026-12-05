import assert from "node:assert";
import { afterEach, describe, it } from "node:test";
import { resetCapabilitiesCache, setCapabilities } from "../../../src/image/terminal-image.ts";
import { Markdown } from "../../../src/markdown/markdown.ts";
import { defaultMarkdownTheme } from "../../test-themes.ts";
import { stripAnsi } from "../support/markdown-test-support.ts";

describe("Markdown component", () => {
	// Capabilities are process-global: never leak one test's setCapabilities into the next.
	afterEach(() => resetCapabilitiesCache());

	describe("Links", () => {
		afterEach(() => {
			resetCapabilitiesCache();
		});

		it("should stop bare URLs at CJK punctuation and preserve the following text", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			for (const punctuation of "。，；：！？、“”‘’（）【】《》「」『』…—·・〈〉［］｛｝．｡｢｣､･") {
				for (const url of ["https://example.com", "https://example.com/中文?q=搜索#片段", "www.example.com"]) {
					const source = `${url}${punctuation}后面的中文`;
					const output = new Markdown(source, 0, 0, defaultMarkdownTheme).render(160).join("");
					const href = url.startsWith("www.") ? `http://${url}` : url;
					assert.ok(output.includes(`\x1b]8;;${href}\x1b\\`), source);
					assert.ok(stripAnsi(output).includes(`\x1b]8;;\x1b\\${punctuation}后面的中文`), source);
					assert.strictEqual(stripAnsi(output.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "")).trimEnd(), source);
				}
			}
		});

		it("should preserve Chinese characters without punctuation in bare URLs", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			for (const url of [
				"https://example.com紧接着中文",
				"https://example.com/中文?q=搜索#片段",
				"https://example.com/テストー한글",
			]) {
				const output = new Markdown(url, 0, 0, defaultMarkdownTheme).render(160).join("");
				assert.ok(output.includes(`\x1b]8;;${url}\x1b\\`));
			}
		});

		it("should preserve CJK punctuation in explicit links and angle autolinks", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const url = "https://example.com/中文，路径·テスト・한글…—。";
			for (const source of [`[文档](${url})`, `<${url}>`]) {
				const output = new Markdown(source, 0, 0, defaultMarkdownTheme).render(160).join("");
				assert.ok(output.includes(`\x1b]8;;${url}\x1b\\`), source);
			}
		});

		it("should preserve English punctuation trimming before Chinese punctuation", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const source = "https://example.com.，后面的中文";
			const output = new Markdown(source, 0, 0, defaultMarkdownTheme).render(160).join("");
			assert.ok(output.includes("\x1b]8;;https://example.com\x1b\\"));
			assert.ok(stripAnsi(output).includes("\x1b]8;;\x1b\\.，后面的中文"));
		});

		it("should not hyperlink a bare URL that runs into a very long line", () => {
			// A bare URL ends only at whitespace, so it can swallow a long base64 line. Wrapping re-opens
			// a hyperlink on every line with the full URL, which made the output quadratic in its length.
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const url = `https://example.com/path,data:${"x".repeat(20_000)}`;
			const output = new Markdown(url, 0, 0, defaultMarkdownTheme).render(80).join("");
			assert.ok(!output.includes("\x1b]8;"));
			assert.ok(output.length < 3 * url.length);
			assert.strictEqual(stripAnsi(output).replace(/\s/g, ""), url);
		});

		it("should not duplicate URL for autolinked emails", () => {
			// Hyperlinks capability does not affect the mailto: display check.
			setCapabilities({ images: null, trueColor: false, hyperlinks: false });
			const markdown = new Markdown("Contact user@example.com for help", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join(" ");

			// Should contain the email once, not duplicated with mailto:
			assert.ok(joinedPlain.includes("user@example.com"), "Should contain email");
			assert.ok(!joinedPlain.includes("mailto:"), "Should not show mailto: prefix for autolinked emails");
		});

		it("should not duplicate URL for bare URLs", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: false });
			const markdown = new Markdown("Visit https://example.com for more", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join(" ");

			// URL should appear only once
			const urlCount = (joinedPlain.match(/https:\/\/example\.com/g) || []).length;
			assert.strictEqual(urlCount, 1, "URL should appear exactly once");
		});

		it("should show URL in parentheses when hyperlinks are not supported", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: false });
			const markdown = new Markdown("[click here](https://example.com)", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join(" ");

			assert.ok(joinedPlain.includes("click here"), "Should contain link text");
			assert.ok(joinedPlain.includes("(https://example.com)"), "Should show URL in parentheses");
		});

		it("should show mailto URL in parentheses when hyperlinks are not supported", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: false });
			const markdown = new Markdown("[Email me](mailto:test@example.com)", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const plainLines = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
			const joinedPlain = plainLines.join(" ");

			assert.ok(joinedPlain.includes("Email me"), "Should contain link text");
			assert.ok(joinedPlain.includes("(mailto:test@example.com)"), "Should show mailto URL in parentheses");
		});

		it("should emit OSC 8 hyperlink sequence when terminal supports hyperlinks", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const markdown = new Markdown("[click here](https://example.com)", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const joined = lines.join("");

			// OSC 8 open: ESC ] 8 ; ; <url> ESC \
			assert.ok(joined.includes("\x1b]8;;https://example.com\x1b\\"), "Should contain OSC 8 open sequence");
			// OSC 8 close: ESC ] 8 ; ; ESC \
			assert.ok(joined.includes("\x1b]8;;\x1b\\"), "Should contain OSC 8 close sequence");
			// Visible text is present
			const plainLines = lines.map((line) => line.replace(/\x1b[^a-zA-Z]*[a-zA-Z]|\x1b\].*?\x1b\\/g, ""));
			assert.ok(plainLines.join("").includes("click here"), "Should contain link text");
			// URL is NOT printed inline as plain text
			const rawPlain = lines.map((line) =>
				line.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "").replace(/\x1b\[[0-9;]*m/g, ""),
			);
			assert.ok(!rawPlain.join("").includes("(https://example.com)"), "URL should not appear inline in parentheses");
		});

		it("should use OSC 8 for mailto links when terminal supports hyperlinks", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const markdown = new Markdown("[Email me](mailto:test@example.com)", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const joined = lines.join("");

			assert.ok(
				joined.includes("\x1b]8;;mailto:test@example.com\x1b\\"),
				"Should contain OSC 8 open with mailto URL",
			);
			assert.ok(joined.includes("\x1b]8;;\x1b\\"), "Should contain OSC 8 close sequence");
		});

		it("should use OSC 8 for bare URLs when terminal supports hyperlinks", () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const markdown = new Markdown("Visit https://example.com for more", 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80);
			const joined = lines.join("");

			assert.ok(joined.includes("\x1b]8;;https://example.com\x1b\\"), "Should contain OSC 8 hyperlink");
			// URL should not also appear as raw parenthetical text
			const rawPlain = lines.map((line) =>
				line.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "").replace(/\x1b\[[0-9;]*m/g, ""),
			);
			assert.ok(!rawPlain.join("").includes("(https://example.com)"), "URL should not appear twice");
		});

		// A target the terminal may not open (no http, https, file or mailto scheme) gets no OSC 8 link, so the text
		// alone would hide where the link goes: it shows the same "text (target)" as a terminal without hyperlinks.
		describe("targets refused for OSC 8", () => {
			const refused: ReadonlyArray<readonly [source: string, text: string, href: string]> = [
				["[the docs](docs/a.md)", "the docs", "docs/a.md"],
				["[section](#usage)", "section", "#usage"],
				["[x](/etc/hosts)", "x", "/etc/hosts"],
				["[x](javascript:alert(1))", "x", "javascript:alert(1)"],
				["[x](<-rf>)", "x", "-rf"],
			];

			for (const hyperlinks of [true, false]) {
				for (const [source, text, href] of refused) {
					it(`shows "${text} (${href})" without an OSC 8 link (hyperlinks ${hyperlinks})`, () => {
						setCapabilities({ images: null, trueColor: false, hyperlinks });
						const lines = new Markdown(source, 0, 0, defaultMarkdownTheme).render(80);
						assert.strictEqual(stripAnsi(lines.join("\n")).trimEnd(), `${text} (${href})`);
						assert.ok(!lines.join("").includes("\x1b]8;"), JSON.stringify(lines));
					});
				}
			}

			it("prints no target when the link text is the target", () => {
				setCapabilities({ images: null, trueColor: false, hyperlinks: true });
				const lines = new Markdown("[docs/a.md](docs/a.md)", 0, 0, defaultMarkdownTheme).render(80);
				assert.strictEqual(stripAnsi(lines.join("\n")).trimEnd(), "docs/a.md");
			});

			it("links an allowed target without printing it, next to a refused one", () => {
				setCapabilities({ images: null, trueColor: false, hyperlinks: true });
				const lines = new Markdown(
					"[a](https://example.com/a) [f](file:///tmp/f) [b](docs/b.md)",
					0,
					0,
					defaultMarkdownTheme,
				).render(80);
				const joined = lines.join("");
				assert.ok(joined.includes("\x1b]8;;https://example.com/a\x1b\\"), "https opens an OSC 8 link");
				assert.ok(joined.includes("\x1b]8;;file:///tmp/f\x1b\\"), "file opens an OSC 8 link");
				assert.strictEqual(
					joined.split("\x1b]8;;\x1b\\").length - 1,
					2,
					"one close per link, none for the refused one",
				);
				assert.strictEqual(
					stripAnsi(joined)
						.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "")
						.trimEnd(),
					"a f b (docs/b.md)",
				);
			});

			// The printed target is source text like any other: the sanitizer removes terminal sequences before parsing.
			for (const hyperlinks of [true, false]) {
				it(`prints the target without control characters (hyperlinks ${hyperlinks})`, () => {
					setCapabilities({ images: null, trueColor: false, hyperlinks });
					const source = "[a](docs/\x1b]52;c;QQ==\x07x\x1b[2Jy)";
					const output = new Markdown(source, 0, 0, defaultMarkdownTheme).render(80).join("\n");
					const plain = stripAnsi(output);
					assert.doesNotMatch(plain, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/, JSON.stringify(output));
					assert.ok(!plain.includes("QQ=="), "OSC payload must be dropped");
					assert.ok(plain.includes("(docs/xy)"), JSON.stringify(plain));
				});
			}
		});
	});
});
