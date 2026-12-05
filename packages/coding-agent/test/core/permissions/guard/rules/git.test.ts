// S01-008: git global repository options (-C, --git-dir, --work-tree, --bare) must preserve branch detection for
// implicit force pushes, and fail closed when an overridden repository's branch cannot be determined.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";
import { checkGit } from "../../../../../src/core/permissions/guard/rules/git.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-git-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function makeRepo(relPath: string, branch: string): string {
	const dir = join(root, relPath);
	mkdirSync(join(dir, ".git"), { recursive: true });
	writeFileSync(join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
	return dir;
}

const mainRepo = makeRepo("main-repo", "main");
const nestedMainRepo = makeRepo("parent/subdir", "main");
const mainSubdir = join(mainRepo, "nested", "pkg");
mkdirSync(mainSubdir, { recursive: true });
const featureRepo = makeRepo("feature-repo", "feat/test");
const bareMainRepo = join(root, "bare-main.git");
mkdirSync(bareMainRepo, { recursive: true });
writeFileSync(join(bareMainRepo, "HEAD"), "ref: refs/heads/main\n");

const verdict = (command: string, cwd: string, bypass = false) =>
	decide({ tool: "Bash", input: { command }, cwd, project: cwd, bypass }).kind;

describe("git guard with global repository options (S01-008)", () => {
	it("denies implicit force push via -C into a repo on main, even under bypass", () => {
		const cmd = `git -C ${mainRepo} push --force`;
		expect(verdict(cmd, featureRepo, false)).toBe("deny");
		expect(verdict(cmd, featureRepo, true)).toBe("deny");
	});

	it("denies implicit force push via chained relative -C into a repo on main, even under bypass", () => {
		const cmd = "git -C parent -C subdir push --force";
		expect(verdict(cmd, root, false)).toBe("deny");
		expect(verdict(cmd, root, true)).toBe("deny");
	});

	it("denies implicit force push via attached -C<dir> into a repo on main, even under bypass", () => {
		const cmd = `git -C${mainRepo} push --force`;
		expect(verdict(cmd, featureRepo, false)).toBe("deny");
		expect(verdict(cmd, featureRepo, true)).toBe("deny");
	});

	it("denies implicit force push via -C into a nested subdirectory of a repo on main", () => {
		const cmd = `git -C ${mainSubdir} push --force`;
		expect(verdict(cmd, featureRepo, false)).toBe("deny");
		expect(verdict(cmd, featureRepo, true)).toBe("deny");
	});

	it("denies implicit force push via --git-dir= and --git-dir <dir> pointing to main, even under bypass", () => {
		for (const cmd of [
			`git --git-dir=${join(mainRepo, ".git")} push --force`,
			`git --git-dir ${join(mainRepo, ".git")} push --force`,
			`git -C parent --git-dir=${join("subdir", ".git")} push --force`,
			`git --git-dir=${join("subdir", ".git")} -C parent push --force`,
			`git --git-dir=${join(mainRepo, ".git")} --work-tree=${mainRepo} push --force`,
			`git --bare -C ${bareMainRepo} push --force`,
		]) {
			expect(verdict(cmd, root, false)).toBe("deny");
			expect(verdict(cmd, root, true)).toBe("deny");
		}
	});

	it("asks (and allows under bypass) for -C or --git-dir pointing to a feature branch", () => {
		for (const cmd of [
			`git -C ${featureRepo} push --force`,
			`git --git-dir=${join(featureRepo, ".git")} push --force`,
			`git --git-dir=${join(featureRepo, ".git")} --work-tree=${featureRepo} push --force`,
		]) {
			expect(verdict(cmd, mainRepo, false)).toBe("ask");
			expect(verdict(cmd, mainRepo, true)).toBe("allow");
		}
	});

	it("fails closed when repository overrides make the branch unknowable on implicit force push", () => {
		for (const cmd of [
			`git --work-tree=${featureRepo} push --force`,
			"git --git-dir=/nonexistent-s01-008/.git push --force",
			"git --git-dir= push --force",
			"git -C $UNKNOWN_REPO push --force",
			"git -C /nonexistent-s01-008 push --force",
			"git -C /nonexistent-s01-008 push --force origin HEAD",
		]) {
			expect(verdict(cmd, featureRepo, false)).toBe("deny");
			expect(verdict(cmd, featureRepo, true)).toBe("deny");
		}
	});

	it("keeps non-force pushes and explicit non-protected refspecs as ask", () => {
		for (const cmd of [
			`git -C ${mainRepo} push`,
			`git -C ${mainRepo} push --force origin feat/other`,
			`git -C ${nestedMainRepo} push --force origin HEAD:feat/other`,
		]) {
			expect(verdict(cmd, root, false)).toBe("ask");
			expect(verdict(cmd, root, true)).toBe("allow");
		}
	});

	it("handles dangling -C without crashing", () => {
		expect(checkGit(["-C"], root)).toEqual([]);
	});
});
