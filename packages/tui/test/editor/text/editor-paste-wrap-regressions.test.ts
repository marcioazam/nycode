import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Editor } from "../../../src/editor/editor.ts";
import { wordWrapLine } from "../../../src/editor/text/word-wrap-line.ts";
import type { TUI } from "../../../src/tui/tui.ts";
import { TuiMainScreen } from "../../../src/tui/tui-main-screen.ts";
import { defaultEditorTheme } from "../../test-themes.ts";
import { VirtualTerminal } from "../../virtual-terminal.ts";

class LegacyVirtualTerminal extends VirtualTerminal {
	override get kittyProtocolActive(): boolean {
		return false;
	}
}

function createTestTUI(cols = 80, rows = 24, kittyProtocolActive = true): TUI {
	const terminal = kittyProtocolActive ? new VirtualTerminal(cols, rows) : new LegacyVirtualTerminal(cols, rows);
	return new TuiMainScreen(terminal);
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
	const previous = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(overrides)) {
		previous.set(key, process.env[key]);
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
	try {
		fn();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	}
}

describe("Editor regressions (S06G2R0-001, S06G2R0-003, S06G2R0-004, s06-002)", () => {
	describe("S06G2R0-001: wordWrapLine oversized single grapheme at maxWidth 1", () => {
		it("terminates and emits a lone width-2 emoji as its own chunk at maxWidth 1", () => {
			const emoji = "\u{1F600}";
			const chunks = wordWrapLine(emoji, 1);
			assert.deepStrictEqual(chunks, [{ text: emoji, startIndex: 0, endIndex: emoji.length }]);
		});

		it("wraps ASCII and width-2 graphemes without recursing at maxWidth 1", () => {
			const emoji = "\u{1F600}";
			const chunks = wordWrapLine(`a${emoji}b`, 1);
			assert.deepStrictEqual(chunks, [
				{ text: "a", startIndex: 0, endIndex: 1 },
				{ text: emoji, startIndex: 1, endIndex: 1 + emoji.length },
				{ text: "b", startIndex: 1 + emoji.length, endIndex: 2 + emoji.length },
			]);

			const cjkChunks = wordWrapLine("中文", 1);
			assert.deepStrictEqual(cjkChunks, [
				{ text: "中", startIndex: 0, endIndex: 1 },
				{ text: "文", startIndex: 1, endIndex: 2 },
			]);
		});

		it("renders editor at width 2 and width 1 with wide graphemes without RangeError", () => {
			const emoji = "\u{1F600}";
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.setText(emoji);

			const rendered2 = editor.render(2);
			assert.ok(rendered2.some((line) => line.includes(emoji)));

			editor.setText(`a${emoji}b`);
			const rendered1 = editor.render(1);
			assert.ok(rendered1.some((line) => line.includes(emoji)));
		});
	});

	describe("S06G2R0-003: duplicated paste marker survives backspace of one copy", () => {
		it("preserves paste registry entry when deleting one copy of a duplicated marker", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (text) => {
				submitted = text;
			};

			const pasteContent = "x".repeat(1500);
			editor.handleInput(`\x1b[200~${pasteContent}\x1b[201~`);
			editor.handleInput("\x15"); // Ctrl+U kill line
			editor.handleInput("\x19"); // Ctrl+Y yank (copy 1)
			editor.handleInput("\x19"); // Ctrl+Y yank (copy 2)
			editor.handleInput("\x7f"); // Backspace deletes copy 2

			assert.strictEqual(editor.getText(), "[paste #1 1500 chars]");
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteContent);
		});

		it("does not renumber higher paste IDs while another copy of the deleted marker remains", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (text) => {
				submitted = text;
			};

			const pasteA = "a".repeat(1200);
			const pasteB = "b".repeat(1200);
			editor.handleInput(`\x1b[200~${pasteA}\x1b[201~`); // #1
			editor.handleInput("\x15"); // Ctrl+U
			editor.handleInput("\x19"); // Ctrl+Y (#1)
			editor.handleInput("\x19"); // Ctrl+Y (#1)
			editor.handleInput(`\x1b[200~${pasteB}\x1b[201~`); // #2
			// Move left over #2 so cursor is after the second copy of #1
			editor.handleInput("\x1b[D");
			editor.handleInput("\x7f"); // Delete second copy of #1

			assert.strictEqual(editor.getText(), "[paste #1 1200 chars][paste #2 1200 chars]");
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteA + pasteB);
		});

		it("cleans up registry and renumbers higher IDs once the last copy of a duplicated marker is deleted", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (text) => {
				submitted = text;
			};

			const pasteA = "a".repeat(1200);
			const pasteB = "b".repeat(1200);
			editor.handleInput(`\x1b[200~${pasteA}\x1b[201~`); // #1
			editor.handleInput("\x15");
			editor.handleInput("\x19");
			editor.handleInput("\x19");
			editor.handleInput(`\x1b[200~${pasteB}\x1b[201~`); // #2
			editor.handleInput("\x1b[D"); // Left over #2
			editor.handleInput("\x7f"); // Delete second copy of #1 -> #1 still exists
			editor.handleInput("\x7f"); // Delete last copy of #1 -> #2 renumbers to #1

			assert.strictEqual(editor.getText(), "[paste #1 1200 chars]");
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteB);
		});
	});

	describe("S06G2R0-004: expandPasteMarkers single-pass and non-corrupting renumbering", () => {
		it("does not re-expand lookalike marker text embedded inside an earlier paste", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (text) => {
				submitted = text;
			};

			const lookalike = "[paste #2 9 chars]";
			const paste1 = `${"A".repeat(600)}${lookalike}${"B".repeat(600)}`;
			const paste2 = "C".repeat(1200);

			editor.handleInput(`\x1b[200~${paste1}\x1b[201~`);
			editor.handleInput(`\x1b[200~${paste2}\x1b[201~`);

			assert.strictEqual(editor.getExpandedText(), paste1 + paste2);
			editor.handleInput("\r");
			assert.strictEqual(submitted, paste1 + paste2);
		});

		it("does not rewrite literal lookalike markers with unregistered IDs during backspace renumbering", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const paste1 = "a".repeat(1200);
			const paste2 = "b".repeat(1200);
			const lookalike = "[paste #99 +5 lines]";

			editor.handleInput(`\x1b[200~${paste1}\x1b[201~`); // #1
			editor.handleInput(`\x1b[200~${paste2}\x1b[201~`); // #2
			editor.handleInput(" ");
			for (const ch of lookalike) editor.handleInput(ch);

			// Move to start, right over #1, and backspace #1
			editor.handleInput("\x01");
			editor.handleInput("\x1b[C");
			editor.handleInput("\x7f");

			assert.strictEqual(editor.getText(), `[paste #1 1200 chars] ${lookalike}`);
		});
	});

	describe("s06-002: handlePaste control-byte filtering and gated CSI-u decoding", () => {
		it("strips DEL (0x7f) and C1 controls (0x80-0x9f) while keeping newlines and printable Unicode", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const payload = "a\x7fb\u0080c\u0085d\u009be\u009cf\u009dg\u009fh\ncafé 日本語 \u{1F600}";

			editor.handleInput(`\x1b[200~${payload}\x1b[201~`);

			const text = editor.getText();
			assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
			assert.strictEqual(text, "abcdefgh\ncafé 日本語 \u{1F600}");
		});

		it("does not decode CSI-u sequences into control bytes on terminals that do not re-encode paste", () => {
			withEnv({ TMUX: undefined, TERM: "xterm-256color" }, () => {
				const editor = new Editor(createTestTUI(80, 24, false), defaultEditorTheme);
				editor.handleInput("\x1b[200~before\x1b[106;5uafter\x1b[201~");

				const text = editor.getText();
				assert.strictEqual(text.includes("\n"), false);
				assert.doesNotMatch(text, /[\u0000-\u001f\u007f-\u009f]/);
				assert.strictEqual(text, "before[106;5uafter");
			});
		});

		it("still decodes CSI-u control sequences in tmux sessions when Kitty protocol is inactive", () => {
			withEnv({ TMUX: "/tmp/tmux-1000/default,1234,0", TERM: "tmux-256color" }, () => {
				const editor = new Editor(createTestTUI(80, 24, false), defaultEditorTheme);
				editor.handleInput("\x1b[200~line1\x1b[106;5uline2\x1b[201~");

				assert.strictEqual(editor.getText(), "line1\nline2");
			});
		});
	});
});
