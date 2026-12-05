import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { copyWorktreeIncludes } from "../../../src/core/worktree/include.ts";
import { checkWorktreeIsolation } from "../../../src/core/worktree/isolation.ts";
import {
	buildTmuxWorktreeArgs,
	createWorktree,
	listWorktrees,
	removeWorktree,
} from "../../../src/core/worktree/manager.ts";
import { cleanupAgentWorktree, createAgentWorktree } from "../../../src/extensions/subagent/core/worktree.ts";
import worktreeToolsExtension from "../../../src/extensions/worktree-tools/index.ts";

let root: string;
let repoDir: string;
let outsideDir: string;

function gitSync(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.com",
		},
		encoding: "utf8",
	}).trim();
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-wt-test-"));
	repoDir = join(root, "repo");
	outsideDir = join(root, "outside");
	mkdirSync(join(repoDir, "packages", "a"), { recursive: true });
	mkdirSync(join(repoDir, "packages", "b"), { recursive: true });
	mkdirSync(join(repoDir, "node_modules", "pkg"), { recursive: true });
	mkdirSync(outsideDir, { recursive: true });

	gitSync(repoDir, "init", "-b", "main");
	writeFileSync(join(repoDir, ".gitignore"), ".env.local\nnode_modules/\n.nycode/\n");
	writeFileSync(join(repoDir, "README.md"), "# Repo\n");
	writeFileSync(join(repoDir, "packages", "a", "index.ts"), "export const a = 1;\n");
	writeFileSync(join(repoDir, "packages", "b", "index.ts"), "export const b = 2;\n");
	writeFileSync(join(repoDir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
	writeFileSync(join(repoDir, ".env.local"), "LOCAL_PORT=3000\n");
	writeFileSync(join(outsideDir, "secret.txt"), "TOP_SECRET\n");
	gitSync(repoDir, "add", ".");
	gitSync(repoDir, "commit", "-m", "init");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Finding 32: Worktree manager, .worktreeinclude, isolation & worktree-tools", () => {
	it("creates, lists, and removes worktrees with sparsePaths and symlinkDirectories", async () => {
		const created = await createWorktree({
			repoCwd: repoDir,
			name: "feat-sparse",
			sparsePaths: ["packages/a"],
			symlinkDirectories: ["node_modules", "../outside"],
			projectTrusted: true,
		});
		expect(created.kind).toBe("created");
		if (created.kind !== "created") return;

		expect(existsSync(join(created.worktree.dir, "packages", "a", "index.ts"))).toBe(true);
		expect(existsSync(join(created.worktree.dir, "packages", "b", "index.ts"))).toBe(false);
		expect(lstatSync(join(created.worktree.dir, "node_modules")).isSymbolicLink()).toBe(true);
		expect(existsSync(join(created.worktree.dir, "outside"))).toBe(false);

		const list = await listWorktrees(repoDir);
		expect(list.some((w) => w.branch === created.worktree.branch)).toBe(true);

		const removed = await removeWorktree({ repoCwd: repoDir, worktree: created.worktree });
		expect(removed.kind).toBe("removed");
		expect(existsSync(created.worktree.dir)).toBe(false);
	});

	it("copies .worktreeinclude when trusted, skips when untrusted, and rejects traversal/symlinks/.git", async () => {
		symlinkSync(join(outsideDir, "secret.txt"), join(repoDir, "escape.env"));
		writeFileSync(
			join(repoDir, ".worktreeinclude"),
			[".env.local", "escape.env", "../outside/secret.txt", ".git/config"].join("\n"),
		);

		const untrusted = await createWorktree({ repoCwd: repoDir, name: "untrusted", projectTrusted: false });
		expect(untrusted.kind).toBe("created");
		if (untrusted.kind !== "created") return;
		expect(existsSync(join(untrusted.worktree.dir, ".env.local"))).toBe(false);
		await removeWorktree({ repoCwd: repoDir, worktree: untrusted.worktree, force: true });

		const trusted = await createWorktree({ repoCwd: repoDir, name: "trusted", projectTrusted: true });
		expect(trusted.kind).toBe("created");
		if (trusted.kind !== "created") return;
		expect(readFileSync(join(trusted.worktree.dir, ".env.local"), "utf8")).toBe("LOCAL_PORT=3000\n");
		expect(existsSync(join(trusted.worktree.dir, "escape.env"))).toBe(false);

		// Direct check on copyWorktreeIncludes rejections
		const wt2 = join(root, "wt-direct");
		mkdirSync(wt2, { recursive: true });
		const res = copyWorktreeIncludes({ repoRoot: repoDir, worktreeDir: wt2, projectTrusted: true });
		expect(res.copied).toContain(".env.local");
		expect(res.rejected.some((r) => r.path.includes(".."))).toBe(true);
		expect(res.rejected.some((r) => r.path.includes(".git"))).toBe(true);
		expect(res.rejected.some((r) => r.path === "escape.env" && r.reason.includes("symlink"))).toBe(true);

		await removeWorktree({ repoCwd: repoDir, worktree: trusted.worktree, force: true });
	});

	it("enforces checkWorktreeIsolation against git -C, --git-dir, --work-tree, GIT_DIR, and cd escapes", () => {
		const wtDir = join(repoDir, ".nycode", "worktrees", "wt1");
		mkdirSync(join(wtDir, "sub"), { recursive: true });

		expect(checkWorktreeIsolation("git status", wtDir).kind).toBe("allow");
		expect(checkWorktreeIsolation("cd sub && git diff", wtDir).kind).toBe("allow");
		expect(checkWorktreeIsolation(`git -C ${repoDir} status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`git --git-dir=${repoDir}/.git status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`git --work-tree=${repoDir} status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation(`GIT_DIR=${repoDir}/.git git status`, wtDir).kind).toBe("deny");
		expect(checkWorktreeIsolation("cd ../.. && ls", wtDir).kind).toBe("deny");
	});

	it("delegates subagent createAgentWorktree/cleanupAgentWorktree and preserves dirty worktrees", async () => {
		const wt = await createAgentWorktree(repoDir, "worker");
		expect("error" in wt).toBe(false);
		if ("error" in wt) return;

		writeFileSync(join(wt.dir, "dirty.txt"), "changes\n");
		expect(await cleanupAgentWorktree(repoDir, wt)).toBe("kept");
		expect(existsSync(wt.dir)).toBe(true);

		rmSync(join(wt.dir, "dirty.txt"));
		expect(await cleanupAgentWorktree(repoDir, wt)).toBe("removed");
	});

	it("registers deferred enter_worktree/exit_worktree, refuses dirty removal without force, and blocks escaping bash", async () => {
		const tools: Record<string, { exposure?: string; execute: (...args: unknown[]) => Promise<unknown> }> = {};
		const handlers: Record<string, (...args: unknown[]) => unknown> = {};
		const api = {
			registerTool: (def: {
				name: string;
				exposure?: string;
				execute: (...args: unknown[]) => Promise<unknown>;
			}) => {
				tools[def.name] = def;
			},
			on: (event: string, fn: (...args: unknown[]) => unknown) => {
				handlers[event] = fn;
			},
			getSettings: () => ({}),
			events: { emit: vi.fn(), on: vi.fn() },
		} as unknown as ExtensionAPI;

		worktreeToolsExtension(api);
		const enterTool = tools.enter_worktree;
		const exitTool = tools.exit_worktree;
		const toolCallHandler = handlers.tool_call;
		if (!enterTool || !exitTool || !toolCallHandler) {
			throw new Error("Expected enter_worktree, exit_worktree, and tool_call handler to be registered");
		}
		expect(enterTool.exposure).toBe("deferred");
		expect(exitTool.exposure).toBe("deferred");

		const ctx = {
			cwd: repoDir,
			hasUI: true,
			isProjectTrusted: () => true,
			ui: {
				confirm: vi.fn(async () => true),
				setStatus: vi.fn(),
				theme: { fg: (_c: string, s: string) => s },
			},
		} as unknown as ExtensionContext;

		const entered = (await enterTool.execute("t1", { name: "session-wt" }, undefined, undefined, ctx)) as {
			details: { worktree: { dir: string } };
		};
		const wtDir = entered.details.worktree.dir;
		expect(existsSync(wtDir)).toBe(true);

		// Isolation check via tool_call
		const blocked = toolCallHandler(
			{ toolName: "bash", input: { command: `git -C ${repoDir} status` } },
			{
				...ctx,
				cwd: wtDir,
			},
		) as { block?: boolean };
		expect(blocked?.block).toBe(true);

		// Dirty exit_worktree without force refuses
		writeFileSync(join(wtDir, "uncommitted.txt"), "wip\n");
		const refused = (await exitTool.execute("t2", { action: "remove" }, undefined, undefined, ctx)) as {
			details: { exited: boolean; dirty?: boolean };
		};
		expect(refused.details.exited).toBe(false);
		expect(refused.details.dirty).toBe(true);
		expect(existsSync(wtDir)).toBe(true);

		// With force: true removes cleanly
		const forced = (await exitTool.execute("t3", { action: "remove", force: true }, undefined, undefined, ctx)) as {
			details: { exited: boolean };
		};
		expect(forced.details.exited).toBe(true);
		expect(existsSync(wtDir)).toBe(false);
	});

	it("builds tmux window arguments cleanly", () => {
		const args = buildTmuxWorktreeArgs({
			worktreeDir: "/tmp/wt",
			windowName: "nycode-wt",
			command: ["nycode", "--session", "abc"],
		});
		expect(args).toEqual(["new-window", "-c", "/tmp/wt", "-n", "nycode-wt", "--", "nycode", "--session", "abc"]);
	});
});
