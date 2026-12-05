import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFindTool } from "../../../../src/core/tools/search/find.ts";
import { createGrepTool } from "../../../../src/core/tools/search/grep.ts";

// Kimi Code audit finding 13, item 1: a slow search returns what it found; rg/fd EAGAIN is retried single-threaded.

const fake = vi.hoisted(() => ({ rg: "", fd: "" }));
vi.mock("../../../../src/management-http/tools-manager.ts", () => ({
	ensureTool: async (tool: "rg" | "fd") => fake[tool],
}));

const dir = mkdtempSync(join(tmpdir(), "nycode-search-"));
afterAll(() => rmSync(dir, { recursive: true }));

let scripts = 0;
function script(body: string): string {
	const path = join(dir, `fake-${scripts++}.sh`);
	writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

const RG_MATCH = `{"type":"match","data":{"path":{"text":"a.txt"},"lines":{"text":"needle\\n"},"line_number":1}}`;
const EAGAIN = `echo "failed to spawn thread: Resource temporarily unavailable (os error 11)" >&2`;

function text(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

beforeEach(() => {
	fake.rg = "";
	fake.fd = "";
});

describe("grep", () => {
	it("retries once with one thread when rg cannot spawn its worker threads", async () => {
		fake.rg = script(`if [ "$1" = "-j" ] && [ "$2" = "1" ]; then echo '${RG_MATCH}'; exit 0; fi\n${EAGAIN}\nexit 2`);
		const result = await createGrepTool(dir).execute("g1", { pattern: "needle" });
		expect(text(result)).toBe("a.txt:1: needle");
	});

	it("still fails when the single-threaded retry fails too", async () => {
		fake.rg = script(`${EAGAIN}\nexit 2`);
		await expect(createGrepTool(dir).execute("g2", { pattern: "needle" })).rejects.toThrow(/os error 11/);
	});

	it("returns the matches found before the timeout, with a notice", async () => {
		fake.rg = script(`echo '${RG_MATCH}'\nexec sleep 30`);
		const started = Date.now();
		const result = await createGrepTool(dir, { timeoutMs: 300 }).execute("g3", { pattern: "needle" });
		expect(Date.now() - started).toBeLessThan(10_000);
		expect(text(result)).toContain("a.txt:1: needle");
		expect(text(result)).toContain("Partial results: the search timed out after 0.3s");
	});

	it("says the search timed out when nothing was found yet", async () => {
		fake.rg = script("exec sleep 30");
		const result = await createGrepTool(dir, { timeoutMs: 300 }).execute("g4", { pattern: "needle" });
		expect(text(result)).toMatch(/^No matches found before the search timed out after 0.3s/);
	});

	// pr-review: finish() kills the child for the match limit; a timer firing before 'close' must not add a notice.
	it("does not report a timeout when the match limit already stopped the search", async () => {
		fake.rg = script(`trap '' TERM\necho '${RG_MATCH}'\necho '${RG_MATCH}'\nsleep 1\nexit 0`);
		const result = await createGrepTool(dir, { timeoutMs: 300 }).execute("g5", { pattern: "needle", limit: 1 });
		expect(text(result)).not.toContain("Partial results");
	});

	// pr-review: the EAGAIN retry shares the first attempt's deadline instead of getting a fresh timeout.
	it("keeps one deadline across the single-thread retry", async () => {
		fake.rg = script(`if [ "$1" = "-j" ]; then exec sleep 30; fi\nsleep 0.7\n${EAGAIN}\nexit 2`);
		const started = Date.now();
		const result = await createGrepTool(dir, { timeoutMs: 1000 }).execute("g6", { pattern: "needle" });
		expect(Date.now() - started).toBeLessThan(1500);
		expect(text(result)).toMatch(/^No matches found before the search timed out/);
	});
});

describe("find", () => {
	it("retries once with one thread when fd cannot spawn its worker threads", async () => {
		fake.fd = script(`if [ "$1" = "-j" ] && [ "$2" = "1" ]; then echo "${dir}/a.ts"; exit 0; fi\n${EAGAIN}\nexit 1`);
		const result = await createFindTool(dir).execute("f1", { pattern: "*.ts" });
		expect(text(result)).toBe("a.ts");
	});

	it("returns the paths found before the timeout, with a notice", async () => {
		fake.fd = script(`echo "${dir}/a.ts"\nexec sleep 30`);
		const result = await createFindTool(dir, { timeoutMs: 300 }).execute("f2", { pattern: "*.ts" });
		expect(text(result)).toContain("a.ts");
		expect(text(result)).toContain("Partial results: the search timed out after 0.3s");
	});

	it("says the search timed out when nothing was found yet", async () => {
		fake.fd = script("exec sleep 30");
		const result = await createFindTool(dir, { timeoutMs: 300 }).execute("f3", { pattern: "*.ts" });
		expect(text(result)).toMatch(/^No files found before the search timed out after 0.3s/);
	});
	// pr-review: the EAGAIN retry shares the first attempt's deadline instead of getting a fresh timeout.
	it("keeps one deadline across the single-thread retry", async () => {
		fake.fd = script(`if [ "$1" = "-j" ]; then exec sleep 30; fi\nsleep 0.7\n${EAGAIN}\nexit 1`);
		const started = Date.now();
		const result = await createFindTool(dir, { timeoutMs: 1000 }).execute("f4", { pattern: "*.ts" });
		expect(Date.now() - started).toBeLessThan(1500);
		expect(text(result)).toMatch(/^No files found before the search timed out/);
	});
});
