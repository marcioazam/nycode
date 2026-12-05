// U1/G1 (W2 OS command tuning): rg exits with code 2 when any file cannot be read, even after printing
// valid matches. The grep tool must return those matches with a warning instead of rejecting the search.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createGrepTool } from "../../../../src/core/tools/search/grep.ts";
import { findExecutableOnPath } from "../../../../src/process/shell.ts";

const fake = vi.hoisted(() => ({ rg: "", fd: "" }));
vi.mock("../../../../src/management-http/tools-manager.ts", () => ({
	ensureTool: async (tool: "rg" | "fd") => fake[tool],
}));

const dir = mkdtempSync(join(tmpdir(), "nycode-grep-partial-"));
afterAll(() => rmSync(dir, { recursive: true }));

let scripts = 0;
function script(body: string): string {
	const path = join(dir, `fake-partial-${scripts++}.sh`);
	writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

const RG_MATCH = `{"type":"match","data":{"path":{"text":"a.txt"},"lines":{"text":"needle\\n"},"line_number":1}}`;

function text(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

beforeEach(() => {
	fake.rg = "";
});

describe("grep with partial ripgrep errors", () => {
	it("returns the matches with a warning when rg exits 2 after finding matches", async () => {
		fake.rg = script(`echo '${RG_MATCH}'\necho "b.txt: Permission denied (os error 13)" >&2\nexit 2`);
		const result = await createGrepTool(dir).execute("p1", { pattern: "needle" });
		expect(text(result)).toContain("a.txt:1: needle");
		expect(text(result)).toContain("Some paths could not be searched: b.txt: Permission denied (os error 13)");
	});

	it("still rejects when rg exits 2 without any match (invalid regex)", async () => {
		fake.rg = script(`echo "regex parse error" >&2\nexit 2`);
		await expect(createGrepTool(dir).execute("p2", { pattern: "(" })).rejects.toThrow(/regex parse error/);
	});

	it("still rejects when rg fails with a code other than 2 despite matches", async () => {
		fake.rg = script(`echo '${RG_MATCH}'\nexit 3`);
		await expect(createGrepTool(dir).execute("p3", { pattern: "needle" })).rejects.toThrow(/exited with code 3/);
	});

	// chmod 000 does not stop root, and the fixture needs the real ripgrep binary.
	const realRg = findExecutableOnPath("rg");
	const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
	const itReal = realRg !== null && !isRoot ? it : it.skip;

	itReal("returns matches and a warning for a real unreadable file (chmod 000)", async () => {
		fake.rg = realRg ?? ""; // itReal only runs when realRg resolved
		const fixture = mkdtempSync(join(tmpdir(), "nycode-grep-chmod-"));
		try {
			writeFileSync(join(fixture, "a.txt"), "needle\n");
			writeFileSync(join(fixture, "b.txt"), "needle\n");
			chmodSync(join(fixture, "b.txt"), 0o000);
			const result = await createGrepTool(fixture).execute("p4", { pattern: "needle", path: fixture });
			expect(text(result)).toContain("a.txt:1: needle");
			expect(text(result)).toContain("Some paths could not be searched");
		} finally {
			chmodSync(join(fixture, "b.txt"), 0o644);
			rmSync(fixture, { recursive: true, force: true });
		}
	});
});
