import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../../../src/cli/args/args.ts";
import { printHelp } from "../../../src/cli/args/help.ts";
import { runPurgeCommand } from "../../../src/cli/governance-commands.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

function captureHelp(): string {
	const lines: string[] = [];
	vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
	printHelp([]);
	return lines.join("\n");
}

describe("help text documents what the parser accepts", () => {
	it("names the flags that accept --flag=value", () => {
		const help = captureHelp();
		expect(parseArgs(["--mode=json"]).mode).toBe("json");
		expect(parseArgs(["--worktree=-feature"]).worktree).toBe("-feature");
		expect(parseArgs(["--from-pr=-x"]).fromPr).toBe("-x");
		expect(help).toContain("--mode, --export, --list-models, --worktree and --from-pr also accept --flag=value");
	});

	it("lists every value --permission-prompts accepts", () => {
		const help = captureHelp();
		for (const value of ["none", "auto", "host"]) {
			expect(parseArgs(["--permission-prompts", value]).diagnostics).toEqual([]);
		}
		expect(help).toContain("--permission-prompts [none|auto|host]");
	});

	it("lists -y for purge and -na for --no-approve", () => {
		const help = captureHelp();
		expect(help).toMatch(/purge \[path\] \[options\].*--yes\|-y/);
		expect(parseArgs(["-na"]).projectTrustOverride).toBe(false);
		expect(help).toContain("--no-approve, -na");
	});

	it("shows -y in the purge usage line", async () => {
		const out: string[] = [];
		const code = await runPurgeCommand(["--help"], {
			cwd: "/tmp",
			agentDir: "/tmp",
			stdout: (line) => out.push(line),
		});
		expect(code).toBe(0);
		expect(out.join("\n")).toContain("[--yes|-y]");
	});
});
