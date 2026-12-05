import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VERSION } from "../../../../src/config.ts";
import { commandOps, renameWithRetrySync } from "../../../../src/core/resources/package-manager/command-runner.ts";
import { npmOps } from "../../../../src/core/resources/package-manager/npm-operations.ts";
import { assertSafeGitUrlUserinfo } from "../../../../src/core/resources/package-manager/source-parsing.ts";
import { DefaultPackageManager } from "../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { pruneManagedReleases } from "../../../../src/self-update/managed-install.ts";
import { allowNetwork } from "../../../vitest-environment/allow-network.ts";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed:\n${result.stderr}`);
	}
	return result.stdout.trim();
}

function initGitRepo(repoDir: string): void {
	git(["init", "--initial-branch=main"], repoDir);
	git(["config", "--local", "user.email", "test@example.com"], repoDir);
	git(["config", "--local", "user.name", "Test"], repoDir);
}

function createCommit(repoDir: string, filename: string, content: string, message: string): string {
	writeFileSync(join(repoDir, filename), content, "utf-8");
	git(["add", filename], repoDir);
	git(["commit", "-m", message], repoDir);
	return git(["rev-parse", "HEAD"], repoDir);
}

function makeErrno(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: simulated lock`), { code });
}

describe("Achado 36 package staging, rename retry, and Git URL userinfo guard", () => {
	let tempDir: string;

	beforeEach(() => {
		allowNetwork();
		tempDir = join(tmpdir(), `nycode-pm-achado36-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	describe("renameWithRetrySync", () => {
		it.each([
			"EPERM",
			"EBUSY",
			"EACCES",
		] as const)("retries transient %s errors and succeeds once unlocked", (code) => {
			const source = join(tempDir, `src-${code}`);
			const target = join(tempDir, `dst-${code}`);
			writeFileSync(source, "payload", "utf-8");

			const delays: number[] = [];
			let attempts = 0;
			renameWithRetrySync(source, target, {
				maxAttempts: 5,
				delayMs: 25,
				sleepImpl: (ms) => delays.push(ms),
				renameImpl: (oldPath, newPath) => {
					attempts++;
					if (attempts < 3) {
						throw makeErrno(code);
					}
					writeFileSync(newPath, readFileSync(oldPath));
					rmSync(oldPath);
				},
			});

			expect(attempts).toBe(3);
			expect(delays).toEqual([25, 25]);
			expect(existsSync(source)).toBe(false);
			expect(readFileSync(target, "utf-8")).toBe("payload");
		});

		it("uses synchronous Atomics.wait sleep by default when retrying real renames", () => {
			const source = join(tempDir, "real-src");
			const target = join(tempDir, "real-dst");
			writeFileSync(source, "atomic", "utf-8");

			let attempts = 0;
			renameWithRetrySync(source, target, {
				maxAttempts: 4,
				delayMs: 1,
				renameImpl: (oldPath, newPath) => {
					attempts++;
					if (attempts === 1) {
						throw makeErrno("EPERM");
					}
					writeFileSync(newPath, readFileSync(oldPath));
					rmSync(oldPath);
				},
			});

			expect(attempts).toBe(2);
			expect(readFileSync(target, "utf-8")).toBe("atomic");
		});

		it("throws immediately on non-lock errors and after exhausting maxAttempts", () => {
			let nonRetryCalls = 0;
			expect(() =>
				renameWithRetrySync("a", "b", {
					maxAttempts: 5,
					sleepImpl: () => {},
					renameImpl: () => {
						nonRetryCalls++;
						throw makeErrno("ENOENT");
					},
				}),
			).toThrow("ENOENT");
			expect(nonRetryCalls).toBe(1);

			let retryCalls = 0;
			expect(() =>
				renameWithRetrySync("a", "b", {
					maxAttempts: 3,
					sleepImpl: () => {},
					renameImpl: () => {
						retryCalls++;
						throw makeErrno("EBUSY");
					},
				}),
			).toThrow("EBUSY");
			expect(retryCalls).toBe(3);
		});
	});

	describe("pruneManagedReleases", () => {
		it("retires old releases to <dir>.retired.<timestamp>.<rand> before removal and sweeps leftover retired dirs", () => {
			const managedRoot = join(tempDir, "managed");
			const releasesRoot = join(managedRoot, "releases");
			const activeVersion = "99.0.0";
			mkdirSync(join(releasesRoot, VERSION, "marker"), { recursive: true });
			mkdirSync(join(releasesRoot, activeVersion, "marker"), { recursive: true });
			mkdirSync(join(releasesRoot, "0.1.0", "sub"), { recursive: true });
			writeFileSync(join(releasesRoot, "0.1.0", "sub", "file.txt"), "old", "utf-8");
			mkdirSync(join(releasesRoot, "not-a-release"), { recursive: true });

			// Simulate a locked subdirectory inside 0.2.0 so rename succeeds while rmSync leaves the retired tree.
			const lockedParent = join(releasesRoot, "0.2.0", "locked");
			const canLock = process.platform !== "win32" && process.geteuid?.() !== 0;
			if (canLock) {
				mkdirSync(lockedParent, { recursive: true });
				writeFileSync(join(lockedParent, "addon.node"), "busy", "utf-8");
				chmodSync(lockedParent, 0o500);
			}

			try {
				pruneManagedReleases(managedRoot, activeVersion);

				const entriesAfterFirst = readdirSync(releasesRoot);
				expect(entriesAfterFirst).toContain(VERSION);
				expect(entriesAfterFirst).toContain(activeVersion);
				expect(entriesAfterFirst).toContain("not-a-release");
				expect(entriesAfterFirst).not.toContain("0.1.0");
				expect(entriesAfterFirst).not.toContain("0.2.0");

				if (canLock) {
					const retired = entriesAfterFirst.find((entry) => /^0\.2\.0\.retired\.\d+\.[0-9a-f]{8}$/.test(entry));
					expect(retired).toBeDefined();
					if (!retired) {
						throw new Error("Expected retired release directory");
					}

					// Unlock and verify the next prune sweeps up the previously retired directory.
					chmodSync(join(releasesRoot, retired, "locked"), 0o700);
					pruneManagedReleases(managedRoot, activeVersion);
					expect(readdirSync(releasesRoot).sort()).toEqual([VERSION, activeVersion, "not-a-release"].sort());
				}
			} finally {
				for (const entry of readdirSync(releasesRoot)) {
					const candidate = join(releasesRoot, entry, "locked");
					if (existsSync(candidate)) {
						chmodSync(candidate, 0o700);
					}
				}
			}
		});
	});

	describe("DefaultPackageManager.updateGit atomic staging and rollback", () => {
		const gitSource = "git:github.com/test/staged-ext";

		function createManager() {
			const remoteDir = join(tempDir, "remote");
			const agentDir = join(tempDir, "agent");
			const installedDir = join(agentDir, "git", "github.com", "test", "staged-ext");
			mkdirSync(remoteDir, { recursive: true });
			mkdirSync(join(agentDir, "git", "github.com", "test"), { recursive: true });

			initGitRepo(remoteDir);
			createCommit(
				remoteDir,
				"package.json",
				JSON.stringify({ name: "staged-ext", version: "1.0.0" }),
				"add package.json",
			);
			const v1Commit = createCommit(remoteDir, "index.ts", "export const v = 1;\n", "v1");

			git(["clone", remoteDir, installedDir], tempDir);
			const settingsManager = SettingsManager.inMemory();
			settingsManager.setPackages([gitSource]);
			const packageManager = new DefaultPackageManager({
				cwd: tempDir,
				agentDir,
				settingsManager,
				commandOutput: "capture",
			});

			return { remoteDir, agentDir, installedDir, packageManager, v1Commit };
		}

		it("stages into <targetDir>.stage.<ts>, swaps via <targetDir>.backup.<ts>, and removes backup on success", async () => {
			const { remoteDir, installedDir, packageManager } = createManager();
			const v2Commit = createCommit(remoteDir, "index.ts", "export const v = 2;\n", "v2");

			const renames: Array<[string, string]> = [];
			const originalRename = commandOps.renameGitDirectory;
			vi.spyOn(commandOps, "renameGitDirectory").mockImplementation((oldPath, newPath) => {
				renames.push([oldPath, newPath]);
				originalRename(oldPath, newPath);
			});
			let npmCwd: string | undefined;
			vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async (_state, _args, options) => {
				npmCwd = options?.cwd;
			});

			await packageManager.update();

			expect(npmCwd).toMatch(/staged-ext\.stage\.\d+/);
			expect(renames).toHaveLength(2);
			expect(renames[0]?.[0]).toBe(installedDir);
			expect(renames[0]?.[1]).toMatch(/staged-ext\.backup\.\d+$/);
			expect(renames[1]?.[0]).toMatch(/staged-ext\.stage\.\d+$/);
			expect(renames[1]?.[1]).toBe(installedDir);

			expect(git(["rev-parse", "HEAD"], installedDir)).toBe(v2Commit);
			expect(readFileSync(join(installedDir, "index.ts"), "utf-8")).toBe("export const v = 2;\n");
			const parentEntries = readdirSync(join(installedDir, ".."));
			expect(parentEntries.filter((name) => name.includes(".stage.") || name.includes(".backup."))).toEqual([]);
		});

		it("leaves live targetDir untouched when staged dependency install fails", async () => {
			const { remoteDir, installedDir, packageManager, v1Commit } = createManager();
			mkdirSync(join(installedDir, "node_modules", "keep-me"), { recursive: true });
			writeFileSync(join(installedDir, "node_modules", "keep-me", "index.js"), "module.exports = 1;\n");
			createCommit(remoteDir, "index.ts", "export const v = 2;\n", "v2");

			vi.spyOn(npmOps, "runNpmCommand").mockRejectedValue(new Error("npm install failed in stage"));

			await expect(packageManager.update()).rejects.toThrow("npm install failed in stage");

			expect(git(["rev-parse", "HEAD"], installedDir)).toBe(v1Commit);
			expect(readFileSync(join(installedDir, "index.ts"), "utf-8")).toBe("export const v = 1;\n");
			expect(readFileSync(join(installedDir, "node_modules", "keep-me", "index.js"), "utf-8")).toBe(
				"module.exports = 1;\n",
			);
			const parentEntries = readdirSync(join(installedDir, ".."));
			expect(parentEntries.filter((name) => name.includes(".stage.") || name.includes(".backup."))).toEqual([]);
		});

		it("automatically restores <backup> to <targetDir> when activating <stage> fails", async () => {
			const { remoteDir, installedDir, packageManager, v1Commit } = createManager();
			createCommit(remoteDir, "index.ts", "export const v = 2;\n", "v2");

			vi.spyOn(npmOps, "runNpmCommand").mockResolvedValue(undefined);
			const originalRename = commandOps.renameGitDirectory;
			let callCount = 0;
			vi.spyOn(commandOps, "renameGitDirectory").mockImplementation((oldPath, newPath) => {
				callCount++;
				if (callCount === 2) {
					throw new Error("simulated stage activation failure");
				}
				originalRename(oldPath, newPath);
			});

			await expect(packageManager.update()).rejects.toThrow("simulated stage activation failure");

			expect(callCount).toBe(3);
			expect(existsSync(installedDir)).toBe(true);
			expect(git(["rev-parse", "HEAD"], installedDir)).toBe(v1Commit);
			expect(readFileSync(join(installedDir, "index.ts"), "utf-8")).toBe("export const v = 1;\n");
			const parentEntries = readdirSync(join(installedDir, ".."));
			expect(parentEntries.filter((name) => name.includes(".stage.") || name.includes(".backup."))).toEqual([]);
		});
	});

	describe("Git URL userinfo backslash guard", () => {
		it.each([
			"https://evil.example\\@github.com/org/repo",
			"https://user\\pass@github.com/org/repo",
			"https://user%5cpass@github.com/org/repo",
			"https://user%5Cpass@github.com/org/repo",
			"ssh://git\\evil@github.com/org/repo",
			"git:git\\evil@github.com:org/repo",
			"git:user\\pass@example.com:org/repo@main",
			"git:user\\pass@github.com/org/repo",
			"git\\evil@github.com:org/repo",
		])("rejects %s before invoking git", async (maliciousUrl) => {
			expect(() => assertSafeGitUrlUserinfo(maliciousUrl)).toThrow(/backslash in userinfo/i);

			const agentDir = join(tempDir, "agent-guard");
			mkdirSync(agentDir, { recursive: true });
			const packageManager = new DefaultPackageManager({
				cwd: tempDir,
				agentDir,
				settingsManager: SettingsManager.inMemory(),
			});
			const runSpy = vi.spyOn(commandOps, "runCommand");

			await expect(packageManager.install(maliciousUrl)).rejects.toThrow(/backslash in userinfo/i);
			expect(runSpy).not.toHaveBeenCalled();
		});

		it.each([
			"https://github.com/org/repo",
			"https://token@github.com/org/repo@v1.2.3",
			"ssh://git@github.com/org/repo",
			"git:git@github.com:org/repo@v1.0.0",
			"git:github.com/org/repo",
			"C:\\Users\\alice@corp\\local-ext",
		])("allows safe URL or path %s", (safeInput) => {
			expect(() => assertSafeGitUrlUserinfo(safeInput)).not.toThrow();
		});
	});
});
