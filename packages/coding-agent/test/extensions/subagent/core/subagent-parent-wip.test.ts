import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitEnv } from "../../../../src/core/worktree/git.ts";
import { cleanupAgentWorktree, createAgentWorktree } from "../../../../src/extensions/subagent/core/worktree.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const run = (cwd: string, ...args: string[]): string =>
	execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" }).trim();

function makeRepo(): string {
	const repo = mkdtempSync(join(tmpdir(), "nycode-wip-repo-"));
	dirs.push(repo);
	run(repo, "init", "-q", "-b", "main");
	run(repo, "config", "user.email", "t@example.invalid");
	run(repo, "config", "user.name", "t");
	writeFileSync(join(repo, "a.txt"), "hello\n");
	writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
	run(repo, "add", ".");
	run(repo, "commit", "-q", "-m", "init");
	return repo;
}

const indexFingerprint = (repo: string): string => {
	const file = join(repo, ".git", "index");
	return `${statSync(file).mtimeMs}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
};

// K04: the isolated child starts from the parent's working tree, built without touching the parent's index or tree.
describe("subagent worktree from the parent working tree (K04)", () => {
	it("leaves untracked sensitive files out of the child and keeps ordinary untracked ones", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "id_rsa"), "PRIVATE\n");
		writeFileSync(join(repo, "server.pem"), "PRIVATE\n");
		writeFileSync(join(repo, ".env"), "TOKEN=1\n");
		writeFileSync(join(repo, "notes.txt"), "notes\n");
		writeFileSync(join(repo, "a.txt"), "modified\n");

		const created = await createAgentWorktree(repo, "wip-secrets");
		if ("error" in created) throw new Error(created.error);
		dirs.push(created.dir);

		expect(readFileSync(join(created.dir, "notes.txt"), "utf8")).toBe("notes\n");
		expect(readFileSync(join(created.dir, "a.txt"), "utf8")).toBe("modified\n");
		for (const secret of ["id_rsa", "server.pem", ".env"]) {
			expect(existsSync(join(created.dir, secret))).toBe(false);
		}
		expect(existsSync(join(repo, "id_rsa"))).toBe(true);
	});

	it("contains modified, staged and untracked files and leaves the parent untouched", async () => {
		const repo = makeRepo();
		writeFileSync(join(repo, "a.txt"), "modified\n");
		writeFileSync(join(repo, "staged.txt"), "staged\n");
		run(repo, "add", "staged.txt");
		writeFileSync(join(repo, "new.txt"), "untracked\n");
		writeFileSync(join(repo, "ignored.txt"), "ignored\n");
		const statusBefore = run(repo, "status", "--porcelain");
		const indexBefore = indexFingerprint(repo);

		const created = await createAgentWorktree(repo, "wip");
		if ("error" in created) throw new Error(created.error);
		dirs.push(created.dir);

		expect(readFileSync(join(created.dir, "a.txt"), "utf8")).toBe("modified\n");
		expect(readFileSync(join(created.dir, "staged.txt"), "utf8")).toBe("staged\n");
		expect(readFileSync(join(created.dir, "new.txt"), "utf8")).toBe("untracked\n");
		expect(existsSync(join(created.dir, "ignored.txt"))).toBe(false);
		expect(run(created.dir, "rev-parse", "HEAD")).toBe(created.baseSha);
		expect(run(created.dir, "rev-parse", "HEAD^")).toBe(run(repo, "rev-parse", "HEAD"));
		expect(run(created.dir, "status", "--porcelain")).toBe("");
		// A clean child is removed again: the WIP base commit is not "work".
		expect(await cleanupAgentWorktree(repo, created)).toBe("removed");

		// Fingerprint first: `git status` itself may refresh the index.
		expect(indexFingerprint(repo)).toBe(indexBefore);
		expect(run(repo, "status", "--porcelain")).toBe(statusBefore);
		expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("modified\n");
	});

	it("starts from HEAD when the parent checkout is clean", async () => {
		const repo = makeRepo();
		const created = await createAgentWorktree(repo, "clean");
		if ("error" in created) throw new Error(created.error);
		dirs.push(created.dir);
		expect(created.baseSha).toBe(run(repo, "rev-parse", "HEAD"));
		await cleanupAgentWorktree(repo, created);
	});
});
