import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import { afterAll, describe, expect, it } from "vitest";
import { getOrThrow } from "../../src/env/index.ts";
import { NodeExecutionEnv } from "../../src/env/node.ts";
import type { ToolExecutionApi } from "../../src/harness/types.ts";
import { createReadTool } from "../../src/tools/read.ts";
import { DEFAULT_MAX_BYTES } from "../../src/truncate.ts";

function apiFor(env: NodeExecutionEnv): ToolExecutionApi {
	return {
		env,
		output: () => {},
		outputWindow: undefined,
		diagnostic: () => {},
		details: async () => {},
		agent: async () => ({}),
	} as unknown as ToolExecutionApi;
}

describe("durable read tool long-line diagnostic shell quoting (S04R1-1)", () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});

	it("single-quotes filenames with command substitution and single quotes in the sed hint", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "nycode-durable-read-quote-"));
		dirs.push(cwd);
		const marker = join(cwd, "pwned");
		const fileName = "f$(touch pwned) 'q'";
		const env = new NodeExecutionEnv({ cwd });

		const longLine = `${"a".repeat(DEFAULT_MAX_BYTES)}TAIL_SENTINEL`;
		getOrThrow(await env.writeFile(fileName, `${longLine}\nsecond\n`, BACKGROUND_CONTEXT));

		const result = await createReadTool().execute({ path: fileName }, apiFor(env), BACKGROUND_CONTEXT);
		const message = result.diagnostics?.[0]?.message ?? "";

		const expectedQuoted = `'${fileName.replace(/'/g, "'\\''")}'`;
		expect(message).toContain(`Use bash: sed -n '1p' ${expectedQuoted} | tail -c +${DEFAULT_MAX_BYTES + 1}`);

		// Running the suggested command in a real POSIX shell must not execute $(touch ...) and must print the tail.
		const match = /Use bash: (.+)$/.exec(message);
		expect(match).not.toBeNull();
		const stdout = execFileSync("/bin/sh", ["-c", match![1]!], { cwd, encoding: "utf8" });
		expect(existsSync(marker)).toBe(false);
		expect(stdout.trim()).toBe("TAIL_SENTINEL");
	});
});
