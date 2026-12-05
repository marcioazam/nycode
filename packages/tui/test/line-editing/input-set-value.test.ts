import assert from "node:assert";
import { describe, it } from "node:test";
import { Input } from "../../src/line-editing/input.ts";

describe("Input component", () => {
	// #12676
	describe("setValue", () => {
		it("puts the cursor after the value, so typing and Backspace continue it", () => {
			const input = new Input();
			input.setValue("son");

			input.handleInput("n");
			input.handleInput("e");
			input.handleInput("t");
			assert.strictEqual(input.getValue(), "sonnet");

			input.handleInput("\x7f"); // Backspace
			assert.strictEqual(input.getValue(), "sonne");
		});

		it("is one undo step, and typing after it starts a new one", () => {
			const input = new Input();
			for (const char of "foo bar") input.handleInput(char);

			input.setValue("");
			input.handleInput("x");

			input.handleInput("\x1b[45;5u"); // Ctrl+- (undo) removes "x"
			assert.strictEqual(input.getValue(), "");
			input.handleInput("\x1b[45;5u"); // Ctrl+- (undo) restores the value before setValue
			assert.strictEqual(input.getValue(), "foo bar");
		});

		it("ends a kill, so the next kill is a new kill ring entry", () => {
			const input = new Input();
			input.setValue("one two");
			input.handleInput("\x17"); // Ctrl+W kills "two"

			input.setValue("first");
			input.handleInput("\x17"); // Ctrl+W kills "first"
			input.handleInput("\x19"); // Ctrl+Y
			assert.strictEqual(input.getValue(), "first");
		});

		it("ends a yank, so yank-pop after it does nothing", () => {
			const input = new Input();
			input.setValue("one two");
			input.handleInput("\x17"); // Ctrl+W kills "two"
			input.handleInput("\x01"); // Ctrl+A
			input.handleInput("\x0b"); // Ctrl+K kills "one " as a second entry
			input.handleInput("\x19"); // Ctrl+Y yanks "one "

			input.setValue("abcdef");
			input.handleInput("\x1by"); // Alt+Y
			assert.strictEqual(input.getValue(), "abcdef");
		});

		it("puts the cursor after a shorter value that replaces a longer one", () => {
			const input = new Input();
			input.setValue("hello world");
			input.handleInput("\x01"); // Ctrl+A
			input.handleInput("\x1b[C"); // Right arrow

			input.setValue("abc");
			input.handleInput("d");
			assert.strictEqual(input.getValue(), "abcd");
		});
	});
});
