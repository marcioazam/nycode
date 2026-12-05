/**
 * Tests for StdinBuffer bracketed paste handling
 *
 * Based on code from OpenTUI (https://github.com/anomalyco/opentui)
 * MIT License - Copyright (c) 2025 opentui
 */

import assert from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { StdinBuffer } from "../../src/terminal/stdin-buffer.ts";

describe("StdinBuffer Bracketed Paste", () => {
	let buffer: StdinBuffer;
	let emittedSequences: string[];
	let emittedPaste: string[];

	beforeEach(() => {
		buffer = new StdinBuffer({ timeout: 10 });
		emittedSequences = [];
		buffer.on("data", (sequence) => {
			emittedSequences.push(sequence);
		});
		emittedPaste = [];
		buffer.on("paste", (data) => {
			emittedPaste.push(data);
		});
	});

	afterEach(() => buffer.destroy());

	function processInput(data: string | Buffer): void {
		buffer.process(data);
	}

	async function wait(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	it("should emit paste event for complete bracketed paste", () => {
		const pasteStart = "\x1b[200~";
		const pasteEnd = "\x1b[201~";
		const content = "hello world";

		processInput(pasteStart + content + pasteEnd);

		assert.deepStrictEqual(emittedPaste, ["hello world"]);
		assert.deepStrictEqual(emittedSequences, []); // No data events during paste
	});

	it("should handle paste arriving in chunks", () => {
		processInput("\x1b[200~");
		assert.deepStrictEqual(emittedPaste, []);

		processInput("hello ");
		assert.deepStrictEqual(emittedPaste, []);

		processInput("world\x1b[201~");
		assert.deepStrictEqual(emittedPaste, ["hello world"]);
		assert.deepStrictEqual(emittedSequences, []);
	});

	// nycode: bytes after an end marker in the same chunk wait `timeout` (spoofed end markers), so let it pass.
	it("should find an end marker split across chunks at any position", async () => {
		const input = "\x1b[200~ab\x1b[201~c";
		for (let chunkSize = 1; chunkSize <= input.length; chunkSize++) {
			buffer.destroy();
			buffer = new StdinBuffer({ timeout: 10 });
			const pastes: string[] = [];
			const sequences: string[] = [];
			buffer.on("paste", (data) => pastes.push(data));
			buffer.on("data", (sequence) => sequences.push(sequence));
			for (let i = 0; i < input.length; i += chunkSize) buffer.process(input.slice(i, i + chunkSize));
			await new Promise((resolve) => setTimeout(resolve, 30));
			assert.deepStrictEqual(pastes, ["ab"], `chunk size ${chunkSize}`);
			assert.deepStrictEqual(sequences, ["c"], `chunk size ${chunkSize}`);
		}
	});

	it("should handle paste with input before and after", () => {
		processInput("a");
		processInput("\x1b[200~pasted\x1b[201~");
		processInput("b");

		assert.deepStrictEqual(emittedSequences, ["a", "b"]);
		assert.deepStrictEqual(emittedPaste, ["pasted"]);
	});

	it("should handle paste with newlines", () => {
		processInput("\x1b[200~line1\nline2\nline3\x1b[201~");

		assert.deepStrictEqual(emittedPaste, ["line1\nline2\nline3"]);
		assert.deepStrictEqual(emittedSequences, []);
	});

	it("should handle paste with unicode", () => {
		processInput("\x1b[200~Hello 世界 🎉\x1b[201~");

		assert.deepStrictEqual(emittedPaste, ["Hello 世界 🎉"]);
		assert.deepStrictEqual(emittedSequences, []);
	});

	it("should not break out of bracketed paste on embedded end marker (S06R0-8)", () => {
		processInput("\x1b[200~abc\x1b[201~!x\r\x1b[201~");

		assert.deepStrictEqual(emittedSequences, []);
		assert.deepStrictEqual(emittedPaste, ["abc!x\r"]);
	});

	it("should not break out when embedded end marker is followed by embedded start marker (S06R0-8)", () => {
		processInput("\x1b[200~abc\x1b[201~!x\r\x1b[200~def\x1b[201~");

		assert.deepStrictEqual(emittedSequences, []);
		assert.deepStrictEqual(emittedPaste, ["abc!x\rdef"]);
	});

	it("should not break out when embedded end marker arrives split across chunks (S06R0-8)", () => {
		processInput("\x1b[200~abc\x1b[201~!x\r");
		assert.deepStrictEqual(emittedSequences, []);
		assert.deepStrictEqual(emittedPaste, []);

		processInput("tail\x1b[201~");
		assert.deepStrictEqual(emittedSequences, []);
		assert.deepStrictEqual(emittedPaste, ["abc!x\rtail"]);
	});

	it("should preserve back-to-back pastes in a single chunk", () => {
		processInput("\x1b[200~foo\x1b[201~\x1b[200~bar\x1b[201~");

		assert.deepStrictEqual(emittedPaste, ["foo", "bar"]);
		assert.deepStrictEqual(emittedSequences, []);
	});

	it("should emit coalesced trailing typing after paste once timeout elapses", async () => {
		processInput("\x1b[200~hello\x1b[201~b");
		await wait(15);

		assert.deepStrictEqual(emittedPaste, ["hello"]);
		assert.deepStrictEqual(emittedSequences, ["b"]);
	});

	it("recovers from an unterminated bracketed paste after pasteTimeout and resumes normal input", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ pasteTimeout: 500 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~unterminated payload");
			t.mock.timers.tick(499);
			assert.deepStrictEqual(pastes, []);
			assert.deepStrictEqual(sequences, []);

			t.mock.timers.tick(1);
			assert.deepStrictEqual(pastes, ["unterminated payload"]);

			// Normal keystrokes (including Ctrl+C) must resume instead of being swallowed.
			guarded.process("\x03x");
			assert.deepStrictEqual(sequences, ["\x03", "x"]);
		} finally {
			guarded.destroy();
		}
	});

	it("keeps a chunked bracketed paste open while chunks arrive within pasteTimeout", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ pasteTimeout: 500 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~part1 ");
			t.mock.timers.tick(400);
			guarded.process("part2 ");
			t.mock.timers.tick(400);
			assert.deepStrictEqual(pastes, []);

			guarded.process("part3\x1b[201~");
			assert.deepStrictEqual(pastes, ["part1 part2 part3"]);
			assert.deepStrictEqual(sequences, []);
		} finally {
			guarded.destroy();
		}
	});

	// PR #459 review: pastejacking after maxPasteSize. Contract change (docs/audits/2026-11-29-pr459-review.md):
	// input after the cap stays paste content until the real end marker or pasteTimeout.
	it("caps an unterminated bracketed paste at maxPasteSize and resumes normal input after pasteTimeout", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ maxPasteSize: 16, pasteTimeout: 500 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~0123456789");
			guarded.process("abcdefghij");
			guarded.process("\x03z");
			assert.deepStrictEqual(pastes, []);
			assert.deepStrictEqual(sequences, []);

			t.mock.timers.tick(500);
			assert.deepStrictEqual(pastes, ["0123456789abcdef"]);
			assert.deepStrictEqual(sequences, []);

			guarded.process("\x03z");
			assert.deepStrictEqual(sequences, ["\x03", "z"]);
		} finally {
			guarded.destroy();
		}
	});

	// PR #459 review: pastejacking after maxPasteSize
	it("keeps chunks after maxPasteSize out of keystrokes until the real end marker", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ maxPasteSize: 10, pasteTimeout: 500, timeout: 10 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~0123456789AB");
			guarded.process("C\rD");
			assert.deepStrictEqual(sequences, []);
			assert.deepStrictEqual(pastes, []);

			guarded.process("E\x1b[201~");
			assert.deepStrictEqual(pastes, ["0123456789"]);
			assert.deepStrictEqual(sequences, []);

			guarded.process("x");
			assert.deepStrictEqual(sequences, ["x"]);
		} finally {
			guarded.destroy();
		}
	});

	// PR #459 review: pastejacking after maxPasteSize
	it("processes bytes after the real end marker of an oversized paste as input", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ maxPasteSize: 10, pasteTimeout: 500, timeout: 10 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~0123456789AB");
			guarded.process("C\x1b[201~x");
			assert.deepStrictEqual(sequences, []);

			t.mock.timers.tick(10);
			assert.deepStrictEqual(pastes, ["0123456789"]);
			assert.deepStrictEqual(sequences, ["x"]);
		} finally {
			guarded.destroy();
		}
	});

	// PR #459 review: pastejacking after maxPasteSize
	it("bounds memory after maxPasteSize and keeps the first head", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ maxPasteSize: 10, pasteTimeout: 500 });
		const pastes: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		const sequences: string[] = [];
		guarded.on("data", (seq) => sequences.push(seq));
		const internal = guarded as unknown as { pasteBuffer: string };

		try {
			guarded.process(`\x1b[200~0123456789${"A".repeat(1000)}`);
			guarded.process("B".repeat(1000));
			assert.ok(internal.pasteBuffer.length <= 10 + "\x1b[201~".length - 1);

			guarded.process("\x1b[201~");
			assert.deepStrictEqual(pastes, ["0123456789"]);
			assert.deepStrictEqual(sequences, []);
		} finally {
			guarded.destroy();
		}
	});

	// PR #459 review: pastejacking after maxPasteSize
	it("ignores a spoofed end marker after maxPasteSize when the real one follows", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ maxPasteSize: 10, pasteTimeout: 500, timeout: 10 });
		const pastes: string[] = [];
		const sequences: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));
		guarded.on("data", (seq) => sequences.push(seq));

		try {
			guarded.process("\x1b[200~0123456789AB");
			guarded.process("x\x1b[201~\r");
			assert.deepStrictEqual(sequences, []);

			t.mock.timers.tick(5);
			guarded.process("y\x1b[201~");
			assert.deepStrictEqual(pastes, ["0123456789"]);
			assert.deepStrictEqual(sequences, []);
		} finally {
			guarded.destroy();
		}
	});

	it("cancels pending paste timeout on destroy", (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const guarded = new StdinBuffer({ pasteTimeout: 500 });
		const pastes: string[] = [];
		guarded.on("paste", (data) => pastes.push(data));

		guarded.process("\x1b[200~partial");
		guarded.destroy();
		t.mock.timers.tick(1000);

		assert.deepStrictEqual(pastes, []);
	});
});
