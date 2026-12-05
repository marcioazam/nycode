// Exit code 1 of a final query command as a result, not an error (NYCODE_BASH_SEMANTIC_EXIT, ZCode audit finding 24).
import { describe, expect, it, vi } from "vitest";
import { type BashToolOptions, createBashTool } from "../../../../src/core/tools/shell/bash.ts";
import { exitOneMeaning } from "../../../../src/core/tools/shell/bash-exit-semantics.ts";

describe("exitOneMeaning", () => {
	it.each([
		["rg nonexistent", "rg: no matches found"],
		["grep -rn 'a;b|c' src", "grep: no matches found"],
		["LC_ALL=C /usr/bin/grep foo file", "grep: no matches found"],
		["git grep foo", "git grep: no matches found"],
		["git -C repo --no-pager diff --exit-code", "git diff: files differ"],
		["diff a.txt b.txt", "diff: files differ"],
		["test -f missing", "test: condition is false"],
		["[ -d missing ]", "[: condition is false"],
		["cat file | grep foo", "grep: no matches found"],
		["rg foo 2>&1", "rg: no matches found"],
		["grep foo file 2>/dev/null", "grep: no matches found"],
	])("treats %s as a query", (command, meaning) => {
		expect(exitOneMeaning(command, true)).toBe(meaning);
	});

	it.each([
		"rg foo && touch bar",
		"rg foo || true",
		"false; rg foo",
		"rg foo\nfalse",
		"rg foo &",
		"grep foo $(cat list)",
		"grep foo `cat list`",
		'grep "$(cat list)" file',
		"(grep foo file)",
		"{ grep foo file; }",
		"grep foo file > out.txt",
		"grep foo < input.txt",
		"grep foo | head",
		"rg foo |& cat",
		"git status",
		"npm test",
		"grep 'unterminated",
		"",
	])("keeps %s as an error", (command) => {
		expect(exitOneMeaning(command, true)).toBeUndefined();
	});

	it("allows a pipeline only when asked", () => {
		expect(exitOneMeaning("cat file | grep foo", false)).toBeUndefined();
		expect(exitOneMeaning("grep foo file", false)).toBe("grep: no matches found");
	});
});

/** Run the bash tool with a fake shell that exits with `exitCode`. */
async function run(command: string, exitCode: number, options: BashToolOptions = { semanticExitCodes: true }) {
	const tool = createBashTool(process.cwd(), {
		exposeSessionEnvironment: false,
		...options,
		operations: { exec: async () => ({ exitCode }) },
	});
	return tool.execute("call-1", { command });
}

describe("bash tool semantic exit codes", () => {
	it("reports exit 1 of a final rg as a result", async () => {
		const result = await run("rg nonexistent", 1);
		expect(result.isError).toBeUndefined();
		expect(result.content).toEqual([
			{ type: "text", text: "(no output)\n\nCommand exited with code 1 (rg: no matches found)" },
		]);
		expect(result.structuredContent).toMatchObject({ exit_code: 1 });
	});

	it("keeps exit 2 of rg as an error", async () => {
		expect((await run("rg --bad-flag", 2)).isError).toBe(true);
	});

	it("keeps exit 1 of a chained command as an error", async () => {
		expect((await run("rg foo && touch bar", 1)).isError).toBe(true);
	});

	it("keeps a pipeline as an error when a command prefix is set", async () => {
		const result = await run("cat f | grep foo", 1, { semanticExitCodes: true, commandPrefix: "set -o pipefail" });
		expect(result.isError).toBe(true);
	});

	it("is off without NYCODE_BASH_SEMANTIC_EXIT=1", async () => {
		// The always-on classifier (bash-exit.ts) also reads exit 1 of rg as a result; its rollback switch isolates this layer.
		vi.stubEnv("NYCODE_BASH_BENIGN_EXIT1", "0");
		expect((await run("rg nonexistent", 1, {})).isError).toBe(true);
	});

	it("follows NYCODE_BASH_SEMANTIC_EXIT=1", async () => {
		vi.stubEnv("NYCODE_BASH_SEMANTIC_EXIT", "1");
		expect((await run("rg nonexistent", 1, {})).isError).toBeUndefined();
	});
});
