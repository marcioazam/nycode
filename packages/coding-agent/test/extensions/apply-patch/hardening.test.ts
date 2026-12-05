import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../../../src/core/extensions/types.ts";
import { applyChunks } from "../../../src/extensions/apply-patch/hunks.ts";
import { createApplyPatchTool } from "../../../src/extensions/apply-patch/tool.ts";

describe("apply-patch hardening", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-ext27-apply-patch-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("aborts without modifying files when signal is already aborted", async () => {
		const target = join(dir, "keep.txt");
		writeFileSync(target, "before\n", "utf-8");
		const tool = createApplyPatchTool();
		const controller = new AbortController();
		controller.abort(new Error("cancelled"));
		const ctx = { cwd: dir, hasUI: false, sessionManager: undefined } as unknown as ExtensionToolContext;
		await expect(
			tool.execute(
				"call-1",
				{ patchText: "*** Begin Patch\n*** Update File: keep.txt\n-before\n+after\n*** End Patch" },
				controller.signal,
				undefined,
				ctx,
			),
		).rejects.toThrow("Patch aborted");
		expect(readFileSync(target, "utf-8")).toBe("before\n");
	});

	it("property: applyChunks with an identity replacement preserves BOM and line-ending style", () => {
		const safeLine = fc.string({ maxLength: 30 }).filter((s) => !s.includes("\r") && !s.includes("\n"));
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.constantFrom("\n", "\r\n"),
				fc.array(safeLine, { minLength: 1, maxLength: 8 }),
				(withBom, eol, lines) => {
					const prefix = withBom ? "\uFEFF" : "";
					// Numbered lines keep the hunk unique: an ambiguous hunk is refused by design.
					const numbered = lines.map((line, i) => `${i}:${line}`);
					const text = `${prefix}${numbered.join(eol)}${eol}`;
					const first = numbered[0] ?? "";
					const next = applyChunks(
						text,
						[
							{
								anchor: undefined,
								lines: [
									{ kind: "del", text: first },
									{ kind: "add", text: first },
								],
								atEnd: false,
							},
						],
						"sample.txt",
					);
					expect(next).toBe(text);
				},
			),
		);
	});
});
