// Audit 27: escape injection in OSC 8 links and window titles, masked secrets, and paste-marker bookkeeping.
import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../../src/editor/editor.ts";
import { hyperlink, isSafeHyperlinkTarget } from "../../src/image/terminal-image.ts";
import { Input } from "../../src/line-editing/input.ts";
import { sanitizeTitle } from "../../src/terminal/terminal.ts";
import type { TUI } from "../../src/tui/tui.ts";
import { defaultEditorTheme } from "../test-themes.ts";

const stubTui = { requestRender() {}, terminal: { columns: 80, rows: 24 } } as unknown as TUI;
const bigPaste = (first: string): string =>
	`\x1b[200~${[first, ...Array.from({ length: 11 }, (_, i) => `line-${i}`)].join("\n")}\x1b[201~`;

describe("hyperlink targets", () => {
	it("links http, https, file and mailto targets", () => {
		assert.strictEqual(hyperlink("x", "https://a.example/p"), "\x1b]8;;https://a.example/p\x1b\\x\x1b]8;;\x1b\\");
		assert.ok(isSafeHyperlinkTarget("file:///tmp/a.txt"));
		assert.ok(isSafeHyperlinkTarget("mailto:a@example.com"));
	});

	it("shows plain text for control characters, other schemes, targets without a scheme and oversized targets", () => {
		// A host opener (xdg-open, open, rundll32) reads a bare path as a local file and `-x` as an option.
		assert.ok(!isSafeHyperlinkTarget("docs/readme.md"));
		assert.strictEqual(hyperlink("x", "docs/readme.md"), "x");
		assert.strictEqual(hyperlink("x", "https://a.example/\x1b]0;pwned\x07"), "x");
		assert.strictEqual(hyperlink("x", "https://a.example/\x07"), "x");
		assert.strictEqual(hyperlink("x", "javascript:alert(1)"), "x");
		assert.strictEqual(hyperlink("x", "vscode://command/x"), "x");
		assert.strictEqual(hyperlink("x", `https://a.example/${"a".repeat(9000)}`), "x");
		assert.strictEqual(hyperlink("x", ""), "x");
	});
});

describe("window title", () => {
	it("drops control, bidi and zero-width characters and caps the length", () => {
		assert.strictEqual(sanitizeTitle("a\x1b]0;b\x07c"), "a ]0;b c");
		assert.strictEqual(sanitizeTitle("safe\u202Egnp.exe\u200B\uFEFF"), "safegnp.exe");
		assert.strictEqual([...sanitizeTitle("é".repeat(300))].length, 240);
	});
});

describe("masked input", () => {
	it("renders one mask character per grapheme and keeps the value", () => {
		const input = new Input();
		input.mask = "*";
		for (const ch of "sk-🔑ab") input.handleInput(ch);
		const line = input.render(40)[0] ?? "";
		assert.ok(!line.includes("sk-"), line);
		assert.ok(line.includes("******"), line);
		assert.strictEqual(input.getValue(), "sk-🔑ab");
	});
});

describe("editor paste markers", () => {
	it("submits the raw text with markers next to the expanded text", () => {
		const editor = new Editor(stubTui, defaultEditorTheme);
		let submitted: [string, string | undefined] | undefined;
		editor.onSubmit = (text, raw) => {
			submitted = [text, raw];
		};
		editor.handleInput(bigPaste("!rm -rf ~"));
		editor.handleInput("\r");
		assert.ok(submitted);
		assert.ok(submitted[0].startsWith("!rm -rf ~"));
		assert.match(submitted[1] ?? "", /^\[paste #1 \+12 lines\]$/);
	});
});
