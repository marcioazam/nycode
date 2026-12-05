import assert from "node:assert";
import { describe, it } from "node:test";
import { visibleWidth } from "../../../src/ansi-text/ansi-text.ts";
import { Editor } from "../../../src/editor/editor.ts";
import { defaultEditorTheme } from "../../test-themes.ts";
import { createTestTUI } from "../support/editor-test-support.ts";

describe("Editor component", () => {
	describe("Paste marker atomic behavior", () => {
		/** Helper: simulate a large paste that creates a marker */
		function pasteWithMarker(editor: Editor): string {
			const bigContent = "line\n".repeat(20).trimEnd(); // 20 lines
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
			// The editor replaces large pastes with a marker like "[paste #1 +20 lines]"
			return editor.getText();
		}

		/** Helper: 12-line paste content with a distinguishing tag */
		function bigPaste(tag: string): string {
			return Array.from({ length: 12 }, (_, i) => `${tag}${i}`).join("\n");
		}

		it("creates a paste marker for large pastes", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const text = pasteWithMarker(editor);
			assert.match(text, /\[paste #\d+ \+\d+ lines\]/);
		});

		it("treats paste marker as single unit for right arrow", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("A");
			pasteWithMarker(editor);
			editor.handleInput("B");
			// Text: "A[paste #1 +20 lines]B", cursor at end

			// Go to start
			editor.handleInput("\x01"); // Ctrl+A
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 0 });

			// Right arrow: should move past "A"
			editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });

			// Right arrow: should skip the entire marker
			editor.handleInput("\x1b[C");
			const marker = editor.getText().match(/\[paste #\d+ \+\d+ lines\]/)![0];
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 + marker.length });

			// Right arrow: should move past "B"
			editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 + marker.length + 1 });
		});

		it("treats paste marker as single unit for left arrow", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("A");
			pasteWithMarker(editor);
			editor.handleInput("B");
			// Cursor at end

			// Left arrow: past "B"
			editor.handleInput("\x1b[D");
			const text = editor.getText();
			const marker = text.match(/\[paste #\d+ \+\d+ lines\]/)![0];
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 + marker.length });

			// Left arrow: skip the entire marker
			editor.handleInput("\x1b[D");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });

			// Left arrow: past "A"
			editor.handleInput("\x1b[D");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 0 });
		});

		it("treats paste marker as single unit for backspace", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("A");
			pasteWithMarker(editor);
			editor.handleInput("B");

			const text = editor.getText();
			const marker = text.match(/\[paste #\d+ \+\d+ lines\]/)![0];

			// Position cursor right after the marker (before "B")
			editor.handleInput("\x01"); // Ctrl+A
			// Move past "A" and the marker
			editor.handleInput("\x1b[C"); // past "A"
			editor.handleInput("\x1b[C"); // past marker
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 + marker.length });

			// Backspace: should delete the entire marker at once
			editor.handleInput("\x7f");
			assert.strictEqual(editor.getText(), "AB");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });
		});

		it("treats paste marker as single unit for forward delete", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("A");
			pasteWithMarker(editor);
			editor.handleInput("B");

			// Position cursor on "A" (col 0) then move right once to be just before marker
			editor.handleInput("\x01"); // Ctrl+A
			editor.handleInput("\x1b[C"); // past "A", now at col 1 (start of marker)

			// Forward delete: should delete the entire marker at once
			editor.handleInput("\x1b[3~"); // Delete key
			assert.strictEqual(editor.getText(), "AB");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });
		});

		it("treats paste marker as single unit for word movement", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("X");
			editor.handleInput(" ");
			pasteWithMarker(editor);
			editor.handleInput(" ");
			editor.handleInput("Y");
			// Text: "X [paste #1 +20 lines] Y"

			const text = editor.getText();
			const marker = text.match(/\[paste #\d+ \+\d+ lines\]/)![0];

			// Go to start
			editor.handleInput("\x01"); // Ctrl+A

			// Ctrl+Right: skip "X"
			editor.handleInput("\x1b[1;5C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });

			// Ctrl+Right: skip whitespace + marker (marker treated as single non-ws, non-punct unit)
			editor.handleInput("\x1b[1;5C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 2 + marker.length });
		});

		it("undo restores marker after backspace deletion", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("A");
			pasteWithMarker(editor);
			editor.handleInput("B");

			const textBefore = editor.getText();

			// Position after marker
			editor.handleInput("\x01");
			editor.handleInput("\x1b[C"); // past A
			editor.handleInput("\x1b[C"); // past marker

			// Delete marker
			editor.handleInput("\x7f");
			assert.strictEqual(editor.getText(), "AB");

			// Undo
			editor.handleInput("\x1b[45;5u");
			assert.strictEqual(editor.getText(), textBefore);
		});

		it("undo after paste marker deletion restores the paste registry", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (t) => {
				submitted = t;
			};

			const paste = bigPaste("alpha");
			editor.handleInput(`\x1b[200~${paste}\x1b[201~`);
			editor.handleInput("\x7f"); // delete the marker
			editor.handleInput("\x1b[45;5u"); // undo: restores marker text and registry
			editor.handleInput("\r");
			assert.strictEqual(submitted, paste);
		});

		it("undo after deleting the first of two paste markers restores both registry entries", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (t) => {
				submitted = t;
			};

			const pasteA = bigPaste("alpha");
			const pasteB = bigPaste("beta");
			editor.handleInput(`\x1b[200~${pasteA}\x1b[201~`); // #1 = A
			editor.handleInput(`\x1b[200~${pasteB}\x1b[201~`); // #2 = B, cursor at end
			editor.handleInput("\x01"); // Ctrl+A
			editor.handleInput("\x1b[C"); // right over marker #1
			editor.handleInput("\x7f"); // delete marker #1, renumbers #2 -> #1
			editor.handleInput("\x1b[45;5u"); // undo
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteA + pasteB);
		});

		it("renumbers the paste registry in ascending id order when markers are out of order in text", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (t) => {
				submitted = t;
			};

			const pasteA = bigPaste("alpha");
			const pasteB = bigPaste("beta");
			const pasteC = bigPaste("gamma");
			editor.handleInput(`\x1b[200~${pasteA}\x1b[201~`); // #1 = A
			editor.handleInput("\x01"); // Ctrl+A
			editor.handleInput(`\x1b[200~${pasteB}\x1b[201~`); // #2 = B, text: [#2][#1]
			editor.handleInput("\x01"); // Ctrl+A
			editor.handleInput(`\x1b[200~${pasteC}\x1b[201~`); // #3 = C, text: [#3][#2][#1]
			editor.handleInput("\x05"); // Ctrl+E
			editor.handleInput("\x7f"); // delete marker #1, renumber #3 -> #2 and #2 -> #1
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteC + pasteB);
		});

		// Regression test for #11923
		it("renumbers short paste markers without a size suffix", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (t) => {
				submitted = t;
			};

			const pasteA = bigPaste("alpha");
			const pasteB = bigPaste("beta");
			editor.handleInput(`\x1b[200~${pasteA}\x1b[201~`); // #1 = A
			editor.handleInput(`\x1b[200~${pasteB}\x1b[201~`); // #2 = B
			editor.handleInput("\x15"); // Ctrl+U clears the line, registry stays
			for (const ch of "[paste #1][paste #2]") editor.handleInput(ch);
			editor.handleInput("\x1b[D"); // left over marker #2
			editor.handleInput("\x7f"); // delete marker #1, renumber #2 -> #1
			assert.strictEqual(editor.getText(), "[paste #1]");
			editor.handleInput("\r");
			assert.strictEqual(submitted, pasteB);
		});

		it("undo after setText restores paste markers and registry", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let submitted = "";
			editor.onSubmit = (t) => {
				submitted = t;
			};

			const paste = bigPaste("alpha");
			editor.handleInput(`\x1b[200~${paste}\x1b[201~`);
			editor.setText("replacement");
			editor.handleInput("\x1b[45;5u"); // undo
			editor.handleInput("\r");
			assert.strictEqual(submitted, paste);
		});

		it("handles multiple paste markers in same line", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			pasteWithMarker(editor);
			editor.handleInput(" ");
			pasteWithMarker(editor);

			const text = editor.getText();
			const markers = [...text.matchAll(/\[paste #\d+ \+\d+ lines\]/g)];
			assert.strictEqual(markers.length, 2);

			// Go to start
			editor.handleInput("\x01");

			// Right arrow: should skip first marker atomically
			editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: markers[0]![0].length });

			// Right arrow: past space
			editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: markers[0]![0].length + 1 });

			// Right arrow: should skip second marker atomically
			editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), {
				line: 0,
				col: markers[0]![0].length + 1 + markers[1]![0].length,
			});
		});

		it("does not treat manually typed marker-like text as atomic (no valid paste ID)", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			// Type text that matches the pattern but was typed manually (no paste entry)
			const fakeMarker = "[paste #99 +5 lines]";
			for (const ch of fakeMarker) editor.handleInput(ch);

			assert.strictEqual(editor.getText(), fakeMarker);

			// No paste with ID 99 exists, so the marker is NOT treated atomically.
			// Right arrow should move one grapheme at a time.
			editor.handleInput("\x01"); // Ctrl+A
			editor.handleInput("\x1b[C"); // Right
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 }); // Just past "["
		});

		it("does not crash when paste marker is wider than terminal width", () => {
			// Reproduce: terminal width 8, paste marker "[paste #1 +47 lines]" (21 chars)
			const tui = createTestTUI();
			const editor = new Editor(tui, defaultEditorTheme);
			const bigContent = "line\n".repeat(47).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);

			const text = editor.getText();
			const marker = text.match(/\[paste #\d+ \+\d+ lines\]/);
			assert.ok(marker, "paste marker should be created");
			assert.ok(visibleWidth(marker[0]) > 8, "marker should be wider than render width");

			// Render at very narrow width - should not throw
			const lines = editor.render(8);
			// Every rendered line must fit within the width (marker is split)
			for (const line of lines) {
				assert.ok(
					visibleWidth(line) <= 8,
					`line exceeds width 8: visible=${visibleWidth(line)} text=${JSON.stringify(line)}`,
				);
			}
		});

		it("does not crash when text + paste marker exceeds terminal width with cursor on marker", () => {
			// Reproduce: terminal width 54, text "b".repeat(35) + "[paste #1 +27 lines]" + "bbbb"
			// Cursor lands on the paste marker after word-wrap, causing the rendered line
			// to be 55 visible chars (1 over the width).
			const tui = createTestTUI();
			const editor = new Editor(tui, defaultEditorTheme);

			// Type 35 'b' characters
			for (let i = 0; i < 35; i++) editor.handleInput("b");

			// Paste 27 lines
			const bigContent = "line\n".repeat(27).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);

			// Type a few more characters
			for (let i = 0; i < 4; i++) editor.handleInput("b");

			// Move cursor left to land on the paste marker
			editor.handleInput("\x1b[D"); // past last 'b'
			editor.handleInput("\x1b[D"); // past last 'b'
			editor.handleInput("\x1b[D"); // past last 'b'
			editor.handleInput("\x1b[D"); // past last 'b'
			editor.handleInput("\x1b[D"); // now on the paste marker

			// Render at width 54 - should not throw
			const renderWidth = 54;
			const lines = editor.render(renderWidth);
			for (const line of lines) {
				assert.ok(
					visibleWidth(line) <= renderWidth,
					`line exceeds width ${renderWidth}: visible=${visibleWidth(line)} text=${JSON.stringify(line)}`,
				);
			}
		});

		it("wordWrapLine re-checks overflow after backtracking to wrap opportunity", () => {
			// Reproduce crash #2: " " + "b".repeat(35) + atomic_marker(20 chars) + "bbbb"
			// layoutWidth=53. After wrapping at the space, the remaining 35 b's + marker = 55
			// must trigger a second force-break instead of silently overflowing.
			const tui = createTestTUI();
			const editor = new Editor(tui, defaultEditorTheme);

			// Type a space, then 35 b's
			editor.handleInput(" ");
			for (let i = 0; i < 35; i++) editor.handleInput("b");

			// Paste 27 lines to create marker
			const bigContent = "line\n".repeat(27).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);

			// Type trailing chars
			for (let i = 0; i < 4; i++) editor.handleInput("b");

			// Render at width 54 (contentWidth=54, layoutWidth=53 with paddingX=0)
			const renderWidth = 54;
			const lines = editor.render(renderWidth);
			for (const line of lines) {
				assert.ok(
					visibleWidth(line) <= renderWidth,
					`line exceeds width ${renderWidth}: visible=${visibleWidth(line)} text=${JSON.stringify(line)}`,
				);
			}
		});

		it("expands large pasted content literally in getExpandedText", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const pastedText = [
				"line 1",
				"line 2",
				"line 3",
				"line 4",
				"line 5",
				"line 6",
				"line 7",
				"line 8",
				"line 9",
				"line 10",
				"tokens $1 $2 $& $$ $` $' end",
			].join("\n");

			editor.handleInput(`\x1b[200~${pastedText}\x1b[201~`);

			assert.match(editor.getText(), /\[paste #\d+ \+\d+ lines\]/);
			assert.strictEqual(editor.getExpandedText(), pastedText);
		});

		it("snaps to the paste marker start when navigating down into it", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);

			// Line 0: long enough text to establish a sticky column
			editor.setText("12345678901234567890\n\nhello ");

			// Create a large paste to get a marker
			const bigContent = "x".repeat(2000);
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
			editor.render(80);

			const text = editor.getText();
			const _marker = text.match(/\[paste #\d+ \d+ chars\]/)![0];
			// Line 0: "12345678901234567890"
			// Line 1: "" (empty)
			// Line 2: "hello [paste #1 2000 chars]"
			//         marker starts at col 6

			// Navigate to line 0, col 10
			editor.handleInput("\x1b[A"); // Up to line 1
			editor.handleInput("\x1b[A"); // Up to line 0
			editor.handleInput("\x01"); // Ctrl+A (start of line)
			for (let i = 0; i < 10; i++) editor.handleInput("\x1b[C"); // Right 10
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 10 });

			// Down to empty line
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 1, col: 0 });

			// Down to paste marker line - sticky col 10 falls inside marker (starts at col 6).
			// Cursor should snap to start of marker (col 6), not end (col 6 + marker.length).
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 2, col: 6 });
		});

		it("preserves sticky column when navigating through paste marker line", () => {
			const tui = createTestTUI(30, 24);
			const editor = new Editor(tui, defaultEditorTheme);

			// Build:
			// Line 0: "1234567890123456" (16 chars)
			// Line 1: "" (empty)
			// Line 2: "[paste #1 2000 chars]" (22 chars, paste marker)
			// Line 3: "" (empty)
			// Line 4: "abcdefghijklmnop" (16 chars)
			for (const ch of "1234567890123456") editor.handleInput(ch);
			editor.handleInput("\n");
			editor.handleInput("\n");
			editor.handleInput(`\x1b[200~${"x".repeat(2000)}\x1b[201~`);
			editor.handleInput("\n");
			editor.handleInput("\n");
			for (const ch of "abcdefghijklmnop") editor.handleInput(ch);
			editor.render(30);

			// Navigate to line 0, col 10
			for (let i = 0; i < 4; i++) editor.handleInput("\x1b[A"); // Up to line 0
			editor.handleInput("\x01"); // Ctrl+A
			for (let i = 0; i < 10; i++) editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 10 });

			// Down to empty line - sticky col 10 established
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 1, col: 0 });

			// Down to paste marker - cursor snapped to col 0 (start of marker)
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 2, col: 0 });

			// Down to empty line
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 3, col: 0 });

			// Down to last line - should restore sticky col 10
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 4, col: 10 });
		});

		it("does not get stuck moving down from a multi-visual-line paste marker", () => {
			const tui = createTestTUI(20, 24);
			const editor = new Editor(tui, defaultEditorTheme);

			// Build:
			// Logical line 0: "abcdefgh" + marker(21 chars) + "ijklmnopqr"
			// Logical line 1: "123456789012345678"
			//
			// Marker "[paste #1 +100 lines]" (21 chars) is wider than the
			// terminal (20). Word-wrap splits at the space before "lines",
			// producing:
			//   VL1: abcdefgh              (startCol 0,  len 8)
			//   VL2: [paste #1 +100        (startCol 8,  len 15) <- marker head
			//   VL3: lines]ijklmnopqr      (startCol 23, len 16) <- marker tail + content
			//   VL4: 123456789012345678    (line 1)
			//
			// On VL3 the marker tail "lines]" occupies visual cols 0-5.
			// Content ("i") starts at visual col 6 = logical col 29.
			for (const ch of "abcdefgh") editor.handleInput(ch);
			const bigContent = "line\n".repeat(100).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
			for (const ch of "ijklmnopqr") editor.handleInput(ch);
			editor.handleInput("\n");
			for (const ch of "123456789012345678") editor.handleInput(ch);
			editor.render(20);

			const text = editor.getText();
			const markerMatch = text.match(/\[paste #\d+ \+\d+ lines]/);
			assert.ok(markerMatch, "paste marker should be created");
			const markerLen = markerMatch[0].length; // 21
			assert.ok(markerLen > 20, "marker should be wider than terminal");
			const markerStart = 8;
			const markerEnd = markerStart + markerLen; // 29

			// Navigate to line 0, col 6 (on "g"). Preferred col 6 is past the
			// marker tail on VL3, so the cursor should land on content ("i" at
			// col 29) without snapping back.
			editor.handleInput("\x1b[A"); // Up to line 0
			editor.handleInput("\x01"); // Ctrl+A (start of line)
			for (let i = 0; i < 6; i++) editor.handleInput("\x1b[C"); // Right to col 6
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 6 });

			// Down: cursor lands on paste marker start
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: markerStart });

			// Down again: preferred col 6 lands at VL3 col 29 ("i"), which is
			// past the marker. Cursor stays on line 0.
			editor.handleInput("\x1b[B");
			assert.strictEqual(editor.getCursor().line, 0);
			assert.strictEqual(editor.getCursor().col, markerEnd); // col 29 = "i"

			// Up: back to paste marker
			editor.handleInput("\x1b[A");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: markerStart });

			// Up again: back to col 6 ("g")
			editor.handleInput("\x1b[A");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 6 });
		});

		it("skips marker continuation VLs when preferred col falls in marker tail", () => {
			const tui = createTestTUI(20, 24);
			const editor = new Editor(tui, defaultEditorTheme);

			// Same layout. Start at col 3 ("d"). Preferred col 3 maps to VL3
			// visual col 3 which is inside the "lines]" marker tail.
			// moveToVisualLine detects the continuation VL and skips to VL4
			// (line 1).
			//   VL1: abcdefgh              (startCol 0,  len 8)
			//   VL2: [paste #1 +100        (startCol 8,  len 15) <- marker head
			//   VL3: lines]ijklmnopqr      (startCol 23, len 16) <- marker tail + content
			//   VL4: 123456789012345678    (line 1)
			for (const ch of "abcdefgh") editor.handleInput(ch);
			const bigContent = "line\n".repeat(100).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
			for (const ch of "ijklmnopqr") editor.handleInput(ch);
			editor.handleInput("\n");
			for (const ch of "123456789012345678") editor.handleInput(ch);
			editor.render(20);

			// Navigate to line 0, col 3 (on "d")
			editor.handleInput("\x1b[A"); // Up to line 0
			editor.handleInput("\x01"); // Ctrl+A
			for (let i = 0; i < 3; i++) editor.handleInput("\x1b[C");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 3 });

			// Down: marker
			editor.handleInput("\x1b[B");
			assert.strictEqual(editor.getCursor().col, 8);

			// Down: skips VL3 (col 3 in marker tail) and lands on line 1
			editor.handleInput("\x1b[B");
			assert.deepStrictEqual(editor.getCursor(), { line: 1, col: 3 });

			// Round-trip back
			editor.handleInput("\x1b[A");
			assert.strictEqual(editor.getCursor().col, 8); // marker
			editor.handleInput("\x1b[A");
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 3 });
		});

		it("submits large pasted content literally", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const pastedText = [
				"line 1",
				"line 2",
				"line 3",
				"line 4",
				"line 5",
				"line 6",
				"line 7",
				"line 8",
				"line 9",
				"line 10",
				"tokens $1 $2 $& $$ $` $' end",
			].join("\n");
			let submitted = "";
			editor.onSubmit = (text) => {
				submitted = text;
			};

			editor.handleInput(`\x1b[200~${pastedText}\x1b[201~`);
			editor.handleInput("\r");

			assert.strictEqual(submitted, pastedText);
		});

		it("does not store or render control bytes that follow a spoofed paste end (U09A-001)", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("\x1b[200~a\x1b[201~b\x1b]0;pwn\x07\x1b[201~");

			assert.doesNotMatch(editor.getText(), /[\u0000-\u001f\u007f-\u009f]/);
			assert.ok(editor.getText().startsWith("a"));
			for (const line of editor.render(40)) {
				// The fake cursor emits APC sequences ending in BEL; the injected OSC title must not appear.
				assert.ok(!line.includes("\x1b]") && !line.includes("pwn"), JSON.stringify(line));
			}
		});

		it("does not insert control bytes decoded from a single key event (U09A-001)", () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.handleInput("x\x1b[31m");

			assert.doesNotMatch(editor.getText(), /[\u0000-\u001f\u007f-\u009f]/);
		});

		it("snaps a click on the wrapped tail of a paste marker to the marker start (U09A-003)", () => {
			const editor = new Editor(createTestTUI(20, 24), defaultEditorTheme);
			for (const ch of "abcdefgh") editor.handleInput(ch);
			const bigContent = "line\n".repeat(100).trimEnd();
			editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
			for (const ch of "ijklmnopqr") editor.handleInput(ch);
			editor.render(20);
			// Visual lines: "abcdefgh" (row 1), "[paste #1 +100 " (row 2), "lines]ijklmnopqr" (row 3).
			editor.handleMouse({
				type: "click",
				button: "left",
				x: 2,
				y: 3,
				screenX: 2,
				screenY: 3,
				width: 20,
				height: 5,
				shift: false,
				alt: false,
				ctrl: false,
			});
			assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 8 });

			editor.handleInput("Z");
			assert.strictEqual(editor.getExpandedText(), `abcdefghZ${bigContent}ijklmnopqr`);
		});
	});
});
