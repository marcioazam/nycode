import {
	chmodSync,
	linkSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	atomicWriteFile,
	atomicWriteFileSync,
	backupCorruptFileOnceSync,
	captureFileIdentity,
	sameFileIdentity,
} from "../../src/fs/atomic-write.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-atomic-write-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("atomicWriteFileSync", () => {
	// F22-015: the sync writer used to replace a symlink loop with a regular file (the async one fails closed).
	it("fails closed on a symlink loop and keeps the link", () => {
		const a = join(dir, "a");
		const b = join(dir, "b");
		symlinkSync(b, a);
		symlinkSync(a, b);
		expect(() => atomicWriteFileSync(a, "x")).toThrow(/ELOOP/);
		expect(lstatSync(a).isSymbolicLink()).toBe(true);
		expect(readdirSync(dir).sort()).toEqual(["a", "b"]);
	});

	it("writes bytes and strings, creating a new file with newFileMode minus the umask", () => {
		const bytes = join(dir, "bytes.bin");
		atomicWriteFileSync(bytes, new Uint8Array([1, 2, 3]));
		expect([...readFileSync(bytes)]).toEqual([1, 2, 3]);
		const secret = join(dir, "secret.json");
		atomicWriteFileSync(secret, "{}", { newFileMode: 0o600 });
		expect(statSync(secret).mode & 0o777).toBe(0o600);
	});

	it("keeps the mode of an existing file and applies an explicit mode past the umask", () => {
		const path = join(dir, "f.txt");
		writeFileSync(path, "old");
		chmodSync(path, 0o640);
		atomicWriteFileSync(path, "new", { newFileMode: 0o600 });
		expect(statSync(path).mode & 0o777).toBe(0o640);
		atomicWriteFileSync(path, "newer", { mode: 0o664 });
		expect(statSync(path).mode & 0o777).toBe(0o664);
		expect(readFileSync(path, "utf-8")).toBe("newer");
	});

	it("removes the temp file when the directory does not exist", () => {
		expect(() => atomicWriteFileSync(join(dir, "missing", "f"), "x")).toThrow();
		expect(readdirSync(dir)).toEqual([]);
	});
});

describe("atomicWriteFile", () => {
	it("replaces content, keeps the mode and leaves no temp file", async () => {
		const path = join(dir, "f.txt");
		writeFileSync(path, "old");
		chmodSync(path, 0o750);
		await atomicWriteFile(path, "new");
		expect(readFileSync(path, "utf-8")).toBe("new");
		expect(statSync(path).mode & 0o777).toBe(0o750);
		expect(readdirSync(dir)).toEqual(["f.txt"]);
	});

	it("writes through a symlink and keeps the link", async () => {
		const target = join(dir, "target.txt");
		writeFileSync(target, "old");
		const link = join(dir, "link.txt");
		symlinkSync(target, link);
		await atomicWriteFile(link, "new");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf-8")).toBe("new");
	});

	it("rewrites a hardlinked file in place so the other link sees the new content", async () => {
		const path = join(dir, "a.txt");
		const other = join(dir, "b.txt");
		writeFileSync(path, "old");
		linkSync(path, other);
		await atomicWriteFile(path, "new");
		expect(readFileSync(other, "utf-8")).toBe("new");
		expect(statSync(path).ino).toBe(statSync(other).ino);
	});

	it("rejects the write when the file changed after the identity was captured", async () => {
		const path = join(dir, "f.txt");
		writeFileSync(path, "one");
		const identity = await captureFileIdentity(path);
		if (!identity) throw new Error("the file exists, so it has an identity");
		writeFileSync(path, "two-longer");
		await expect(atomicWriteFile(path, "mine", { expectedIdentity: identity })).rejects.toThrow(
			/modified concurrently/,
		);
		expect(readFileSync(path, "utf-8")).toBe("two-longer");
		expect(readdirSync(dir)).toEqual(["f.txt"]);
		const now = await captureFileIdentity(path);
		expect(now !== undefined && sameFileIdentity(now, identity)).toBe(false);
	});

	it("reports no identity for a file that does not exist yet", async () => {
		expect(await captureFileIdentity(join(dir, "nope"))).toBeUndefined();
	});

	it("removes the temp file when the beforeRename hook fails", async () => {
		const path = join(dir, "f.txt");
		writeFileSync(path, "old");
		await expect(
			atomicWriteFile(path, "new", {
				beforeRename: () => {
					throw new Error("hook failed");
				},
			}),
		).rejects.toThrow("hook failed");
		expect(readFileSync(path, "utf-8")).toBe("old");
		expect(readdirSync(dir)).toEqual(["f.txt"]);
	});
});

describe("backupCorruptFileOnceSync", () => {
	it("copies a corrupt file once and ignores a missing one", () => {
		const path = join(dir, "settings.json");
		expect(backupCorruptFileOnceSync(path)).toBeUndefined();
		writeFileSync(path, "{broken");
		const backup = backupCorruptFileOnceSync(path);
		if (backup === undefined) throw new Error("a corrupt file is backed up");
		expect(backup).toMatch(/settings\.json\.corrupt-\d+$/);
		expect(readFileSync(backup, "utf-8")).toBe("{broken");
		expect(backupCorruptFileOnceSync(path)).toBeUndefined();
	});
});
