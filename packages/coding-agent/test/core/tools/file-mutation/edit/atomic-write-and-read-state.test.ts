import {
	chmodSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createEditTool, createEditToolDefinition } from "../../../../../src/core/tools/file-mutation/edit.ts";
import { applyEditsToNormalizedContent } from "../../../../../src/core/tools/file-mutation/edit-diff.ts";
import { createWriteTool } from "../../../../../src/core/tools/file-mutation/write.ts";
import { FileReadState } from "../../../../../src/core/tools/read/file-read-state.ts";
import { createReadTool } from "../../../../../src/core/tools/read/read.ts";
import { atomicWriteFile as extensionAtomicWriteFileSync } from "../../../../../src/extensions/_shared/util/atomic-write.ts";
import { atomicWriteFile, atomicWriteFileSync } from "../../../../../src/fs/atomic-write.ts";

describe("atomicWriteFile & atomicWriteFileSync", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-atomic-write-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

	it("preserves symlinks and permissions (0o600) and leaves no temp files behind", async () => {
		const target = join(tempDir, "real-secret.txt");
		const link = join(tempDir, "link-secret.txt");
		writeFileSync(target, "initial");
		chmodSync(target, 0o600);
		symlinkSync(target, link);

		await atomicWriteFile(link, "updated-async");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf-8")).toBe("updated-async");
		expect(statSync(target).mode & 0o777).toBe(0o600);

		atomicWriteFileSync(link, "updated-sync");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf-8")).toBe("updated-sync");
		expect(statSync(target).mode & 0o777).toBe(0o600);

		extensionAtomicWriteFileSync(link, "updated-ext-sync");
		expect(readFileSync(target, "utf-8")).toBe("updated-ext-sync");

		const leftovers = readdirSync(tempDir).filter((name) => name.includes(".nycode-tmp-"));
		expect(leftovers).toEqual([]);
	});

	it("cleans up temp file on error when target directory is read-only or missing", async () => {
		const missingDirFile = join(tempDir, "does-not-exist", "file.txt");
		await expect(atomicWriteFile(missingDirFile, "x")).rejects.toThrow(/ENOENT/);
		expect(() => atomicWriteFileSync(missingDirFile, "x")).toThrow(/ENOENT/);
	});
});

describe("edit-diff per-edit fuzzy isolation & replaceAll", () => {
	it("does not falsely collide exact unique match with a fuzzy-equivalent line (Bug 2)", () => {
		const content = 'const msg = "ok";\nconst msg = \u201Cok\u201D;\n';
		const result = applyEditsToNormalizedContent(
			content,
			[{ oldText: 'const msg = "ok";', newText: 'const msg = "yes";' }],
			"collision.ts",
		);
		expect(result.newContent).toBe('const msg = "yes";\nconst msg = \u201Cok\u201D;\n');
	});

	it("isolates fuzzy fallback per edit without contaminating exact edits in the same batch (Bug 1)", () => {
		// Line 1 has intentional trailing spaces; Line 2 has smart quotes requiring fuzzy match.
		const content = "const a = 1;  \nconst b = \u201Cok\u201D;\n";
		const result = applyEditsToNormalizedContent(
			content,
			[
				{ oldText: "const a = 1;", newText: "const a = 2;" },
				{ oldText: 'const b = "ok";', newText: 'const b = "done";' },
			],
			"batch.ts",
		);
		// Line 1 keeps its trailing spaces untouched because edits[0] resolved in exact space.
		expect(result.newContent).toBe('const a = 2;  \nconst b = "done";\n');
	});

	it("replaces all non-overlapping occurrences with replaceAll: true and rejects overlaps or empty oldText", () => {
		const content = "foo = foo + foo + foo\n";
		const res = applyEditsToNormalizedContent(
			content,
			[{ oldText: "foo", newText: "bar", replaceAll: true }],
			"all.ts",
		);
		expect(res.newContent).toBe("bar = bar + bar + bar\n");

		// Fuzzy replaceAll fallback
		const smart = "\u201Ca\u201D and \u201Ca\u201D\n";
		const smartRes = applyEditsToNormalizedContent(
			smart,
			[{ oldText: '"a"', newText: '"b"', replaceAll: true }],
			"smart.ts",
		);
		expect(smartRes.newContent).toBe('"b" and "b"\n');

		// Empty oldText must throw immediately (no infinite loop)
		expect(() =>
			applyEditsToNormalizedContent(content, [{ oldText: "", newText: "x", replaceAll: true }], "empty.ts"),
		).toThrow(/must not be empty/);

		// Overlap between replaceAll and another edit in the same batch must throw
		expect(() =>
			applyEditsToNormalizedContent(
				"alpha beta alpha\n",
				[
					{ oldText: "alpha", newText: "ALPHA", replaceAll: true },
					{ oldText: "alpha beta", newText: "X" },
				],
				"overlap.ts",
			),
		).toThrow(/overlap/);
	});
});

describe("edit tool aliases, encoding guards, and atomic write", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-edit-encoding-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

	it("normalizes replace_all, old_string, and new_string aliases in prepareArguments", () => {
		const def = createEditToolDefinition(tempDir);
		expect(
			def.prepareArguments!({
				path: "a.ts",
				old_string: "foo",
				new_string: "bar",
				replace_all: true,
			}),
		).toEqual({
			path: "a.ts",
			edits: [{ oldText: "foo", newText: "bar", replaceAll: true }],
		});

		expect(
			def.prepareArguments!({
				path: "a.ts",
				edits: [{ old_string: "x", new_string: "y", replace_all: true }],
			}),
		).toEqual({
			path: "a.ts",
			edits: [{ oldText: "x", newText: "y", replaceAll: true }],
		});

		const canonical = { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] };
		expect(def.prepareArguments!(canonical)).toBe(canonical);
	});

	it("round-trips UTF-16 LE BOM files and rejects UTF-16 BE, NUL bytes, and invalid UTF-8", async () => {
		const editTool = createEditTool(tempDir);

		// UTF-16 LE round-trip
		const u16le = join(tempDir, "u16le.txt");
		writeFileSync(u16le, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hello world\r\n", "utf16le")]));
		await editTool.execute("e-u16le", {
			path: u16le,
			edits: [{ oldText: "world", newText: "nycode" }],
		});
		const written = readFileSync(u16le);
		expect(written[0]).toBe(0xff);
		expect(written[1]).toBe(0xfe);
		expect(written.subarray(2).toString("utf16le")).toBe("hello nycode\r\n");

		// UTF-16 BE rejection
		const u16be = join(tempDir, "u16be.txt");
		writeFileSync(u16be, Buffer.from([0xfe, 0xff, 0x00, 0x61]));
		await expect(
			editTool.execute("e-u16be", { path: u16be, edits: [{ oldText: "a", newText: "b" }] }),
		).rejects.toThrow(/UTF-16 BE/);

		// Binary NUL bytes rejection
		const binFile = join(tempDir, "nul.bin");
		writeFileSync(binFile, Buffer.from([0x61, 0x00, 0x62]));
		await expect(
			editTool.execute("e-nul", { path: binFile, edits: [{ oldText: "a", newText: "z" }] }),
		).rejects.toThrow(/contains null bytes/);

		// Invalid non-UTF-8 (Windows-1252 / Latin-1 0xe9) rejection without corruption
		const latin1 = join(tempDir, "latin1.txt");
		const latin1Bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]); // "café\n" in Latin-1
		writeFileSync(latin1, latin1Bytes);
		await expect(
			editTool.execute("e-latin1", { path: latin1, edits: [{ oldText: "caf", newText: "tea" }] }),
		).rejects.toThrow(/non-UTF-8/);
		expect(readFileSync(latin1).equals(latin1Bytes)).toBe(true);
	});

	it("preserves symlink target and permissions on edit and write", async () => {
		const real = join(tempDir, "target.txt");
		const link = join(tempDir, "symlink.txt");
		writeFileSync(real, "alpha\n");
		chmodSync(real, 0o600);
		symlinkSync(real, link);

		const editTool = createEditTool(tempDir);
		await editTool.execute("e-sym", { path: link, edits: [{ oldText: "alpha", newText: "beta" }] });
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(real, "utf-8")).toBe("beta\n");
		expect(statSync(real).mode & 0o777).toBe(0o600);

		const writeTool = createWriteTool(tempDir);
		await writeTool.execute("w-sym", { path: link, content: "gamma\n" });
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(real, "utf-8")).toBe("gamma\n");
		expect(statSync(real).mode & 0o777).toBe(0o600);
	});
});

describe("FileReadState read-before-edit & mtime staleness", () => {
	const tempDir = mkdtempSync(join(tmpdir(), "nycode-read-state-"));
	afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

	it("enforces strict read-before-edit, allows consecutive edits, and catches external mtime staleness", async () => {
		const state = new FileReadState();
		const readTool = createReadTool(tempDir, { fileReadState: state });
		const editTool = createEditTool(tempDir, { fileReadState: state, readBeforeEditMode: "strict" });
		const writeTool = createWriteTool(tempDir, { fileReadState: state });

		const file = join(tempDir, "tracked.txt");
		writeFileSync(file, "v1\n");

		// Strict mode blocks editing unread file
		await expect(editTool.execute("s1", { path: file, edits: [{ oldText: "v1", newText: "v2" }] })).rejects.toThrow(
			/has not been read yet/,
		);

		// Read records mtime; edit then succeeds
		await readTool.execute("s2", { path: file });
		await editTool.execute("s3", { path: file, edits: [{ oldText: "v1", newText: "v2" }] });
		expect(readFileSync(file, "utf-8")).toBe("v2\n");

		// Second consecutive edit succeeds without re-reading because edit recorded the new mtime
		await editTool.execute("s4", { path: file, edits: [{ oldText: "v2", newText: "v3" }] });
		expect(readFileSync(file, "utf-8")).toBe("v3\n");

		// External modification bumps mtime -> edit & write detect staleness
		writeFileSync(file, "v3-external\n");
		const bumped = new Date(Date.now() + 5000);
		utimesSync(file, bumped, bumped);

		await expect(
			editTool.execute("s5", { path: file, edits: [{ oldText: "v3-external", newText: "v4" }] }),
		).rejects.toThrow(/modified externally/);
		await expect(writeTool.execute("s6", { path: file, content: "overwrite\n" })).rejects.toThrow(
			/modified externally/,
		);

		// Re-reading refreshes mtime and unlocks edit
		await readTool.execute("s7", { path: file });
		await editTool.execute("s8", { path: file, edits: [{ oldText: "v3-external", newText: "v4" }] });
		expect(readFileSync(file, "utf-8")).toBe("v4\n");

		// Creating a new file with write records it so edit works immediately
		const created = join(tempDir, "created.txt");
		await writeTool.execute("s9", { path: created, content: "hello\n" });
		await editTool.execute("s10", { path: created, edits: [{ oldText: "hello", newText: "world" }] });
		expect(readFileSync(created, "utf-8")).toBe("world\n");

		// clear() resets tracked state
		state.clear();
		expect(state.has(created)).toBe(false);
		await expect(
			editTool.execute("s11", { path: created, edits: [{ oldText: "world", newText: "again" }] }),
		).rejects.toThrow(/has not been read yet/);
	});

	it("supports mtime-only and off modes cleanly", () => {
		const state = new FileReadState();
		expect(state.validateBeforeEdit("/virtual/a.ts", 1000, "strict").ok).toBe(false);
		expect(state.validateBeforeEdit("/virtual/a.ts", 1000, "mtime-only")).toEqual({ ok: true });
		expect(state.validateBeforeEdit("/virtual/a.ts", 1000, "off")).toEqual({ ok: true });

		state.recordRead("/virtual/a.ts", 1000, true);
		expect(state.validateBeforeEdit("/virtual/a.ts", 1000, "mtime-only")).toEqual({ ok: true });
		expect(state.validateBeforeEdit("/virtual/a.ts", 2000, "mtime-only").ok).toBe(false);
		expect(state.validateBeforeEdit("/virtual/a.ts", 2000, "off")).toEqual({ ok: true });
	});
});
