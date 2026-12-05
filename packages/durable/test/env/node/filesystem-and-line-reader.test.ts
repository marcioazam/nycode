// NodeExecutionEnv's filesystem and text line reader.

import { execFileSync } from "node:child_process";
import { access, type FileHandle, realpath, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@nycode/chord/context";
import { describe, expect, it, vi } from "vitest";
import { FileError, getOrThrow } from "../../../src/env/index.ts";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import { abortedContext, createTempDir, fileHandlePrototype, tempDirs } from "./node-test-support.ts";

describe("NodeExecutionEnv filesystem", () => {
	it("reads, writes, lists, and removes files and directories", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		expect(getOrThrow(await env.absolutePath("nested/child", BACKGROUND_CONTEXT))).toBe(join(root, "nested/child"));
		expect(getOrThrow(await env.joinPath([root, "nested", "child"], BACKGROUND_CONTEXT))).toBe(
			join(root, "nested", "child"),
		);
		getOrThrow(await env.createDir("nested/child", undefined, BACKGROUND_CONTEXT));
		getOrThrow(await env.writeFile("nested/child/file.txt", "hel", BACKGROUND_CONTEXT));
		getOrThrow(await env.appendFile("nested/child/file.txt", "lo", BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.readTextFile("nested/child/file.txt", BACKGROUND_CONTEXT))).toBe("hello");
		expect(getOrThrow(await env.readTextLines("nested/child/file.txt", { maxLines: 1 }, BACKGROUND_CONTEXT))).toEqual(
			["hello"],
		);
		expect(
			Buffer.from(getOrThrow(await env.readBinaryFile("nested/child/file.txt", BACKGROUND_CONTEXT))).toString(
				"utf8",
			),
		).toBe("hello");

		const entries = getOrThrow(await env.listDir("nested/child", BACKGROUND_CONTEXT));
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			name: "file.txt",
			path: join(root, "nested/child/file.txt"),
			kind: "file",
			size: 5,
		});
		expect(typeof entries[0]!.mtimeMs).toBe("number");

		expect(getOrThrow(await env.exists("nested/child/file.txt", BACKGROUND_CONTEXT))).toBe(true);
		getOrThrow(await env.remove("nested/child/file.txt", undefined, BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.exists("nested/child/file.txt", BACKGROUND_CONTEXT))).toBe(false);
	});

	it("expands home-relative paths and file URLs", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		expect(getOrThrow(await env.absolutePath("~/nycode-node-env-test", BACKGROUND_CONTEXT))).toBe(
			join(homedir(), "nycode-node-env-test"),
		);
		const filePath = join(root, "file with spaces.txt");
		expect(getOrThrow(await env.absolutePath(pathToFileURL(filePath).href, BACKGROUND_CONTEXT))).toBe(filePath);
	});

	it("returns fileInfo for files, directories, and symlinks without following symlinks", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.createDir("dir", { recursive: true }, BACKGROUND_CONTEXT));
		getOrThrow(await env.writeFile("dir/file.txt", "hello", BACKGROUND_CONTEXT));
		await symlink(join(root, "dir/file.txt"), join(root, "file-link"));
		await symlink(join(root, "dir"), join(root, "dir-link"));

		expect(getOrThrow(await env.fileInfo("dir", BACKGROUND_CONTEXT))).toMatchObject({
			name: "dir",
			path: join(root, "dir"),
			kind: "directory",
		});
		expect(getOrThrow(await env.fileInfo("dir/file.txt", BACKGROUND_CONTEXT))).toMatchObject({
			name: "file.txt",
			path: join(root, "dir/file.txt"),
			kind: "file",
			size: 5,
		});
		expect(getOrThrow(await env.fileInfo("file-link", BACKGROUND_CONTEXT))).toMatchObject({
			name: "file-link",
			path: join(root, "file-link"),
			kind: "symlink",
		});
		expect(getOrThrow(await env.fileInfo("dir-link", BACKGROUND_CONTEXT))).toMatchObject({
			name: "dir-link",
			path: join(root, "dir-link"),
			kind: "symlink",
		});
		expect(getOrThrow(await env.canonicalPath("file-link", BACKGROUND_CONTEXT))).toBe(
			await realpath(join(root, "dir/file.txt")),
		);
	});

	it("lists symlinks as symlinks", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("target.txt", "hello", BACKGROUND_CONTEXT));
		await symlink(join(root, "target.txt"), join(root, "link.txt"));

		const entries = getOrThrow(await env.listDir(".", BACKGROUND_CONTEXT));
		expect(
			entries.map((entry) => ({ name: entry.name, kind: entry.kind })).sort((a, b) => a.name.localeCompare(b.name)),
		).toEqual([
			{ name: "link.txt", kind: "symlink" },
			{ name: "target.txt", kind: "file" },
		]);
	});

	it("stops reading text lines at the requested limit", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "one\ntwo\nthree", BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.readTextLines("file.txt", { maxLines: 1 }, BACKGROUND_CONTEXT))).toEqual(["one"]);
	});

	it("returns FileError for missing paths and keeps exists false for missing paths", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const info = await env.fileInfo("missing.txt", BACKGROUND_CONTEXT);
		expect(info.ok).toBe(false);
		if (!info.ok) {
			expect(info.error).toBeInstanceOf(FileError);
			expect(info.error).toMatchObject({
				name: "FileError",
				code: "not_found",
				path: join(root, "missing.txt"),
			});
		}
		expect(getOrThrow(await env.exists("missing.txt", BACKGROUND_CONTEXT))).toBe(false);
	});

	it("returns FileError for listing non-directories", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "hello", BACKGROUND_CONTEXT));
		const result = await env.listDir("file.txt", BACKGROUND_CONTEXT);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toBeInstanceOf(FileError);
			expect(result.error).toMatchObject({ code: "not_directory" });
		}
	});

	it("appends to new files and creates parent directories", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.appendFile("new/nested/file.txt", "a", BACKGROUND_CONTEXT));
		getOrThrow(await env.appendFile("new/nested/file.txt", "b", BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.readTextFile("new/nested/file.txt", BACKGROUND_CONTEXT))).toBe("ab");
	});

	it("atomically renames a file and replaces the destination", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("source.txt", "new", BACKGROUND_CONTEXT));
		getOrThrow(await env.writeFile("destination.txt", "old", BACKGROUND_CONTEXT));

		getOrThrow(await env.renameFile("source.txt", "destination.txt", BACKGROUND_CONTEXT));

		expect(getOrThrow(await env.exists("source.txt", BACKGROUND_CONTEXT))).toBe(false);
		expect(getOrThrow(await env.readTextFile("destination.txt", BACKGROUND_CONTEXT))).toBe("new");
	});

	it("reports the source path when rename fails because the source is missing", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("destination.txt", "unchanged", BACKGROUND_CONTEXT));

		const result = await env.renameFile("missing-source.txt", "destination.txt", BACKGROUND_CONTEXT);

		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "not_found",
				path: join(root, "missing-source.txt"),
			},
		});
		expect(getOrThrow(await env.readTextFile("destination.txt", BACKGROUND_CONTEXT))).toBe("unchanged");
	});

	it("creates temporary directories and files", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const tempDir = getOrThrow(await env.createTempDir("node-env-test-", BACKGROUND_CONTEXT));
		tempDirs.push(tempDir);
		await expect(access(tempDir)).resolves.toBeUndefined();
		const tempFile = getOrThrow(await env.createTempFile({ prefix: "prefix-", suffix: ".txt" }, BACKGROUND_CONTEXT));
		tempDirs.push(join(tempFile, ".."));
		await expect(access(tempFile)).resolves.toBeUndefined();
		expect(tempFile.endsWith(".txt")).toBe(true);
		expect(getOrThrow(await env.readTextFile(tempFile, BACKGROUND_CONTEXT))).toBe("");
	});

	it("honors createDir recursive false and remove recursive/force options", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const createResult = await env.createDir("missing/child", { recursive: false }, BACKGROUND_CONTEXT);
		expect(createResult.ok).toBe(false);
		if (!createResult.ok) expect(createResult.error).toMatchObject({ code: "not_found" });

		getOrThrow(await env.writeFile("dir/child/file.txt", "hello", BACKGROUND_CONTEXT));
		const removeDirectory = await env.remove("dir", { recursive: false }, BACKGROUND_CONTEXT);
		expect(removeDirectory.ok).toBe(false);
		getOrThrow(await env.remove("dir", { recursive: true }, BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.exists("dir", BACKGROUND_CONTEXT))).toBe(false);

		const removeMissing = await env.remove("missing", { force: false }, BACKGROUND_CONTEXT);
		expect(removeMissing.ok).toBe(false);
		getOrThrow(await env.remove("missing", { force: true }, BACKGROUND_CONTEXT));
	});

	it("returns aborted results without side effects for pre-aborted file operations", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "hello", BACKGROUND_CONTEXT));
		const context = abortedContext();

		const results = await Promise.all([
			env.readTextFile("file.txt", context),
			env.readTextLines("file.txt", undefined, context),
			env.readBinaryFile("file.txt", context),
			env.openTextLineReader("file.txt", context),
			env.writeFile("other.txt", "hello", context),
			env.appendFile("file.txt", " world", context),
			env.truncateFile("file.txt", 1, context),
			env.flushFile("file.txt", context),
			env.flushDir(".", context),
			env.renameFile("file.txt", "renamed.txt", context),
			env.fileInfo("file.txt", context),
			env.listDir(".", context),
			env.canonicalPath("file.txt", context),
			env.exists("file.txt", context),
			env.createDir("dir", undefined, context),
			env.remove("file.txt", undefined, context),
			env.createTempDir(undefined, context),
			env.createTempFile(undefined, context),
		]);
		for (const result of results) {
			expect(result).toMatchObject({ ok: false, error: { code: "aborted" } });
		}
		expect(getOrThrow(await env.readTextFile("file.txt", BACKGROUND_CONTEXT))).toBe("hello");
		expect(getOrThrow(await env.listDir(".", BACKGROUND_CONTEXT)).map((entry) => entry.name)).toEqual(["file.txt"]);
	});

	it("truncates and extends files to exact byte sizes", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const bytes = new Uint8Array([0x61, 0xc3, 0xa9, 0x0a, 0x62, 0x0a]);
		getOrThrow(await env.writeFile("file.bin", bytes, BACKGROUND_CONTEXT));

		// Truncation is byte-exact even when the boundary splits a UTF-8 sequence.
		getOrThrow(await env.truncateFile("file.bin", 2, BACKGROUND_CONTEXT));
		expect([...getOrThrow(await env.readBinaryFile("file.bin", BACKGROUND_CONTEXT))]).toEqual([0x61, 0xc3]);

		getOrThrow(await env.truncateFile("file.bin", 4, BACKGROUND_CONTEXT));
		expect([...getOrThrow(await env.readBinaryFile("file.bin", BACKGROUND_CONTEXT))]).toEqual([0x61, 0xc3, 0, 0]);

		getOrThrow(await env.truncateFile("file.bin", 0, BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.fileInfo("file.bin", BACKGROUND_CONTEXT)).size).toBe(0);
	});

	it("rejects invalid truncation sizes and never creates missing files", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "hello", BACKGROUND_CONTEXT));
		for (const size of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
			expect(await env.truncateFile("file.txt", size, BACKGROUND_CONTEXT)).toMatchObject({
				ok: false,
				error: { code: "invalid", path: join(root, "file.txt") },
			});
		}
		expect(getOrThrow(await env.readTextFile("file.txt", BACKGROUND_CONTEXT))).toBe("hello");

		expect(await env.truncateFile("missing.txt", 0, BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_found", path: join(root, "missing.txt") },
		});
		expect(getOrThrow(await env.exists("missing.txt", BACKGROUND_CONTEXT))).toBe(false);
	});

	it("flushes existing files without changing content and reports missing paths", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "durable", BACKGROUND_CONTEXT));
		getOrThrow(await env.flushFile("file.txt", BACKGROUND_CONTEXT));
		expect(getOrThrow(await env.readTextFile("file.txt", BACKGROUND_CONTEXT))).toBe("durable");

		expect(await env.flushFile("missing.txt", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_found", path: join(root, "missing.txt") },
		});
		expect(getOrThrow(await env.exists("missing.txt", BACKGROUND_CONTEXT))).toBe(false);

		getOrThrow(await env.createDir("dir", undefined, BACKGROUND_CONTEXT));
		expect(await env.flushFile("dir", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "is_directory" },
		});
	});

	it("flushes a directory, and refuses a file and a missing path", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.createDir("dir", undefined, BACKGROUND_CONTEXT));
		getOrThrow(await env.writeFile("dir/file.txt", "durable", BACKGROUND_CONTEXT));
		const prototype = await fileHandlePrototype(join(root, "dir", "file.txt"));
		const originalSync = prototype.sync;
		const synced: FileHandle[] = [];
		const kinds: string[] = [];
		const sync = vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
			synced.push(this);
			kinds.push((await this.stat()).isDirectory() ? "directory" : "file");
			return Reflect.apply(originalSync, this, []);
		});
		try {
			getOrThrow(await env.flushDir("dir", BACKGROUND_CONTEXT));
			// Synced through the directory's own handle, closed afterwards.
			expect(kinds).toEqual(["directory"]);
			expect(synced[0]?.fd).toBe(-1);
		} finally {
			sync.mockRestore();
		}
		expect(await env.flushDir("dir/file.txt", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_directory", path: join(root, "dir", "file.txt") },
		});
		expect(await env.flushDir("missing", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_found", path: join(root, "missing") },
		});
	});

	it.skipIf(process.platform === "win32")("refuses a FIFO in flushDir at once instead of blocking on it", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		execFileSync("mkfifo", [join(root, "pipe")]);
		// Opening the path before checking its kind would block on a FIFO.
		expect(await env.flushDir("pipe", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_directory" },
		});
	});

	it("syncs through an opened handle, returns sync failures, and always closes the handle", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("file.txt", "durable", BACKGROUND_CONTEXT));
		const prototype = await fileHandlePrototype(join(root, "file.txt"));
		const originalSync = prototype.sync;
		const synced: FileHandle[] = [];
		const sync = vi.spyOn(prototype, "sync").mockImplementation(function (this: FileHandle) {
			synced.push(this);
			return Reflect.apply(originalSync, this, []);
		});

		getOrThrow(await env.flushFile("file.txt", BACKGROUND_CONTEXT));
		expect(sync).toHaveBeenCalledTimes(1);
		expect(synced[0]?.fd).toBe(-1);

		sync.mockImplementationOnce(function (this: FileHandle) {
			synced.push(this);
			return Promise.reject(Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" }));
		});
		expect(await env.flushFile("file.txt", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "unknown", path: join(root, "file.txt"), message: "EIO: i/o error, fsync" },
		});
		expect(sync).toHaveBeenCalledTimes(2);
		expect(synced[1]?.fd).toBe(-1);
	});

	it("cleanup is best-effort", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		await expect(env.cleanup(BACKGROUND_CONTEXT)).resolves.toBeUndefined();
	});
});

describe("NodeExecutionEnv text line reader", () => {
	it("reports whether each line was newline-terminated and preserves carriage returns", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("lines.txt", "one\r\n\ntwo\npartial", BACKGROUND_CONTEXT));
		const reader = getOrThrow(await env.openTextLineReader("lines.txt", BACKGROUND_CONTEXT));
		try {
			const lines = [];
			for (let line = getOrThrow(await reader.readLine(BACKGROUND_CONTEXT)); line !== undefined; ) {
				lines.push(line);
				line = getOrThrow(await reader.readLine(BACKGROUND_CONTEXT));
			}
			expect(lines).toEqual([
				{ text: "one\r", terminated: true },
				{ text: "", terminated: true },
				{ text: "two", terminated: true },
				{ text: "partial", terminated: false },
			]);
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toBeUndefined();
		} finally {
			await reader.close(BACKGROUND_CONTEXT);
		}
	});

	it("returns no lines for an empty file and one terminated empty line for a lone newline", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("empty.txt", "", BACKGROUND_CONTEXT));
		getOrThrow(await env.writeFile("newline.txt", "\n", BACKGROUND_CONTEXT));

		const empty = getOrThrow(await env.openTextLineReader("empty.txt", BACKGROUND_CONTEXT));
		expect(getOrThrow(await empty.readLine(BACKGROUND_CONTEXT))).toBeUndefined();
		await empty.close(BACKGROUND_CONTEXT);

		const newline = getOrThrow(await env.openTextLineReader("newline.txt", BACKGROUND_CONTEXT));
		expect(getOrThrow(await newline.readLine(BACKGROUND_CONTEXT))).toEqual({ text: "", terminated: true });
		expect(getOrThrow(await newline.readLine(BACKGROUND_CONTEXT))).toBeUndefined();
		await newline.close(BACKGROUND_CONTEXT);
	});

	it("decodes multi-byte characters split across read chunks and lines longer than one chunk", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		// The reader uses 64 KiB chunks; place a four-byte character across the first boundary.
		const first = `${"a".repeat(64 * 1024 - 2)}😀tail`;
		const second = "é".repeat(100_000);
		getOrThrow(await env.writeFile("large.txt", `${first}\n${second}`, BACKGROUND_CONTEXT));
		const reader = getOrThrow(await env.openTextLineReader("large.txt", BACKGROUND_CONTEXT));
		try {
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toEqual({ text: first, terminated: true });
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toEqual({ text: second, terminated: false });
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toBeUndefined();
		} finally {
			await reader.close(BACKGROUND_CONTEXT);
		}
	});

	it("rejects a read cancelled while pending without consuming its bytes", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("lines.txt", "one\ntwo\n", BACKGROUND_CONTEXT));
		const prototype = await fileHandlePrototype(join(root, "lines.txt"));
		const read = prototype.read;
		let markStarted: () => void = () => {};
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.spyOn(prototype, "read").mockImplementationOnce(async function (this: FileHandle, ...args: unknown[]) {
			markStarted();
			await gate;
			return Reflect.apply(read, this, args);
		} as unknown as FileHandle["read"]);

		const reader = getOrThrow(await env.openTextLineReader("lines.txt", BACKGROUND_CONTEXT));
		try {
			const controller = new AbortController();
			const pending = reader.readLine(withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
			await started;
			controller.abort();
			release();
			expect(await pending).toMatchObject({ ok: false, error: { code: "aborted" } });
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toEqual({ text: "one", terminated: true });
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toEqual({ text: "two", terminated: true });
			expect(getOrThrow(await reader.readLine(BACKGROUND_CONTEXT))).toBeUndefined();
		} finally {
			await reader.close(BACKGROUND_CONTEXT);
		}
	});

	it("rejects reads after close and closes idempotently", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile("lines.txt", "one\n", BACKGROUND_CONTEXT));
		const reader = getOrThrow(await env.openTextLineReader("lines.txt", BACKGROUND_CONTEXT));
		await reader.close(BACKGROUND_CONTEXT);
		await expect(reader.close(BACKGROUND_CONTEXT)).resolves.toBeUndefined();
		expect(await reader.readLine(BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "invalid", path: join(root, "lines.txt") },
		});
	});

	it("reports missing files when opening a reader", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		expect(await env.openTextLineReader("missing.txt", BACKGROUND_CONTEXT)).toMatchObject({
			ok: false,
			error: { code: "not_found", path: join(root, "missing.txt") },
		});
	});
});
