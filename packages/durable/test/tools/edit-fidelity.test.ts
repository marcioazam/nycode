// What `edit` must leave of a file besides the edited text: its bytes when it is not text, its line endings, and
// the characters of lines no fuzzy match touched. Each test names the loss it guards against.
import { appendFileSync } from "node:fs";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import { describe, expect, it } from "vitest";
import { type ExecutionEnv, getOrThrow } from "../../src/env/index.ts";
import type { NodeExecutionEnv } from "../../src/env/node.ts";
import { createEditTool } from "../../src/tools/index.ts";
import { createEnv, run } from "./tools-test-support.ts";

type Edits = { oldText: string; newText: string }[];

async function edit(env: ExecutionEnv, path: string, edits: Edits) {
	return run(createEditTool(), { path, edits }, env);
}

async function text(env: ExecutionEnv, path: string): Promise<string> {
	return getOrThrow(await env.readTextFile(path, BACKGROUND_CONTEXT));
}

async function bytes(env: ExecutionEnv, path: string): Promise<number[]> {
	return Array.from(getOrThrow(await env.readBinaryFile(path, BACKGROUND_CONTEXT)));
}

describe("edit keeps what it does not edit", () => {
	it("refuses a file that is not UTF-8 and leaves its bytes alone", async () => {
		const env = createEnv();
		// "café\nok\n" in Latin-1: 0xE9 is not valid UTF-8, and decoding it with replacement characters would write U+FFFD.
		const latin1 = [0x63, 0x61, 0x66, 0xe9, 0x0a, 0x6f, 0x6b, 0x0a];
		getOrThrow(await env.writeFile("latin1.txt", Uint8Array.from(latin1), BACKGROUND_CONTEXT));
		await expect(edit(env, "latin1.txt", [{ oldText: "ok", newText: "OK" }])).rejects.toThrow(
			"Cannot edit non-UTF-8 file: latin1.txt",
		);
		expect(await bytes(env, "latin1.txt")).toEqual(latin1);
	});

	it("refuses a file with null bytes and leaves its bytes alone", async () => {
		const env = createEnv();
		const binary = [0x61, 0x00, 0x62, 0x0a];
		getOrThrow(await env.writeFile("binary.dat", Uint8Array.from(binary), BACKGROUND_CONTEXT));
		await expect(edit(env, "binary.dat", [{ oldText: "b", newText: "B" }])).rejects.toThrow(
			"Cannot edit binary file binary.dat (contains null bytes).",
		);
		expect(await bytes(env, "binary.dat")).toEqual(binary);
	});

	it("keeps the line ending of every line it does not edit in a file with mixed endings", async () => {
		const env = createEnv();
		getOrThrow(await env.writeFile("mixed.txt", "a\r\nb\nc\r\n", BACKGROUND_CONTEXT));
		await edit(env, "mixed.txt", [{ oldText: "c", newText: "C" }]);
		expect(await text(env, "mixed.txt")).toBe("a\r\nb\nC\r\n");
	});

	it("keeps a lone CR inside a line of a file that has LF line endings", async () => {
		const env = createEnv();
		getOrThrow(await env.writeFile("progress.txt", "progress 1\rprogress 2\nkeep\n", BACKGROUND_CONTEXT));
		await edit(env, "progress.txt", [{ oldText: "keep", newText: "KEEP" }]);
		expect(await text(env, "progress.txt")).toBe("progress 1\rprogress 2\nKEEP\n");
	});

	it("keeps the CR line endings of a file without any LF", async () => {
		const env = createEnv();
		getOrThrow(await env.writeFile("mac.txt", "one\rtwo\rthree\r", BACKGROUND_CONTEXT));
		await edit(env, "mac.txt", [{ oldText: "two", newText: "TWO" }]);
		expect(await text(env, "mac.txt")).toBe("one\rTWO\rthree\r");
	});

	it("leaves the characters of a line an exact edit touched as they were when another edit needs fuzzy matching", async () => {
		const env = createEnv();
		// Line 1 has a no-break space; the second edit has straight quotes where line 2 has curly ones, so it is fuzzy.
		getOrThrow(
			await env.writeFile("fuzzy.txt", "keep\u00A0this old1\nsay \u201Cq\u201D here\nend\n", BACKGROUND_CONTEXT),
		);
		await edit(env, "fuzzy.txt", [
			{ oldText: "old1", newText: "new1" },
			{ oldText: 'say "q" here', newText: 'say "Q" here' },
		]);
		expect(await text(env, "fuzzy.txt")).toBe('keep\u00A0this new1\nsay "Q" here\nend\n');
	});

	it("does not take text that is only whitespace for a match when it is not in the file", async () => {
		const env = createEnv();
		getOrThrow(await env.writeFile("one-char.txt", "x", BACKGROUND_CONTEXT));
		await expect(edit(env, "one-char.txt", [{ oldText: "  ", newText: "Y" }])).rejects.toThrow(
			/Could not find the exact text in one-char\.txt/,
		);
		expect(await text(env, "one-char.txt")).toBe("x");
	});

	it.skipIf(process.platform === "win32")("refuses a link to a device instead of reading it as a file", async () => {
		const env = createEnv();
		await symlink("/dev/null", join(env.cwd, "null-link"));
		await expect(edit(env, "null-link", [{ oldText: "x", newText: "y" }])).rejects.toThrow(
			"Could not edit file: null-link. Error code: invalid.",
		);
	});

	it("does not write back a file that changed while it was read", async () => {
		const env = createEnv();
		getOrThrow(await env.writeFile("grows.txt", "one\ntwo\n", BACKGROUND_CONTEXT));
		const filePath = join(env.cwd, "grows.txt");
		// A writer appends between the size the edit saw and the end of its read.
		const growing = Object.create(env) as NodeExecutionEnv;
		growing.openBinaryReader = async (path, options, context) => {
			const opened = await env.openBinaryReader(path, options, context);
			if (!opened.ok) return opened;
			const reader = opened.value;
			const read = reader.read.bind(reader);
			reader.read = async (position, length, readContext) => {
				appendFileSync(filePath, "more\n");
				return read(position, length, readContext);
			};
			return opened;
		};
		await expect(edit(growing, "grows.txt", [{ oldText: "one", newText: "ONE" }])).rejects.toThrow(
			"Could not edit file: grows.txt. It changed while it was read.",
		);
		expect(await text(env, "grows.txt")).toBe("one\ntwo\nmore\n");
	});
});
