import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Input } from "../../src/line-editing/input.ts";
import { CURSOR_MARKER, FAKE_CURSOR_END, FAKE_CURSOR_START } from "../../src/tui/component.ts";

function stripOwnCursorMarkers(line: string): string {
	return line.replaceAll(CURSOR_MARKER, "").replaceAll(FAKE_CURSOR_START, "").replaceAll(FAKE_CURSOR_END, "");
}

describe("Input bracketed paste sanitization (S06R1-4)", () => {
	it("strips OSC 52, CSI, DCS, DEL, C0 and C1 controls while keeping printable Unicode and spaces", () => {
		const input = new Input();
		input.focused = true;

		const payload =
			"hello\x1b]52;c;QUJD\x07 \x1b[2J\x1b[31mworld\x1b[0m\x1bPq#0\x1b\\\x7f\u0085\u009b2J\u009d0;pwn\u009c café\t日本語\r\n!";
		input.handleInput(`\x1b[200~${payload}\x1b[201~`);

		const value = input.getValue();
		assert.doesNotMatch(value, /[\u0000-\u001f\u007f-\u009f]/);
		assert.ok(!value.includes("52;c;QUJD"), `OSC 52 payload leaked: ${JSON.stringify(value)}`);
		assert.ok(!value.includes("q#0"), `DCS payload leaked: ${JSON.stringify(value)}`);
		assert.ok(!value.includes("0;pwn"), `C1 OSC payload leaked: ${JSON.stringify(value)}`);
		assert.equal(value, "hello world café    日本語!");

		const rendered = input.render(120);
		for (const line of rendered) {
			const withoutMarkers = stripOwnCursorMarkers(line);
			assert.doesNotMatch(withoutMarkers, /[\u0000-\u001f\u007f-\u009f]/);
			assert.ok(!withoutMarkers.includes("52;c;QUJD"));
			assert.ok(withoutMarkers.includes("hello world café    日本語!"));
		}
	});

	it("strips unterminated ESC and bare control bytes from paste", () => {
		const input = new Input();
		input.focused = false;

		input.handleInput("\x1b[200~a\x00b\x07c\x1bd\x1b]52;e\x1b[201~");

		const value = input.getValue();
		assert.doesNotMatch(value, /[\u0000-\u001f\u007f-\u009f]/);
		assert.ok(value.startsWith("abc"));

		const [line] = input.render(80);
		assert.ok(line);
		assert.doesNotMatch(stripOwnCursorMarkers(line), /[\u0000-\u001f\u007f-\u009f]/);
	});
});
