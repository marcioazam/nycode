import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyWorktreeIncludes } from "../../../src/core/worktree/include.ts";
import { checkWorktreeIsolation } from "../../../src/core/worktree/isolation.ts";
import { createWorktree, listWorktrees } from "../../../src/core/worktree/manager.ts";
import { matchesPrRef, parsePrRef } from "../../../src/core/worktree/pr-ref.ts";

let root: string;
let repoDir: string;
let wtDir: string;

const gitEnv = {
	...process.env,
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-wt-hard-"));
	repoDir = join(root, "repo");
	wtDir = join(root, "wt");
	mkdirSync(repoDir, { recursive: true });
	mkdirSync(wtDir, { recursive: true });
	execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, env: gitEnv });
	writeFileSync(join(repoDir, "README.md"), "# demo\n", "utf8");
	execFileSync("git", ["add", "."], { cwd: repoDir, env: gitEnv });
	execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, env: gitEnv });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Worktree hardening (U01-RA-008..010)", () => {
	it("U01-RA-008: checkWorktreeIsolation blocks bare cd, cd -, cd ~, cd -P .., attached git -C<path>, and GIT_COMMON_DIR/GIT_INDEX_FILE", () => {
		expect(checkWorktreeIsolation("cd", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd -", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd ~", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd ~/elsewhere", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd -P ..", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd -- ..", wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`git -C${repoDir} status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`GIT_COMMON_DIR=${repoDir}/.git git status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`GIT_INDEX_FILE=${repoDir}/.git/index git status`, wtDir).kind).toBe("deny");

		// Safe commands inside the worktree remain allowed
		mkdirSync(join(wtDir, "sub"), { recursive: true });
		expect(checkWorktreeIsolation("cd -P sub && git status", wtDir).kind).toBe("allow");
		expect(checkWorktreeIsolation(`git -C${join(wtDir, "sub")} status`, wtDir).kind).toBe("allow");
	});

	it("U01-RA-009: matchesPrRef does not confuse PRs with the same number in different repositories", () => {
		const candidate = parsePrRef("https://github.com/acme/alpha/pull/42");
		expect(candidate).toBeDefined();
		expect(matchesPrRef(candidate, "https://github.com/other/beta/pull/42")).toBe(false);
		expect(matchesPrRef(candidate, "https://github.com/acme/alpha/pull/42")).toBe(true);
		expect(matchesPrRef(candidate, "#42")).toBe(true);
		expect(matchesPrRef(candidate, "42")).toBe(true);
	});

	it("U01-RA-010: copyWorktreeIncludes refuses dangling symlinks and createWorktree cleans up on post-add failure", async () => {
		// Dangling symlink at .worktreeinclude must be rejected
		symlinkSync(join(root, "missing-include"), join(repoDir, ".worktreeinclude"));
		const incRes = copyWorktreeIncludes({ repoRoot: repoDir, worktreeDir: wtDir, projectTrusted: true });
		expect(incRes.rejected.some((r) => r.path === ".worktreeinclude")).toBe(true);
		rmSync(join(repoDir, ".worktreeinclude"), { force: true });

		// Dangling symlink at destination inside worktree must not write through to outside target
		writeFileSync(join(repoDir, ".worktreeinclude"), "local.env\n", "utf8");
		writeFileSync(join(repoDir, "local.env"), "SECRET=1\n", "utf8");
		const outsideTarget = join(root, "outside-written.env");
		symlinkSync(outsideTarget, join(wtDir, "local.env"));
		const destRes = copyWorktreeIncludes({ repoRoot: repoDir, worktreeDir: wtDir, projectTrusted: true });
		expect(destRes.copied).toEqual([]);
		expect(destRes.rejected.some((r) => r.path === "local.env")).toBe(true);
		expect(existsSync(outsideTarget)).toBe(false);

		// Post-add failure during sparse-checkout must clean up orphan worktree & branch
		const targetDir = join(root, "failed-wt");
		const beforeList = await listWorktrees(repoDir);
		const failed = await createWorktree({
			repoCwd: repoDir,
			name: "fail-sparse",
			dir: targetDir,
			sparsePaths: ["../escape"],
		});
		expect(failed.kind).toBe("error");
		const afterList = await listWorktrees(repoDir);
		expect(afterList.length).toBe(beforeList.length);
		expect(existsSync(targetDir)).toBe(false);
	});

	it("property: parsePrRef never throws and roundtrips GitHub/Bitbucket/GitLab PR URLs", () => {
		const ident = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,12}$/);
		const prNum = fc.integer({ min: 1, max: 999_999 });

		fc.assert(
			fc.property(ident, ident, prNum, (owner, repo, num) => {
				const gh = parsePrRef(`https://github.com/${owner}/${repo}/pull/${num}`);
				expect(gh).toEqual({
					provider: "github",
					owner,
					repo,
					number: num,
					url: `https://github.com/${owner}/${repo}/pull/${num}`,
				});
				const bb = parsePrRef(`https://bitbucket.org/${owner}/${repo}/pull-requests/${num}`);
				expect(bb).toEqual({
					provider: "bitbucket",
					owner,
					repo,
					number: num,
					url: `https://bitbucket.org/${owner}/${repo}/pull-requests/${num}`,
				});
				const gl = parsePrRef(`https://gitlab.com/${owner}/${repo}/-/merge_requests/${num}`);
				expect(gl).toEqual({
					provider: "gitlab",
					owner,
					repo,
					number: num,
					url: `https://gitlab.com/${owner}/${repo}/-/merge_requests/${num}`,
				});
			}),
			{ numRuns: 40 },
		);

		fc.assert(
			fc.property(fc.string(), (raw) => {
				expect(() => parsePrRef(raw)).not.toThrow();
			}),
			{ numRuns: 100 },
		);
	});
});
