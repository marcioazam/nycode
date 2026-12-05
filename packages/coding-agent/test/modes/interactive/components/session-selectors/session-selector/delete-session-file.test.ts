import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteSessionFile } from "../../../../../../src/modes/interactive/components/session-selectors/session-selector/delete-session-file.ts";

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<object>()),
	spawnSync: vi.fn(),
}));

describe("deleteSessionFile", () => {
	const dirs: string[] = [];
	afterEach(() => {
		vi.mocked(spawnSync).mockReset();
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	// The TUI waits on the trash call: a hung `trash` must not freeze it.
	it("bounds the trash call and falls back to unlink when trash times out", async () => {
		const dir = mkdtempSync(join(tmpdir(), "delete-session-file-"));
		dirs.push(dir);
		const file = join(dir, "s.jsonl");
		writeFileSync(file, "{}\n");
		const timedOut = Object.assign(new Error("spawnSync trash ETIMEDOUT"), { code: "ETIMEDOUT" });
		vi.mocked(spawnSync).mockReturnValue({ error: timedOut, status: null } as never);

		const result = await deleteSessionFile(file);

		const options = vi.mocked(spawnSync).mock.calls[0]?.[2];
		expect(options?.timeout).toBeGreaterThan(0);
		expect(result).toEqual({ ok: true, method: "unlink" });
		expect(existsSync(file)).toBe(false);
	});
});
