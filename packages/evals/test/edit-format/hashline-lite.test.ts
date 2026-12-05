// Offline checks of the hashline format (audit finding 13) the edit-format eval and NYCODE_EDIT_MODE use.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyLineEdit, formatTagged, lineTag } from "@nycode/coding-agent";
import { describe, expect, it } from "vitest";
import { hashlineTools } from "../../src/edit-format/hashline-lite.ts";

describe("hashline-lite", () => {
	const text = "alpha\nbeta  \ngamma";

	it("tags each line, ignoring trailing whitespace", () => {
		expect(lineTag("beta  ")).toBe(lineTag("beta"));
		expect(formatTagged(text).split("\n")[1]).toBe(`2#${lineTag("beta")}|beta  `);
	});

	it("replaces a tagged range, deletes with empty text and refuses stale tags", () => {
		const edit = { startLine: 2, endLine: 3, startTag: lineTag("beta"), endTag: lineTag("gamma") };
		expect(applyLineEdit(text, { ...edit, newText: "B\nC\nD" })).toBe("alpha\nB\nC\nD");
		expect(applyLineEdit(text, { ...edit, newText: "" })).toBe("alpha");
		expect(() => applyLineEdit(text, { ...edit, startTag: "0000", newText: "x" })).toThrow("Line 2 changed");
		expect(() => applyLineEdit(text, { ...edit, endLine: 9, newText: "x" })).toThrow("Invalid range");
	});

	it("measures the input overhead the tags add to a read", () => {
		const file = Array.from({ length: 300 }, (_, i) => `export const v${i} = ${i};`).join("\n");
		const overhead = formatTagged(file).length - file.length;
		// "N#TAG|" is 7-9 characters per line: about 2-3 tokens per line, the cost the eval must beat.
		expect(overhead / 300).toBeGreaterThanOrEqual(7);
		expect(overhead / 300).toBeLessThanOrEqual(9);
	});

	it("reads a file with tagged lines, rooted at the session cwd", async () => {
		const dir = mkdtempSync(join(tmpdir(), "hashline-lite-"));
		try {
			writeFileSync(join(dir, "a.ts"), "one\ntwo");
			const [readTagged] = hashlineTools();
			const ctx = { cwd: dir } as Parameters<typeof readTagged.execute>[4];
			const result = await readTagged.execute("id", { path: "a.ts" }, undefined, undefined, ctx);
			expect(result.content).toEqual([{ type: "text", text: formatTagged("one\ntwo") }]);
		} finally {
			rmSync(dir, { recursive: true });
		}
	});

	// Seen in the edit-format eval (2026-12-01): a model sent two edit_lines for one file in the same turn, the
	// parallel calls read the same text and the second write dropped the first edit.
	it("applies parallel edits to one file one after the other", async () => {
		const dir = mkdtempSync(join(tmpdir(), "hashline-lite-"));
		try {
			writeFileSync(join(dir, "a.ts"), "one\ntwo\nthree\n");
			const [, editLines] = hashlineTools();
			// The tool reads only cwd from its context.
			const ctx = { cwd: dir } as Parameters<typeof editLines.execute>[4];
			const edit = (line: number, old: string, newText: string) =>
				editLines.execute(
					"id",
					{ path: "a.ts", startLine: line, startTag: lineTag(old), endLine: line, endTag: lineTag(old), newText },
					undefined,
					undefined,
					ctx,
				);
			await Promise.all([edit(1, "one", "ONE"), edit(3, "three", "THREE")]);
			expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("ONE\ntwo\nTHREE\n");
		} finally {
			rmSync(dir, { recursive: true });
		}
	});
});
