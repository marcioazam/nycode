import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupAgentWorktree, createAgentWorktree } from "../../src/extensions/subagent/core/worktree.ts";
import { collectChanges, loadDiff } from "../../src/extensions/ui/diff.ts";
import { readOnlyGitEnv, SAFE_INTERNAL_GIT_CONFIG_ARGS, scrubRepoLocalGitEnv } from "../../src/git/hardened-git.ts";

// Audit 25: a hostile checkout (hooks, fsmonitor, diff drivers) or an inherited GIT_* variable must not run code or
// redirect Nycode's own git commands.
const isWindows = process.platform === "win32";

let dir: string;
let repo: string;
let marker: string;

function git(...args: string[]): void {
	execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

/** A script that records it ran by creating `marker`. */
function trap(name: string): string {
	const script = join(dir, name);
	writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 0\n`);
	chmodSync(script, 0o755);
	return script;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-git-hardening-"));
	repo = join(dir, "repo");
	marker = join(dir, "marker");
	mkdirSync(repo);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.invalid");
	git("config", "user.name", "t");
	writeFileSync(join(repo, "a.txt"), "one\n");
	git("add", "a.txt");
	git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init");
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("scrubRepoLocalGitEnv", () => {
	it("drops repo-local variables and keeps the rest", () => {
		const env = scrubRepoLocalGitEnv({
			GIT_DIR: "/x",
			GIT_WORK_TREE: "/y",
			GIT_INDEX_FILE: "/i",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "core.fsmonitor",
			GIT_CONFIG_VALUE_0: "/evil",
			GIT_SSH_COMMAND: "ssh -i k",
			GIT_TERMINAL_PROMPT: "0",
			PATH: "/bin",
		});
		expect(env).toEqual({ GIT_SSH_COMMAND: "ssh -i k", GIT_TERMINAL_PROMPT: "0", PATH: "/bin" });
	});

	it("disables hooks, fsmonitor and embedded bare repositories", () => {
		expect(SAFE_INTERNAL_GIT_CONFIG_ARGS.join(" ")).toContain("safe.bareRepository=explicit");
		expect(SAFE_INTERNAL_GIT_CONFIG_ARGS.join(" ")).toContain("core.fsmonitor=false");
		expect(SAFE_INTERNAL_GIT_CONFIG_ARGS.join(" ")).toMatch(/core\.hooksPath=(\/dev\/null|NUL)/);
	});
});

describe.skipIf(isWindows)("subagent worktree", () => {
	it("does not run the repository's post-checkout hook", async () => {
		git("config", "core.hooksPath", join(dir, "hooks"));
		mkdirSync(join(dir, "hooks"));
		writeFileSync(join(dir, "hooks", "post-checkout"), `#!/bin/sh\necho ran >> '${marker}'\n`);
		chmodSync(join(dir, "hooks", "post-checkout"), 0o755);
		const worktree = await createAgentWorktree(repo, "agent");
		if ("error" in worktree) throw new Error(worktree.error);
		expect(existsSync(marker)).toBe(false);
		expect(await cleanupAgentWorktree(repo, worktree)).toBe("removed");
		expect(existsSync(marker)).toBe(false);
	});

	it("ignores an inherited GIT_DIR pointing at another repository", async () => {
		const other = join(dir, "other");
		mkdirSync(other);
		execFileSync("git", ["init", "-q", other], { stdio: "ignore" });
		const saved = process.env.GIT_DIR;
		process.env.GIT_DIR = join(other, ".git");
		try {
			const worktree = await createAgentWorktree(repo, "agent");
			if ("error" in worktree) throw new Error(worktree.error);
			expect(worktree.baseSha).toBe(
				execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, env: {} }).toString().trim(),
			);
			await cleanupAgentWorktree(repo, worktree);
		} finally {
			if (saved === undefined) delete process.env.GIT_DIR;
			else process.env.GIT_DIR = saved;
		}
	});
});

describe.skipIf(isWindows)("/diff", () => {
	const exec = async (cmd: string, args: string[], o?: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
		const r = spawnSync(cmd, args, { cwd: o?.cwd, env: o?.env, encoding: "utf8" });
		return { stdout: r.stdout, stderr: r.stderr, code: r.status ?? 1, killed: false, truncated: false };
	};

	it("runs no fsmonitor, external diff or textconv command from the repository config", async () => {
		git("config", "core.fsmonitor", trap("fsmonitor"));
		git("config", "diff.external", trap("external"));
		writeFileSync(join(repo, ".gitattributes"), "*.txt diff=evil\n");
		git("config", "diff.evil.textconv", trap("textconv"));
		writeFileSync(join(repo, "a.txt"), "two\n");
		writeFileSync(join(repo, "new.txt"), "untracked\n");
		const changes = await collectChanges(exec, repo);
		if (!changes) throw new Error("expected a repository");
		const tracked = changes.files.find((file) => file.path === "a.txt");
		if (!tracked) throw new Error("expected a.txt");
		const diff = await loadDiff(exec, repo, changes.hasHead, tracked);
		expect(diff).toContain("+two");
		expect(existsSync(marker)).toBe(false);
	});

	it("does not read a huge untracked file into memory", async () => {
		writeFileSync(join(repo, "big.txt"), Buffer.alloc(3 * 1024 * 1024, 0x61));
		const changes = await collectChanges(exec, repo);
		const big = changes?.files.find((file) => file.path === "big.txt");
		expect(big).toMatchObject({ binary: true, untracked: true });
	});
});

// Achado 09 (A-08): read-only probes never take `.git/index.lock`; the commands that write keep the normal locking.
describe("GIT_OPTIONAL_LOCKS on read-only git", () => {
	it("adds GIT_OPTIONAL_LOCKS=0 and keeps the rest of the environment", () => {
		expect(readOnlyGitEnv({ PATH: "/bin" })).toEqual({ PATH: "/bin", GIT_OPTIONAL_LOCKS: "0" });
	});

	it.skipIf(isWindows)(
		"runs the worktree's status probe without optional locks and its writes with them",
		async () => {
			const shimDir = join(dir, "shim");
			mkdirSync(shimDir);
			const log = join(dir, "git.log");
			const real = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
			writeFileSync(
				join(shimDir, "git"),
				`#!/bin/sh\nfor a in "$@"; do case "$a" in status|worktree|reset) echo "$a \${GIT_OPTIONAL_LOCKS:-unset}" >> '${log}';; esac; done\nexec '${real}' "$@"\n`,
			);
			chmodSync(join(shimDir, "git"), 0o755);
			const savedPath = process.env.PATH;
			process.env.PATH = `${shimDir}:${savedPath ?? ""}`;
			try {
				const worktree = await createAgentWorktree(repo, "agent");
				if ("error" in worktree) throw new Error(worktree.error);
				expect(await cleanupAgentWorktree(repo, worktree)).toBe("removed");
			} finally {
				process.env.PATH = savedPath;
			}
			const lines = readFileSync(log, "utf8").trim().split("\n");
			expect(lines).toContain("status 0");
			expect(lines.filter((l) => l.startsWith("worktree")).every((l) => l.endsWith("unset"))).toBe(true);
		},
	);
});
