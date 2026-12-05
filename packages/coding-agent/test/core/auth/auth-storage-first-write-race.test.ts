import type * as Fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FileAuthStorageBackend } from "../../../src/core/auth/auth-storage.ts";
import { normalizePath } from "../../../src/fs/paths.ts";

// Makes one existence check of a path answer "missing", as if another process created the file right after it.
const hidden = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		existsSync: (path: Fs.PathLike) => {
			if (path === hidden.path) {
				hidden.path = undefined;
				return false;
			}
			return actual.existsSync(path);
		},
	};
});

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-auth-race-"));
});
afterEach(() => {
	hidden.path = undefined;
	rmSync(dir, { recursive: true });
});

test("a file another process created after the existence check keeps its credentials", () => {
	const path = join(dir, "auth.json");
	const stored = JSON.stringify({ anthropic: { type: "api_key", key: "stored-key" } });
	writeFileSync(path, stored);
	hidden.path = normalizePath(path);

	const seen = new FileAuthStorageBackend(path).withLock((current) => ({ result: current }));

	expect(seen).toBe(stored);
	expect(readFileSync(path, "utf-8")).toBe(stored);
});
