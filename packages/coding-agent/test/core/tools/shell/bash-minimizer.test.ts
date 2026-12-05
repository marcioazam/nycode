// Audit finding 9: condensed bash output keeps every failure line and points to the raw log.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBashTool } from "../../../../src/core/tools/shell/bash.ts";
import { MIN_MINIMIZE_CHARS, minimizeBashOutput } from "../../../../src/core/tools/shell/bash-minimizer.ts";

const passing = Array.from({ length: 80 }, (_, i) => ` ✓ test/case-${i}.test.ts (3 tests) 4ms`).join("\n");
const vitestLog = `${passing}\n FAIL test/broken.test.ts > adds\nAssertionError: expected 2 to be 3\n    at test/broken.test.ts:4:10\n Tests  1 failed | 240 passed (241)\n`;

afterEach(() => vi.unstubAllEnvs());

describe("minimizeBashOutput", () => {
	it("drops passing lines of a test run and keeps the failure and the summary", () => {
		const result = minimizeBashOutput("npx vitest --run", vitestLog);
		expect(result?.filter).toBe("test-runner");
		expect(result?.text).not.toContain("case-1.test.ts");
		expect(result?.text).toContain("FAIL test/broken.test.ts");
		expect(result?.text).toContain("AssertionError: expected 2 to be 3");
		expect(result?.text).toContain("at test/broken.test.ts:4:10");
		expect(result?.text).toContain("Tests  1 failed | 240 passed");
		// 80 passing lines plus the trailing blank line.
		expect(result?.text).toContain("[81 progress/passing lines omitted]");
	});

	it("keeps an error line even when a drop pattern matches it", () => {
		const log = `${"   Compiling dep v1.0.0\n".repeat(100)}error[E0308]: mismatched types\n --> src/main.rs:3:5\n`;
		const result = minimizeBashOutput("cargo build", log);
		expect(result?.text).toContain("error[E0308]: mismatched types");
		expect(result?.text).toContain("src/main.rs:3:5");
		expect(result?.text).not.toContain("Compiling dep");
	});

	it("collapses repeated lines for any command", () => {
		const log = `${"waiting for lock\n".repeat(200)}done\n`;
		expect(minimizeBashOutput("./script.sh", log)?.text).toContain("waiting for lock  [repeated 200 times]");
	});

	it("leaves short output, piped commands and incompressible output alone", () => {
		expect(minimizeBashOutput("npx vitest", "x".repeat(MIN_MINIMIZE_CHARS - 1))).toBeUndefined();
		expect(minimizeBashOutput("npx vitest | head -50", vitestLog)).toBeUndefined();
		expect(minimizeBashOutput("cat log.txt", vitestLog)).toBeUndefined();
		const unique = Array.from({ length: 200 }, (_, i) => `row ${i}`).join("\n");
		expect(minimizeBashOutput("ls -la", unique)).toBeUndefined();
	});
});

describe("bash tool with NYCODE_BASH_MINIMIZE=1", () => {
	const command = `for i in $(seq 1 120); do echo " ✓ test/case-$i.test.ts (3 tests) 4ms"; done; echo " FAIL test/x.test.ts"; echo "AssertionError: boom" # vitest`;

	it("shows the condensed text and saves the raw output", async () => {
		vi.stubEnv("NYCODE_BASH_MINIMIZE", "1");
		const result = await createBashTool(process.cwd()).execute("t1", { command });
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(text).toContain("AssertionError: boom");
		expect(text).not.toContain("case-5.test.ts");
		const rawPath = /Raw output: (\S+)\]/.exec(text)?.[1];
		expect(rawPath).toBeDefined();
		expect(readFileSync(rawPath as string, "utf8")).toContain("case-5.test.ts");
		expect((result.structuredContent as { output: string }).output).toContain("case-5.test.ts");
	});

	it("returns the raw output when the flag is off", async () => {
		const result = await createBashTool(process.cwd()).execute("t2", { command });
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(text).toContain("case-5.test.ts");
	});
});
