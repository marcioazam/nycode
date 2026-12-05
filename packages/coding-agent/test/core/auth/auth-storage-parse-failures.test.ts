import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AuthStorage, InMemoryAuthStorageBackend, ReadOnlyAuthStorage } from "../../../src/core/auth/auth-storage.ts";

const SECRET = "sk-secret-value-1234567890";
// An unquoted value: V8's SyntaxError message then quotes the text around the bad token.
const CORRUPT_WITH_SECRET = `{"anthropic":{"type":"api_key","key":${SECRET}}}`;

function storageHolding(content: string): AuthStorage {
	const backend = new InMemoryAuthStorageBackend();
	backend.withLock(() => ({ result: undefined, next: content }));
	return AuthStorage.fromStorage(backend);
}

describe("auth.json parse failures", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-auth-parse-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true });
	});

	test("read-only storage reports invalid JSON without quoting the file", async () => {
		const path = join(dir, "auth.json");
		writeFileSync(path, CORRUPT_WITH_SECRET);
		const error = await new ReadOnlyAuthStorage(path).read("anthropic").catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe("Failed to read auth.json: not valid JSON");
		expect((error as Error).message).not.toContain("sk-secret");
	});

	test("writable storage reports invalid JSON without quoting the file and leaves it unchanged", async () => {
		const storage = storageHolding(CORRUPT_WITH_SECRET);
		await expect(storage.modify("openai", async () => ({ type: "api_key", key: "new" }))).rejects.toThrow(
			"Failed to read auth.json: not valid JSON",
		);
		const deleteError = await storage.delete("openai").catch((caught: unknown) => caught);
		expect((deleteError as Error).message).not.toContain("sk-secret");
	});

	test.each(["[]", "null", '"text"', "42"])("rejects %s as a top-level value", async (content) => {
		await expect(storageHolding(content).modify("openai", async () => undefined)).rejects.toThrow(
			"Invalid auth.json: expected an object",
		);
	});
});
