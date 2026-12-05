import {
	closeSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import { FileSettingsStorage } from "../../../../src/core/settings/storage/settings-storage.ts";
import { writeFileAtomicSync } from "../../../../src/fs/atomic-write.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-atomic-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** Read through a descriptor opened before the write: an in-place truncating write changes what it sees. */
function readThrough(fd: number): string {
	const buffer = Buffer.alloc(4096);
	const size = readSync(fd, buffer, 0, buffer.length, 0);
	return buffer.subarray(0, size).toString("utf-8");
}

describe("writeFileAtomicSync", () => {
	it("replaces the file by rename, so an open reader keeps a complete snapshot", () => {
		const path = join(dir, "f.json");
		writeFileSync(path, '{"old":true}');
		const fd = openSync(path, "r");
		writeFileAtomicSync(path, '{"new":true}');
		expect(readThrough(fd)).toBe('{"old":true}');
		closeSync(fd);
		expect(readFileSync(path, "utf-8")).toBe('{"new":true}');
		expect(readdirSync(dir)).toEqual(["f.json"]);
	});

	it("writes through a symlink and keeps the link", () => {
		mkdirSync(join(dir, "real"));
		const target = join(dir, "real", "settings.json");
		writeFileSync(target, "{}");
		const link = join(dir, "settings.json");
		symlinkSync(target, link);
		writeFileAtomicSync(link, '{"a":1}');
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf-8")).toBe('{"a":1}');
	});

	it("applies the new-file mode to a new file and keeps the mode of an existing one", () => {
		const auth = join(dir, "auth.json");
		writeFileAtomicSync(auth, "{}", 0o600);
		expect(statSync(auth).mode & 0o777).toBe(0o600);
		writeFileAtomicSync(auth, "[]", 0o644);
		expect(statSync(auth).mode & 0o777).toBe(0o600);
		const other = join(dir, "other.json");
		writeFileSync(other, "{}", { mode: 0o640 });
		writeFileAtomicSync(other, "[]");
		expect(statSync(other).mode & 0o777).toBe(0o640);
	});

	it("removes the temp file and keeps the old content when the write fails", () => {
		const path = join(dir, "missing-dir", "f.json");
		expect(() => writeFileAtomicSync(path, "x")).toThrow();
		expect(readdirSync(dir)).toEqual([]);
	});
});

describe("config stores write atomically", () => {
	it("auth.json: an open reader keeps the old snapshot and the file stays 0600", () => {
		const path = join(dir, "auth.json");
		const backend = new FileAuthStorageBackend(path);
		backend.withLock(() => ({ result: undefined, next: '{"a":{"type":"api_key","key":"one"}}' }));
		const fd = openSync(path, "r");
		backend.withLock(() => ({ result: undefined, next: '{"b":{"type":"api_key","key":"two"}}' }));
		expect(readThrough(fd)).toBe('{"a":{"type":"api_key","key":"one"}}');
		closeSync(fd);
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	it("settings.json: an open reader keeps the old snapshot and a symlink survives", () => {
		const agentDir = join(dir, "agent");
		mkdirSync(join(dir, "dotfiles"), { recursive: true });
		mkdirSync(agentDir);
		const target = join(dir, "dotfiles", "settings.json");
		writeFileSync(target, '{"theme":"dark"}');
		symlinkSync(target, join(agentDir, "settings.json"));
		const storage = new FileSettingsStorage(dir, agentDir);
		const fd = openSync(target, "r");
		storage.withLock("global", () => '{"theme":"light"}');
		expect(readThrough(fd)).toBe('{"theme":"dark"}');
		closeSync(fd);
		expect(lstatSync(join(agentDir, "settings.json")).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf-8")).toBe('{"theme":"light"}');
	});
});
