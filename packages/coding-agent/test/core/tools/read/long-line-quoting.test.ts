import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createReadToolDefinition } from "../../../../src/core/tools/read/read.ts";
import { DEFAULT_MAX_BYTES } from "../../../../src/core/tools/truncate.ts";

describe("coding-agent read tool long-line diagnostic shell quoting (S04R1-1)", () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});

	it("single-quotes filenames with command substitution and single quotes in the sed hint", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "nycode-read-quote-"));
		dirs.push(cwd);
		const marker = join(cwd, "pwned");
		const fileName = "f$(touch pwned) 'q'";

		const longLine = `HEAD_SENTINEL${"a".repeat(DEFAULT_MAX_BYTES)}`;
		writeFileSync(join(cwd, fileName), `${longLine}\nsecond\n`, "utf8");

		const tool = createReadToolDefinition(cwd);
		const result = await tool.execute("call-1", { path: fileName }, undefined, undefined, undefined as never);
		const first = result.content[0];
		expect(first?.type).toBe("text");
		const text = first?.type === "text" ? first.text : "";

		const expectedQuoted = `'${fileName.replace(/'/g, "'\\''")}'`;
		expect(text).toContain(`Use bash: sed -n '1p' ${expectedQuoted} | head -c ${DEFAULT_MAX_BYTES}]`);

		// Running the suggested command in a real POSIX shell must not execute $(touch ...) and must print the head.
		const match = /Use bash: (.+)\]$/.exec(text);
		expect(match).not.toBeNull();
		const stdout = execFileSync("/bin/sh", ["-c", match![1]!], { cwd, encoding: "utf8" });
		expect(existsSync(marker)).toBe(false);
		expect(stdout.startsWith("HEAD_SENTINEL")).toBe(true);
		expect(Buffer.byteLength(stdout, "utf8")).toBe(DEFAULT_MAX_BYTES);
	});
});
