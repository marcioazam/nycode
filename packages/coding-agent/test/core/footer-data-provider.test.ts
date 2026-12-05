import { execFile, spawnSync } from "child_process";
import { existsSync, type FSWatcher, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let resolvedBranch = "main";

vi.mock("child_process", () => ({
	execFile: vi.fn(
		(
			_command: string,
			args: readonly string[],
			_options: unknown,
			callback: (error: Error | null, stdout: string, stderr: string) => void,
		) => {
			if (args.includes("symbolic-ref")) {
				setTimeout(
					() =>
						callback(
							resolvedBranch ? null : new Error("detached"),
							resolvedBranch ? `${resolvedBranch}\n` : "",
							"",
						),
					0,
				);
				return;
			}
			setTimeout(() => callback(new Error("unsupported"), "", ""), 0);
		},
	),
	spawnSync: vi.fn((_command: string, args: readonly string[]) => {
		if (args.includes("symbolic-ref")) {
			return { status: resolvedBranch ? 0 : 1, stdout: resolvedBranch ? `${resolvedBranch}\n` : "", stderr: "" };
		}
		return { status: 1, stdout: "", stderr: "" };
	}),
}));

import { FooterDataProvider } from "../../src/core/footer-data-provider.ts";
import { SAFE_INTERNAL_GIT_CONFIG_ARGS } from "../../src/git/hardened-git.ts";
import { gitCommand } from "../../src/management-http/tools-manager.ts";

type WorktreeFixture = {
	worktreeDir: string;
	reftableDir: string;
};

function createPlainReftableRepo(tempDir: string): string {
	const repoDir = join(tempDir, "repo");
	mkdirSync(join(repoDir, ".git", "reftable"), { recursive: true });
	writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/.invalid\n");
	return repoDir;
}

function createPlainRepo(tempDir: string): string {
	const repoDir = join(tempDir, "repo");
	mkdirSync(join(repoDir, ".git"), { recursive: true });
	writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
	return repoDir;
}

function createReftableWorktree(tempDir: string): WorktreeFixture {
	const repoDir = join(tempDir, "repo");
	const commonGitDir = join(repoDir, ".git");
	const gitDir = join(commonGitDir, "worktrees", "src");
	const worktreeDir = join(tempDir, "worktree");
	const reftableDir = join(commonGitDir, "reftable");

	mkdirSync(gitDir, { recursive: true });
	mkdirSync(reftableDir, { recursive: true });
	mkdirSync(worktreeDir, { recursive: true });

	writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/.invalid\n");
	writeFileSync(join(gitDir, "commondir"), "../..\n");
	writeFileSync(join(reftableDir, "tables.list"), "0\n");

	return { worktreeDir, reftableDir };
}

function emitReftableChange(provider: FooterDataProvider): void {
	const { reftableWatcher } = provider as unknown as { reftableWatcher: FSWatcher | null };
	expect(reftableWatcher).not.toBeNull();
	reftableWatcher?.emit("change", "change", "tables.list");
}

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
	const startedAt = Date.now();
	while (!condition()) {
		if (Date.now() - startedAt > timeoutMs) {
			throw new Error("Timed out waiting for condition");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

describe("FooterDataProvider reftable branch detection", () => {
	let originalCwd: string;
	let tempDir: string;

	beforeEach(() => {
		originalCwd = process.cwd();
		tempDir = mkdtempSync(join(tmpdir(), "footer-data-provider-"));
		resolvedBranch = "main";
		vi.mocked(spawnSync).mockClear();
		vi.mocked(execFile).mockClear();
	});

	afterEach(() => {
		process.chdir(originalCwd);
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("uses HEAD directly in a regular repo from a nested directory", () => {
		const repoDir = createPlainRepo(tempDir);
		const nestedDir = join(repoDir, "src", "nested");
		mkdirSync(nestedDir, { recursive: true });
		process.chdir(nestedDir);

		const provider = new FooterDataProvider(nestedDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
		}
	});

	it("resolves the branch via git when HEAD is .invalid in a reftable repo", () => {
		const repoDir = createPlainReftableRepo(tempDir);
		process.chdir(repoDir);

		const provider = new FooterDataProvider(repoDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			expect(vi.mocked(spawnSync)).toHaveBeenCalledWith(
				gitCommand(),
				[...SAFE_INTERNAL_GIT_CONFIG_ARGS, "--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"],
				expect.objectContaining({
					cwd: expect.stringMatching(/repo$/),
					env: expect.objectContaining({ GIT_TERMINAL_PROMPT: "0" }),
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
					timeout: 5000,
				}),
			);
			// Audit 25: inherited repo-local GIT_* variables never reach the footer's git.
			const options = vi.mocked(spawnSync).mock.calls[0]?.[2] as { env?: NodeJS.ProcessEnv } | undefined;
			expect(options?.env?.GIT_DIR).toBeUndefined();
		} finally {
			provider.dispose();
		}
	});

	it("resolves the branch via git in a reftable-backed worktree", () => {
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
		} finally {
			provider.dispose();
		}
	});

	it("treats an unresolved .invalid reftable HEAD as detached", () => {
		const repoDir = createPlainReftableRepo(tempDir);
		process.chdir(repoDir);
		resolvedBranch = "";

		const provider = new FooterDataProvider(repoDir);
		try {
			expect(provider.getGitBranch()).toBe("detached");
		} finally {
			provider.dispose();
		}
	});

	// Drive debounce behavior explicitly; native fs.watch delivery can race watcher startup.
	it("does not notify listeners when reftable updates keep the same branch", async () => {
		vi.useFakeTimers();
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			vi.mocked(spawnSync).mockClear();
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);

			emitReftableChange(provider);
			await vi.advanceTimersByTimeAsync(501);

			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
			expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
			expect(provider.getGitBranch()).toBe("main");
			expect(onBranchChange).not.toHaveBeenCalled();
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("debounces rapid reftable updates into a single async refresh", async () => {
		vi.useFakeTimers();
		const { worktreeDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			vi.mocked(execFile).mockClear();

			emitReftableChange(provider);
			emitReftableChange(provider);
			emitReftableChange(provider);
			await vi.advanceTimersByTimeAsync(499);
			expect(vi.mocked(execFile)).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(2);
			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(650);
			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("updates the cached branch when the reftable directory changes", async () => {
		const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
		process.chdir(worktreeDir);

		const provider = new FooterDataProvider(worktreeDir);
		try {
			expect(provider.getGitBranch()).toBe("main");
			resolvedBranch = "foo";
			const onBranchChange = vi.fn();
			provider.onBranchChange(onBranchChange);

			writeFileSync(join(reftableDir, "tables.list"), "1\n");
			// Real fs watcher events can arrive late under full-suite load.
			await waitFor(() => vi.mocked(execFile).mock.calls.length === 1, 10_000);
			await waitFor(() => provider.getGitBranch() === "foo", 10_000);

			expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
			expect(provider.getGitBranch()).toBe("foo");
			expect(onBranchChange).toHaveBeenCalledTimes(1);
		} finally {
			provider.dispose();
		}
	});

	it("retries git watchers 5 seconds after an async fs.watch error", async () => {
		vi.useFakeTimers();
		const repoDir = createPlainRepo(tempDir);
		process.chdir(repoDir);

		const provider = new FooterDataProvider(repoDir);
		try {
			const providerWithInternals = provider as unknown as {
				headWatcher: FSWatcher | null;
			};
			const originalWatcher = providerWithInternals.headWatcher;
			expect(originalWatcher).not.toBeNull();
			expect(originalWatcher?.listenerCount("error")).toBeGreaterThan(0);

			originalWatcher?.emit("error", new Error("simulated EMFILE"));
			expect(providerWithInternals.headWatcher).toBeNull();

			await vi.advanceTimersByTimeAsync(4999);
			expect(providerWithInternals.headWatcher).toBeNull();

			await vi.advanceTimersByTimeAsync(1);
			expect(providerWithInternals.headWatcher).not.toBeNull();
			expect(providerWithInternals.headWatcher).not.toBe(originalWatcher);
		} finally {
			provider.dispose();
			vi.useRealTimers();
		}
	});

	it("discards an in-flight branch refresh when setCwd switches to another repository", async () => {
		const repoA = join(tempDir, "repo-a");
		mkdirSync(join(repoA, ".git", "reftable"), { recursive: true });
		writeFileSync(join(repoA, ".git", "HEAD"), "ref: refs/heads/.invalid\n");

		const repoB = join(tempDir, "repo-b");
		mkdirSync(join(repoB, ".git"), { recursive: true });
		writeFileSync(join(repoB, ".git", "HEAD"), "ref: refs/heads/branch-b\n");

		resolvedBranch = "branch-a";
		let finishRepoARefresh: (() => void) | undefined;
		const repoARefreshStarted = new Promise<void>((resolve) => {
			vi.mocked(execFile).mockImplementationOnce(((_cmd: unknown, _args: unknown, _opts: unknown, cb: unknown) => {
				resolve();
				finishRepoARefresh = () => {
					(cb as (error: Error | null, stdout: string, stderr: string) => void)(null, "branch-a\n", "");
				};
				return {} as never;
			}) as unknown as typeof execFile);
		});

		const provider = new FooterDataProvider(repoA);
		try {
			expect(provider.getGitBranch()).toBe("branch-a");

			const refreshPromise = (
				provider as unknown as { refreshGitBranchAsync: () => Promise<void> }
			).refreshGitBranchAsync();
			await repoARefreshStarted;

			provider.setCwd(repoB);
			finishRepoARefresh?.();
			await refreshPromise;

			expect(provider.getGitBranch()).toBe("branch-b");
		} finally {
			provider.dispose();
		}
	});
});
