import {
	chmodSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPlan, applyTextEdits, planWorkspaceEdit } from "../../../../src/core/lsp/actions.ts";
import { createEditTool } from "../../../../src/core/tools/file-mutation/edit.ts";
import { createWriteTool } from "../../../../src/core/tools/file-mutation/write.ts";
import { atomicWriteFile, captureFileIdentity, sameFileIdentity } from "../../../../src/fs/atomic-write.ts";

/** Leftover sibling temp files of an atomic write. */
const orphanTemps = (dir: string): string[] => readdirSync(dir).filter((f) => f.includes(".nycode-tmp-"));

let tempDir: string;

beforeEach(() => {
	tempDir = mkdtempSync(path.join(tmpdir(), "nycode-atomic-lsp-"));
});

afterEach(() => {
	rmSync(tempDir, { recursive: true, force: true });
});

describe("atomicWriteFile and FileIdentity (Achado 04)", () => {
	it("preserves file permissions (0o755) and leaves no orphan .tmp files on failure", async () => {
		const target = path.join(tempDir, "script.sh");
		writeFileSync(target, "#!/bin/sh\necho old\n");
		chmodSync(target, 0o755);

		await atomicWriteFile(target, "#!/bin/sh\necho new\n");
		expect(readFileSync(target, "utf8")).toBe("#!/bin/sh\necho new\n");
		expect(statSync(target).mode & 0o777).toBe(0o755);
		expect(orphanTemps(tempDir)).toEqual([]);

		await expect(
			atomicWriteFile(target, "#!/bin/sh\necho broken\n", {
				beforeRename: () => {
					throw new Error("simulated crash before rename");
				},
			}),
		).rejects.toThrow("simulated crash before rename");

		expect(readFileSync(target, "utf8")).toBe("#!/bin/sh\necho new\n");
		expect(orphanTemps(tempDir)).toEqual([]);
	});

	it("preserves shared hardlinks (nlink === 2) so the second link observes updated content", async () => {
		const primary = path.join(tempDir, "primary.txt");
		const linked = path.join(tempDir, "hardlink.txt");
		writeFileSync(primary, "initial\n");
		linkSync(primary, linked);

		const beforeIno = statSync(primary).ino;
		expect(statSync(primary).nlink).toBe(2);

		await atomicWriteFile(primary, "updated-via-hardlink\n");

		expect(statSync(primary).ino).toBe(beforeIno);
		expect(statSync(linked).ino).toBe(beforeIno);
		expect(readFileSync(primary, "utf8")).toBe("updated-via-hardlink\n");
		expect(readFileSync(linked, "utf8")).toBe("updated-via-hardlink\n");
	});

	it("updates symlink targets without replacing the symlink and rejects symlink loops", async () => {
		const realFile = path.join(tempDir, "real.txt");
		const symFile = path.join(tempDir, "link.txt");
		writeFileSync(realFile, "before\n");
		symlinkSync(realFile, symFile);

		await atomicWriteFile(symFile, "after\n");
		expect(lstatSync(symFile).isSymbolicLink()).toBe(true);
		expect(readFileSync(realFile, "utf8")).toBe("after\n");

		const loopA = path.join(tempDir, "loop-a");
		const loopB = path.join(tempDir, "loop-b");
		symlinkSync(loopB, loopA);
		symlinkSync(loopA, loopB);
		await expect(atomicWriteFile(loopA, "nope")).rejects.toThrow(/symbolic links/i);
	});

	it("rejects cross-process concurrent modification via expectedIdentity in the edit tool", async () => {
		const filePath = path.join(tempDir, "shared.ts");
		writeFileSync(filePath, "export const value = 1;\n");

		const idBefore = await captureFileIdentity(filePath);
		expect(idBefore).toBeDefined();
		expect(sameFileIdentity(idBefore!, idBefore!)).toBe(true);

		const editTool = createEditTool(tempDir, {
			beforeCommit: (absPath) => {
				writeFileSync(absPath, "export const value = 999; // external process edit\n");
			},
		});

		await expect(
			editTool.execute("call-1", { path: "shared.ts", edits: [{ oldText: "value = 1", newText: "value = 2" }] }),
		).rejects.toThrow(/modified concurrently/i);

		expect(readFileSync(filePath, "utf8")).toBe("export const value = 999; // external process edit\n");
		expect(orphanTemps(tempDir)).toEqual([]);
	});

	it("writes new files cleanly through createWriteTool using atomicWriteFile", async () => {
		const writeTool = createWriteTool(tempDir);
		await writeTool.execute("call-w1", { path: "nested/hello.txt", content: "atomic content\n" });
		expect(readFileSync(path.join(tempDir, "nested/hello.txt"), "utf8")).toBe("atomic content\n");
		expect(orphanTemps(path.join(tempDir, "nested"))).toEqual([]);
	});
});

describe("LSP actions strict TextEdit validation and transactional rollback (Achado 04)", () => {
	it("rejects out-of-bounds positions, inverted ranges (end < start), and overlapping TextEdits", () => {
		const content = "const alpha = 1;\nconst beta = 2;\n";

		expect(() =>
			applyTextEdits(content, [
				{
					range: { start: { line: 0, character: 10 }, end: { line: 0, character: 5 } },
					newText: "bad",
				},
			]),
		).toThrow(/precedes start/i);

		expect(() =>
			applyTextEdits(content, [
				{
					range: { start: { line: 5, character: 0 }, end: { line: 5, character: 1 } },
					newText: "oob",
				},
			]),
		).toThrow(/out of bounds/i);

		expect(() =>
			applyTextEdits(content, [
				{
					range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
					newText: "first",
				},
				{
					range: { start: { line: 0, character: 9 }, end: { line: 0, character: 13 } },
					newText: "overlap",
				},
			]),
		).toThrow(/Overlapping LSP TextEdits/i);

		// Valid non-overlapping edits succeed
		const updated = applyTextEdits(content, [
			{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } }, newText: "gamma" },
			{ range: { start: { line: 1, character: 6 }, end: { line: 1, character: 10 } }, newText: "delta" },
		]);
		expect(updated).toBe("const gamma = 1;\nconst delta = 2;\n");
	});

	it("clamps a character past the line length to the line end, and a line == lineCount to end of file", () => {
		const content = "const a = 1;\nconst b = 2;";
		const at = (line: number, character: number) => ({ line, character });
		expect(applyTextEdits(content, [{ range: { start: at(0, 99), end: at(0, 100) }, newText: "!" }])).toBe(
			"const a = 1;!\nconst b = 2;",
		);
		expect(applyTextEdits(content, [{ range: { start: at(2, 0), end: at(2, 0) }, newText: "\n// end" }])).toBe(
			"const a = 1;\nconst b = 2;\n// end",
		);
		expect(() => applyTextEdits(content, [{ range: { start: at(3, 0), end: at(3, 0) }, newText: "x" }])).toThrow(
			/out of bounds/i,
		);
		// An inverted range still throws, even when the clamp would make it empty.
		expect(() => applyTextEdits(content, [{ range: { start: at(0, 99), end: at(0, 5) }, newText: "x" }])).toThrow(
			/precedes start/i,
		);
	});

	it("reports the files it could not restore when a rollback write fails, keeping the original error as cause", async () => {
		const ws = path.join(tempDir, "ws-rollback");
		mkdirSync(ws, { recursive: true });
		const fileA = path.join(ws, "a.ts");
		const fileB = path.join(ws, "b.ts");
		writeFileSync(fileA, "export const foo = 1;\n");
		writeFileSync(fileB, "export const bar = 2;\n");
		const range = { start: { line: 0, character: 13 }, end: { line: 0, character: 16 } };
		const plan = planWorkspaceEdit(
			{
				changes: {
					[pathToFileURL(fileA).href]: [{ range, newText: "baz" }],
					[pathToFileURL(fileB).href]: [{ range, newText: "baz" }],
				},
			},
			ws,
		);
		if (plan.kind !== "ok") throw new Error(`unexpected refusal: ${plan.reason}`);
		const error = await applyPlan(plan, ws, {
			beforeCommitFile: (fp) => {
				if (fp !== fileB) return;
				// Make the rollback of a.ts fail: a directory sits where the file must be rewritten.
				rmSync(fileA);
				mkdirSync(fileA);
				throw new Error("simulated disk error on second file");
			},
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("a.ts");
		expect((error as Error).message).toMatch(/not restored/i);
		expect(((error as Error).cause as Error).message).toBe("simulated disk error on second file");
	});

	it("rolls back all earlier files in reverse order if a later file fails to commit in applyPlan", async () => {
		const ws = path.join(tempDir, "ws");
		mkdirSync(ws, { recursive: true });
		const fileA = path.join(ws, "a.ts");
		const fileB = path.join(ws, "b.ts");
		writeFileSync(fileA, "export const foo = 1;\n");
		writeFileSync(fileB, "export const bar = foo + 1;\n");
		chmodSync(fileA, 0o750);

		const edit = {
			changes: {
				[pathToFileURL(fileA).href]: [
					{ range: { start: { line: 0, character: 13 }, end: { line: 0, character: 16 } }, newText: "baz" },
				],
				[pathToFileURL(fileB).href]: [
					{ range: { start: { line: 0, character: 19 }, end: { line: 0, character: 22 } }, newText: "baz" },
				],
			},
		};

		const plan = planWorkspaceEdit(edit, ws);
		if (plan.kind !== "ok") throw new Error(`unexpected refusal: ${plan.reason}`);

		await expect(
			applyPlan(plan, ws, {
				beforeCommitFile: (fp) => {
					if (fp === fileB) throw new Error("simulated disk error on second file");
				},
			}),
		).rejects.toThrow("simulated disk error on second file");

		// File A was already committed, then rolled back cleanly with original content and permissions; no .tmp files remain.
		expect(readFileSync(fileA, "utf8")).toBe("export const foo = 1;\n");
		expect(readFileSync(fileB, "utf8")).toBe("export const bar = foo + 1;\n");
		expect(statSync(fileA).mode & 0o777).toBe(0o750);
		expect(orphanTemps(ws)).toEqual([]);
	});

	it("writes nothing when a later file has an invalid edit (validated before the first commit)", async () => {
		const ws = path.join(tempDir, "ws-invalid");
		mkdirSync(ws, { recursive: true });
		const fileA = path.join(ws, "a.ts");
		const fileB = path.join(ws, "b.ts");
		writeFileSync(fileA, "export const foo = 1;\n");
		writeFileSync(fileB, "export const bar = 2;\n");
		const plan = planWorkspaceEdit(
			{
				changes: {
					[pathToFileURL(fileA).href]: [
						{ range: { start: { line: 0, character: 13 }, end: { line: 0, character: 16 } }, newText: "baz" },
					],
					[pathToFileURL(fileB).href]: [
						{ range: { start: { line: 9, character: 0 }, end: { line: 9, character: 1 } }, newText: "oob" },
					],
				},
			},
			ws,
		);
		if (plan.kind !== "ok") throw new Error(`unexpected refusal: ${plan.reason}`);
		await expect(applyPlan(plan, ws)).rejects.toThrow(/out of bounds/i);
		expect(readFileSync(fileA, "utf8")).toBe("export const foo = 1;\n");
		expect(readFileSync(fileB, "utf8")).toBe("export const bar = 2;\n");
	});
});
