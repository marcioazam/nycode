import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repoRoot } from "../../../../src/extensions/_shared/project/project-root.ts";

describe("project-root worktree detection", () => {
	let root: string;

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-project-root-"));
	});

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function makeWorktree(name: string): { main: string; worktree: string; adminDir: string } {
		const main = path.join(root, "main");
		const adminDir = path.join(main, ".git", "worktrees", name);
		const worktree = path.join(root, name);
		fs.mkdirSync(adminDir, { recursive: true });
		fs.mkdirSync(worktree, { recursive: true });
		fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${adminDir}\n`);
		fs.writeFileSync(path.join(adminDir, "gitdir"), `${path.join(worktree, ".git")}\n`);
		return { main, worktree, adminDir };
	}

	function spyReadFileSync(): { calls: number; restore: () => void } {
		const orig = fs.readFileSync;
		const state = {
			calls: 0,
			restore: () => {
				fs.readFileSync = orig;
				syncBuiltinESMExports();
			},
		};
		fs.readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
			state.calls++;
			return orig.apply(fs, args);
		}) as typeof fs.readFileSync;
		syncBuiltinESMExports();
		return state;
	}

	it("resolves a valid worktree below the size cap to its main checkout", () => {
		const { main, worktree } = makeWorktree("wt-valid");
		expect(repoRoot(worktree)).toBe(main);
	});

	it("S02R3-13: rejects an oversized .git file without reading it into memory", () => {
		const { worktree, adminDir } = makeWorktree("wt-big-dotgit");
		const header = `gitdir: ${adminDir}\n`;
		const oversized = header + "x".repeat(4097 - header.length);
		fs.writeFileSync(path.join(worktree, ".git"), oversized);

		const spy = spyReadFileSync();
		try {
			expect(repoRoot(worktree)).toBe(worktree);
			expect(spy.calls).toBe(0);
		} finally {
			spy.restore();
		}
	});

	it("S02R3-13: rejects an oversized worktree gitdir file without reading it into memory", () => {
		const { worktree, adminDir } = makeWorktree("wt-big-gitdir");
		const header = `${path.join(worktree, ".git")}\n`;
		const oversized = header + "y".repeat(4097 - header.length);
		fs.writeFileSync(path.join(adminDir, "gitdir"), oversized);

		const spy = spyReadFileSync();
		try {
			expect(repoRoot(worktree)).toBe(worktree);
			expect(spy.calls).toBe(0);
		} finally {
			spy.restore();
		}
	});
});
