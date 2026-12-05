// Achado 03 (A-01): git subcommands that lose work without a trace ask, writes to git's own metadata are judged like
// the Edit tool (hooks and config denied), and `git show REV:<secret>` is denied like Read. Each fires a stable rule id.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide, explainDecision, type GuardVerdict } from "../../../../../src/core/permissions/guard/decide.ts";

let project: string;

beforeAll(() => {
	project = mkdtempSync(join(tmpdir(), "nycode-git-hardening-"));
	writeFileSync(join(project, ".env"), "API_KEY=x\n");
});

afterAll(() => {
	rmSync(project, { recursive: true, force: true });
});

const bash = (command: string, bypass = false): GuardVerdict =>
	decide({ tool: "Bash", input: { command }, cwd: project, project, bypass });
const write = (path: string): GuardVerdict =>
	decide({
		tool: "Write",
		input: { file_path: join(project, path), content: "x" },
		cwd: project,
		project,
		bypass: false,
	});

describe("git subcommands that drop work", () => {
	it.each([
		["git stash drop", "git.stash-drop"],
		["git stash drop stash@{2}", "git.stash-drop"],
		["git stash clear", "git.stash-drop"],
		["git restore foo.ts", "git.restore"],
		["git restore .", "git.restore"],
		["git restore --staged --worktree foo.ts", "git.restore"],
		["git restore -SW foo.ts", "git.restore"],
		["git switch -f main", "git.switch-discard"],
		["git switch --force main", "git.switch-discard"],
		["git switch --discard-changes main", "git.switch-discard"],
		["git switch --discard main", "git.switch-discard"],
		["git worktree remove --force ../wt", "git.worktree-remove-force"],
		["git worktree remove -f ../wt", "git.worktree-remove-force"],
		["git reflog delete HEAD@{1}", "git.reflog-delete"],
		["git reflog expire --expire=now --all", "git.reflog-delete"],
		["git -C sub stash clear", "git.stash-drop"],
	])("%s asks with rule %s", (command, ruleId) => {
		expect(bash(command)).toMatchObject({ kind: "ask", ruleIds: [ruleId] });
	});

	it("lets bypass through, as for every ask", () => {
		expect(bash("git stash drop", true)).toEqual({ kind: "allow" });
	});

	it.each([
		"git stash list",
		"git stash",
		"git stash pop",
		"git restore --staged foo.ts",
		"git restore -S foo.ts",
		"git switch main",
		"git switch -c feature",
		"git worktree remove ../wt",
		"git worktree list",
		"git reflog",
		"git reflog show",
		"git show HEAD:src/a.ts",
		"git show HEAD:.env.example",
		"git show HEAD",
	])("%s stays allowed", (command) => {
		expect(bash(command)).toEqual({ kind: "allow" });
	});
});

describe("git show of a secret", () => {
	it.each([
		"git show HEAD:.env",
		"git show main:./.env",
		"git show HEAD~3:config/.env.production",
		"git cat-file -p HEAD:.env",
	])("%s is denied", (command) => {
		expect(bash(command)).toMatchObject({ kind: "deny", ruleIds: ["secret.git-blob"] });
	});

	it("stays denied under bypass", () => {
		expect(bash("git show HEAD:.env", true).kind).toBe("deny");
	});
});

describe("git metadata writes", () => {
	it.each([
		"echo x > .git/hooks/pre-commit",
		"cat payload >> .git/config",
		"cp evil.sh .git/hooks/post-checkout",
		"mv evil.sh .git/hooks/pre-push",
		"tee .git/hooks/pre-commit < x",
		"chmod +x .git/hooks/pre-commit",
		"ln -s /tmp/x .git/hooks/pre-commit",
		"cp -t .git/hooks evil.sh",
	])("%s is denied (hooks and config run code on the next git command)", (command) => {
		expect(bash(command)).toMatchObject({ kind: "deny", ruleIds: ["fs.git-hooks"] });
	});

	it.each(["rm .git/index.lock", "echo ref > .git/refs/heads/main", "touch .git/HEAD"])("%s asks", (command) => {
		expect(bash(command)).toMatchObject({ kind: "ask", ruleIds: ["fs.git-metadata"] });
	});

	it.each([
		"cat .git/config",
		"cp .git/config /tmp/c",
		"echo x > .github/ci.yml",
		"echo x > a.gitignore",
	])("%s is not a metadata write", (command) => {
		expect(bash(command)).toEqual({ kind: "allow" });
	});

	it("denies the Write tool on hooks and config and asks on other metadata", () => {
		expect(write(".git/hooks/pre-commit")).toMatchObject({ kind: "deny", ruleIds: ["fs.git-hooks"] });
		expect(write(".git/config")).toMatchObject({ kind: "deny", ruleIds: ["fs.git-hooks"] });
		expect(write(".git/info/exclude")).toMatchObject({ kind: "ask", ruleIds: ["fs.git-metadata"] });
		expect(write("src/.gitkeep")).toEqual({ kind: "allow" });
	});
});

describe("explainDecision", () => {
	it("returns the verdict with every finding behind it", () => {
		const { verdict, findings } = explainDecision({
			tool: "Bash",
			input: { command: "git stash clear && git show HEAD:.env" },
			cwd: project,
			project,
			bypass: false,
		});
		expect(verdict).toMatchObject({ kind: "deny", ruleIds: ["secret.git-blob"] });
		expect(findings.map((f) => f[2])).toEqual(["git.stash-drop", "secret.git-blob"]);
	});

	it("explains an allowed call with no findings and an unknown tool as allowed", () => {
		const call = { input: { command: "ls" }, cwd: project, project, bypass: false };
		expect(explainDecision({ ...call, tool: "Bash" })).toEqual({ verdict: { kind: "allow" }, findings: [] });
		expect(explainDecision({ ...call, tool: "WebFetch" })).toEqual({ verdict: { kind: "allow" }, findings: [] });
	});

	it("keeps the run tool's own verdict for an unknown action", () => {
		const explained = explainDecision({ tool: "run", input: { action: "x" }, cwd: project, project, bypass: false });
		expect(explained).toEqual({ verdict: { kind: "deny", reason: "ação desconhecida da tool run" }, findings: [] });
	});

	it("leaves ruleIds off a verdict whose rules carry none", () => {
		expect(bash("git rebase main")).toEqual({ kind: "ask", reason: "Confirmação necessária: git rebase" });
	});
});

// Achado 06 (A-02): bypass does not waive, in a subagent child, the asks that throw away shared work.
describe("subagent child non-waivable rules", () => {
	const child = (command: string, bypass: boolean): GuardVerdict =>
		decide({ tool: "Bash", input: { command }, cwd: project, project, bypass, child: true });

	it.each([
		["git reset --hard", "git.reset-hard"],
		["git clean -fd", "git.clean-force"],
		["git checkout -- .", "git.checkout-discard"],
		["git branch -D old", "git.branch-force-delete"],
		["git stash drop", "git.stash-drop"],
		["git restore a.ts", "git.restore"],
		["git switch -f main", "git.switch-discard"],
		["git worktree remove --force ../wt", "git.worktree-remove-force"],
		["git reflog expire --all", "git.reflog-delete"],
		["rm .git/index.lock", "fs.git-metadata"],
	])("%s is denied in a child under bypass (%s)", (command, ruleId) => {
		expect(child(command, true)).toMatchObject({ kind: "deny", ruleIds: [ruleId] });
	});

	it("lets a child in its own isolated worktree use bypass for them, a shared child stays blocked", () => {
		const isolated = (command: string): GuardVerdict =>
			decide({ tool: "Bash", input: { command }, cwd: project, project, bypass: true, child: true, isolated: true });
		expect(isolated("git reset --hard")).toEqual({ kind: "allow" });
		expect(isolated("git restore a.ts")).toEqual({ kind: "allow" });
		expect(child("git reset --hard", true)).toMatchObject({ kind: "deny", ruleIds: ["git.reset-hard"] });
	});

	it("keeps other asks waivable and the non-waivable ones as asks without bypass", () => {
		expect(child("git rebase main", true)).toEqual({ kind: "allow" });
		expect(child("sudo ls", true)).toEqual({ kind: "allow" });
		expect(child("git reset --hard", false)).toMatchObject({ kind: "ask", ruleIds: ["git.reset-hard"] });
		expect(bash("git reset --hard", true)).toEqual({ kind: "allow" });
	});
});
