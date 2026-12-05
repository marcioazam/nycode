// Achado 04: "always allow" rules derived from a prompt (saved.ts): narrow derivation, refusals, atomic dedup storage.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	canSaveRules,
	listSavedRules,
	persistAllowRule,
	removeSavedRule,
	type SavedRuleRequest,
	savedRuleFor,
} from "../../../src/core/permissions/saved.ts";

let root: string;
let projectDir: string;
let savedHome: string | undefined;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-saved-"));
	projectDir = join(root, "project");
	mkdirSync(projectDir, { recursive: true });
	savedHome = process.env.HOME;
	process.env.HOME = join(root, "home");
});

afterEach(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	rmSync(root, { recursive: true, force: true });
});

const request = (tool: string, input: Record<string, unknown>, overrides: Partial<SavedRuleRequest> = {}) => ({
	tool,
	input,
	cwd: projectDir,
	projectRoot: projectDir,
	projectApproved: true,
	...overrides,
});

const localFile = () => join(projectDir, ".nycode", "settings.local.json");

describe("savedRuleFor", () => {
	it("derives the exact command for shell tools", () => {
		expect(savedRuleFor(request("Bash", { command: "npm test" }))).toBe("Bash(npm test)");
		expect(savedRuleFor(request("PowerShell", { command: "Get-Date" }))).toBe("PowerShell(Get-Date)");
	});

	it("refuses commands with a wildcard, a substitution, a newline or a compound body", () => {
		for (const command of ["rm -rf dist/*", "git push:*", "echo $(id)", "a\nb", "ls && rm x", "", "   "]) {
			expect(savedRuleFor(request("Bash", { command }))).toBeUndefined();
		}
	});

	it("derives WebFetch(domain:host) from the URL and keeps only that host", () => {
		const rule = savedRuleFor(request("WebFetch", { url: "https://Docs.Example.com/a/b?q=1" }));
		expect(rule).toBe("WebFetch(domain:docs.example.com)");
	});

	it("refuses an unparsable URL and a wildcard host", () => {
		expect(savedRuleFor(request("WebFetch", { url: "not a url" }))).toBeUndefined();
		expect(savedRuleFor(request("WebFetch", { url: "https://*.example.com/" }))).toBeUndefined();
		expect(savedRuleFor(request("WebFetch", {}))).toBeUndefined();
	});

	it("derives an absolute path rule for Edit, MultiEdit and Write", () => {
		const target = join(projectDir, "src", "a.ts");
		expect(savedRuleFor(request("Edit", { file_path: target }))).toBe(`Edit(/${target})`);
		expect(savedRuleFor(request("MultiEdit", { path: "src/a.ts" }))).toBe(`Edit(/${target})`);
		expect(savedRuleFor(request("Write", { file_path: target }))).toBe(`Write(/${target})`);
	});

	it("refuses paths with glob syntax, a trailing slash, or no path at all", () => {
		for (const file of ["src/*.ts", "src/a?.ts", "src/[ab].ts", "src/{a,b}.ts", "/", "src/a\\b.ts"]) {
			expect(savedRuleFor(request("Edit", { file_path: file }))).toBeUndefined();
		}
		expect(savedRuleFor(request("Write", {}))).toBeUndefined();
	});

	// SEC1: a saved allow for a sensitive or agent-config path would let the model rewrite it without a prompt.
	it("offers nothing for sensitive paths or the agent config folders, but offers src/a.ts", () => {
		for (const file of [
			".nycode/settings.local.json",
			".claude/settings.json",
			".git/hooks/x",
			".git/hooks/pre-commit",
			".env",
			".env.production",
			".husky/pre-commit",
			".npmrc",
		]) {
			for (const tool of ["Edit", "MultiEdit", "Write"]) {
				expect(
					savedRuleFor(request(tool, { file_path: join(projectDir, file) })),
					`${tool} ${file}`,
				).toBeUndefined();
			}
		}
		expect(savedRuleFor(request("Edit", { file_path: "src/a.ts" }))).toBe(
			`Edit(/${join(projectDir, "src", "a.ts")})`,
		);
	});

	it("derives the exact MCP tool but not a server-wide or wildcard name", () => {
		expect(savedRuleFor(request("mcp__srv__tool", {}))).toBe("mcp__srv__tool");
		expect(savedRuleFor(request("mcp__srv", {}))).toBeUndefined();
		expect(savedRuleFor(request("mcp__srv__*", {}))).toBeUndefined();
	});

	it("offers nothing for any other tool", () => {
		for (const tool of ["Read", "Agent", "Codemode", "Grep", "run"]) {
			expect(savedRuleFor(request(tool, { command: "ls", path: "a" }))).toBeUndefined();
		}
	});

	it("offers nothing outside an approved project or in the home directory", () => {
		expect(savedRuleFor(request("Bash", { command: "ls" }, { projectApproved: false }))).toBeUndefined();
		const home = process.env.HOME as string;
		expect(savedRuleFor(request("Bash", { command: "ls" }, { cwd: home }))).toBeUndefined();
		expect(canSaveRules(projectDir, true)).toBe(true);
		expect(canSaveRules(home, true)).toBe(false);
	});
});

describe("persistAllowRule / listSavedRules / removeSavedRule", () => {
	it("creates settings.local.json, appends in order and does not duplicate", () => {
		expect(persistAllowRule(projectDir, "Bash(npm test)")).toEqual({ kind: "saved" });
		expect(persistAllowRule(projectDir, "WebFetch(domain:a.com)")).toEqual({ kind: "saved" });
		expect(persistAllowRule(projectDir, "Bash(npm test)")).toEqual({ kind: "duplicate" });
		expect(JSON.parse(readFileSync(localFile(), "utf-8"))).toEqual({
			permissions: { allow: ["Bash(npm test)", "WebFetch(domain:a.com)"] },
		});
		expect(listSavedRules(projectDir)).toEqual(["Bash(npm test)", "WebFetch(domain:a.com)"]);
	});

	it("keeps unrelated keys of an existing file", () => {
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(
			localFile(),
			JSON.stringify({ theme: "dark", permissions: { deny: ["Bash(rm *)"], allow: ["Read"] } }),
		);
		persistAllowRule(projectDir, "Bash(ls)");
		expect(JSON.parse(readFileSync(localFile(), "utf-8"))).toEqual({
			theme: "dark",
			permissions: { deny: ["Bash(rm *)"], allow: ["Read", "Bash(ls)"] },
		});
	});

	it("refuses to overwrite a file that is not a JSON object", () => {
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		for (const body of ["{broken", "[1]"]) {
			writeFileSync(localFile(), body);
			expect(persistAllowRule(projectDir, "Bash(ls)")).toMatchObject({ kind: "failed" });
			expect(readFileSync(localFile(), "utf-8")).toBe(body);
			expect(listSavedRules(projectDir)).toEqual([]);
			expect(removeSavedRule(projectDir, 1)).toMatchObject({ kind: "failed" });
		}
	});

	it("reports a failed write", () => {
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		chmodSync(join(projectDir, ".nycode"), 0o500);
		try {
			if (process.getuid?.() === 0) return; // root ignores the mode
			expect(persistAllowRule(projectDir, "Bash(ls)")).toMatchObject({ kind: "failed" });
		} finally {
			chmodSync(join(projectDir, ".nycode"), 0o700);
		}
	});

	it("lists nothing without a file and ignores non-string entries", () => {
		expect(listSavedRules(projectDir)).toEqual([]);
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(localFile(), JSON.stringify({ permissions: { allow: ["Bash(ls)", 3] } }));
		expect(listSavedRules(projectDir)).toEqual(["Bash(ls)"]);
	});

	it("removes the rule at a 1-based position and reports a missing one", () => {
		persistAllowRule(projectDir, "Bash(a)");
		persistAllowRule(projectDir, "Bash(b)");
		expect(removeSavedRule(projectDir, 3)).toEqual({ kind: "missing" });
		expect(removeSavedRule(projectDir, 0)).toEqual({ kind: "missing" });
		expect(removeSavedRule(projectDir, 1)).toEqual({ kind: "removed", rule: "Bash(a)" });
		expect(listSavedRules(projectDir)).toEqual(["Bash(b)"]);
	});
});
