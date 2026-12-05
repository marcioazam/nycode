import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadTool } from "../../../../src/core/tools/index.ts";

describe("read: UTF-16 decoding note (K01)", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-read-utf16-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	async function readText(file: string): Promise<string> {
		const result = await createReadTool(dir).execute("call", { path: file });
		const block = result.content[0];
		if (block?.type !== "text") throw new Error("expected text");
		return block.text;
	}

	it("adds the note once for UTF-16 LE with BOM", async () => {
		const file = join(dir, "a.txt");
		writeFileSync(file, Buffer.from("\uFEFFhello\nworld\n", "utf16le"));
		expect(await readText(file)).toBe("1\thello\n2\tworld\n3\t\n\n[decoded from UTF-16]");
	});

	it("adds the note for UTF-16 BE with BOM", async () => {
		const file = join(dir, "b.txt");
		const le = Buffer.from("\uFEFFhi\n", "utf16le");
		writeFileSync(file, le.swap16());
		expect(await readText(file)).toBe("1\thi\n2\t\n\n[decoded from UTF-16]");
	});

	it("keeps UTF-8 output byte-identical", async () => {
		const file = join(dir, "c.txt");
		writeFileSync(file, "hello\nworld\n");
		expect(await readText(file)).toBe("1\thello\n2\tworld\n3\t");
	});
});
