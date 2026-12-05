import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Input } from "../../src/index.ts";
import { KillRing } from "../../src/line-editing/kill-ring.ts";
import { UndoStack } from "../../src/line-editing/undo-stack.ts";
import { CURSOR_MARKER, FAKE_CURSOR_END, FAKE_CURSOR_START } from "../../src/tui/component.ts";

const LEFT = "\x1b[D";
const UNDO = "\x1b[45;5u"; // Ctrl+-

const pressAt = (x: number) => ({
	type: "press" as const,
	button: "left" as const,
	x,
	y: 0,
	screenX: x,
	screenY: 0,
	width: 40,
	height: 1,
	shift: false,
	alt: false,
	ctrl: false,
});

/** The text the fake cursor covers in a rendered line. */
function cursorCell(line: string): string | undefined {
	const start = line.indexOf(FAKE_CURSOR_START);
	const end = line.indexOf(FAKE_CURSOR_END);
	return start < 0 || end < 0 ? undefined : line.slice(start + FAKE_CURSOR_START.length, end);
}

describe("Input hardening", () => {
	describe("mask", () => {
		// The cursor is an index into the rendered string; a mask of two code units must count twice per character.
		it("puts the cursor on the right masked character for a mask longer than one code unit", () => {
			const input = new Input();
			input.mask = "🔒";
			for (const ch of "abc") input.handleInput(ch);
			input.handleInput(LEFT);
			const line = input.render(30)[0] ?? "";
			const shown = line.replaceAll(CURSOR_MARKER, "").replace(FAKE_CURSOR_START, "[").replace(FAKE_CURSOR_END, "]");
			assert.ok(shown.startsWith("> 🔒🔒[🔒]"), JSON.stringify(shown));
			assert.equal(cursorCell(line), "🔒");
		});

		it("maps a click to the masked columns, not to the columns of the hidden value", () => {
			const input = new Input({ prompt: "> " });
			input.mask = "🔒";
			input.setValue("abc");
			input.render(30);
			// Columns 2-3 hold the first lock, 4-5 the second: a click on column 4 is between "a" and "b".
			input.handleMouse(pressAt(4));
			input.handleInput("|");
			assert.equal(input.getValue(), "a|bc");
		});
	});

	describe("undo", () => {
		it("does not record an undo step for a paste that adds nothing", () => {
			const input = new Input();
			input.handleInput("a");
			input.handleInput("\x1b[200~\x1b[31m\x1b[201~");
			input.handleInput("\x1b[200~\x1b[201~");
			input.handleInput(UNDO);
			assert.equal(input.getValue(), "");
		});
	});

	describe("paste buffering", () => {
		// Looking for the end marker from the start of the buffer at every chunk reads a paste of N chunks N times.
		it("looks for the end marker only in the new part of the buffer", () => {
			const indexOf = String.prototype.indexOf;
			let scanned = 0;
			String.prototype.indexOf = function (this: string, search: string, from?: number): number {
				const result = indexOf.call(this, search, from);
				scanned += (result >= 0 ? result : this.length) - (from ?? 0);
				return result;
			};
			const chunks = 2000;
			const chunk = "a".repeat(100);
			try {
				const input = new Input();
				input.handleInput("\x1b[200~");
				for (let i = 0; i < chunks; i++) input.handleInput(chunk);
				input.handleInput("\x1b[201~");
				assert.equal(input.getValue().length, chunks * chunk.length);
			} finally {
				String.prototype.indexOf = indexOf;
			}
			assert.ok(scanned < 4 * chunks * chunk.length, `${scanned} characters scanned for ${chunks * chunk.length}`);
		});
	});

	describe("programmatic values", () => {
		it("renders control characters of a set value as visible placeholders, never raw", () => {
			const input = new Input();
			input.setValue("a\x1b[2Jb\x07\u009d52;c;QQ==\u009c\n\u007f");
			const shown = (input.render(60)[0] ?? "").replaceAll(CURSOR_MARKER, "");
			assert.doesNotMatch(
				shown.replace(FAKE_CURSOR_START, "").replace(FAKE_CURSOR_END, ""),
				/[\u0000-\u001f\u007f-\u009f]/,
			);
			assert.equal(input.getValue(), "a\x1b[2Jb\x07\u009d52;c;QQ==\u009c\n\u007f");
		});
	});
});

describe("KillRing and UndoStack bounds", () => {
	it("keeps the most recent kills when the ring is full", () => {
		const ring = new KillRing();
		for (let i = 0; i < 1000; i++) ring.push(`kill ${i}`, { prepend: false });
		assert.ok(ring.length <= 120, `${ring.length} entries`);
		assert.equal(ring.peek(), "kill 999");
	});

	it("keeps the most recent snapshots when the stack is full", () => {
		const stack = new UndoStack<{ n: number }>();
		for (let i = 0; i < 5000; i++) stack.push({ n: i });
		assert.ok(stack.length <= 1000, `${stack.length} snapshots`);
		assert.deepEqual(stack.pop(), { n: 4999 });
	});

	it("accumulates into the last kill and rotates without a non-null assertion", () => {
		const ring = new KillRing();
		ring.push("b", { prepend: false });
		ring.push("c", { prepend: false, accumulate: true });
		ring.push("a", { prepend: true, accumulate: true });
		assert.equal(ring.peek(), "abc");
		ring.push("z", { prepend: false });
		ring.rotate();
		assert.equal(ring.peek(), "abc");
	});
});
