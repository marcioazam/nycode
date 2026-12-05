// DefaultPackageManager: offline mode and network timeouts.

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commandOps, runCommandCapture } from "../../../../../src/core/resources/package-manager/command-runner.ts";
import { gitOps } from "../../../../../src/core/resources/package-manager/git-operations.ts";
import {
	getLatestNpmVersion,
	getNpmInstallPath,
	npmOps,
} from "../../../../../src/core/resources/package-manager/npm-operations.ts";
import { resolutionOps } from "../../../../../src/core/resources/package-manager/resource-resolution.ts";
import { parseSource } from "../../../../../src/core/resources/package-manager/source-parsing.ts";
import {
	createPackageManagerState,
	getGitInstallPath,
	type ProgressEvent,
} from "../../../../../src/core/resources/package-manager/types.ts";
import { DefaultPackageManager } from "../../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import {
	agentDir,
	fakeNpmInstall,
	MockSpawnedProcess,
	packageManager,
	pathEndsWith,
	setPackageManager,
	setSettingsManager,
	settingsManager,
	tempDir,
} from "./package-manager-test-support.ts";

const pmState = () => createPackageManagerState({ cwd: tempDir, agentDir, settingsManager });

describe("DefaultPackageManager", () => {
	describe("offline mode and network timeouts", () => {
		it("should update npm range packages using the configured spec", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('["1.0.0","1.2.0"]');
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async () => {
				// npm replaces the package: the previous directory was moved to the install backup.
				mkdirSync(installedPath, { recursive: true });
				writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.2.0" }));
			});

			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));
			await packageManager.update("npm:example");

			// The result is a separate event, so each start still has exactly one complete.
			expect(events.map((event) => [event.type, event.source, event.message])).toEqual([
				["start", "npm:example@^1.0.0", "Updating npm:example@^1.0.0..."],
				["complete", "npm:example@^1.0.0", undefined],
				["result", "npm:example@^1.0.0", "npm:example@^1.0.0 (project) 1.0.0 -> 1.2.0"],
			]);

			expect(runCommandCaptureSpy).toHaveBeenCalledWith(
				"npm",
				["view", "example@^1.0.0", "version", "--json"],
				expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
			);
			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				[
					"install",
					"example@^1.0.0",
					"--prefix",
					realpathSync(join(tempDir, ".nycode", "npm")),
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
				undefined,
			);
		});

		it("should skip project npm update when installed version matches latest", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.3.1" }));
			settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

			const runCommandCaptureSpy = vi
				.spyOn(commandOps, "runCommandCapture")
				.mockResolvedValue('["1.0.0","1.3.1","1.0.2"]');
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			const updated: string[] = [];
			packageManager.setProgressCallback((event) => {
				if (event.type === "result" && event.action === "update" && event.message) updated.push(event.message);
			});
			await packageManager.update("npm:example");

			expect(updated).toEqual([]);

			expect(runCommandCaptureSpy).toHaveBeenCalledWith(
				"npm",
				["view", "example@^1.0.0", "version", "--json"],
				expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
			);
			expect(runCommandSpy).not.toHaveBeenCalled();
		});

		it("should skip npm updates when the installed version is newer than the registry version", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "2.0.0" }));
			settingsManager.setProjectPackages(["npm:example"]);

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.9.0"');
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.update("npm:example");

			expect(runCommandCaptureSpy).toHaveBeenCalledWith(
				"npm",
				["view", "example", "version", "--json"],
				expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
			);
			expect(runCommandSpy).not.toHaveBeenCalled();
		});

		it("should migrate legacy user npm installs into the managed npm root during update", async () => {
			const legacyRoot = join(tempDir, "legacy-global", "node_modules");
			const legacyPath = join(legacyRoot, "legacy-pkg");
			const managedPath = join(agentDir, "npm", "node_modules", "legacy-pkg");
			mkdirSync(legacyPath, { recursive: true });
			writeFileSync(join(legacyPath, "package.json"), JSON.stringify({ name: "legacy-pkg", version: "1.0.0" }));
			settingsManager.setPackages(["npm:legacy-pkg"]);

			vi.spyOn(npmOps, "getGlobalNpmRoot").mockReturnValue(legacyRoot);
			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.0.0"');
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				expect(command).toBe("npm");
				expect(args).toEqual([
					"install",
					"legacy-pkg@latest",
					"--prefix",
					realpathSync(join(agentDir, "npm")),
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				]);
				mkdirSync(managedPath, { recursive: true });
				writeFileSync(join(managedPath, "package.json"), JSON.stringify({ name: "legacy-pkg", version: "1.0.0" }));
			});

			expect(packageManager.getInstalledPath("npm:legacy-pkg", "user")).toBe(legacyPath);

			await packageManager.update("npm:legacy-pkg");

			expect(runCommandCaptureSpy).not.toHaveBeenCalled();
			expect(runCommandSpy).toHaveBeenCalledTimes(1);
			expect(packageManager.getInstalledPath("npm:legacy-pkg", "user")).toBe(managedPath);
		});

		it("should batch npm updates per scope and run git updates in parallel while skipping pinned npm and current packages", async () => {
			const userOldPath = join(agentDir, "npm", "node_modules", "user-old");
			const userCurrentPath = join(agentDir, "npm", "node_modules", "user-current");
			const userUnknownPath = join(agentDir, "npm", "node_modules", "user-unknown");
			const projectOldPath = join(tempDir, ".nycode", "npm", "node_modules", "project-old");
			const projectCurrentPath = join(tempDir, ".nycode", "npm", "node_modules", "project-current");
			const installPaths = [userOldPath, userCurrentPath, userUnknownPath, projectOldPath, projectCurrentPath];
			for (const installPath of installPaths) {
				mkdirSync(installPath, { recursive: true });
			}
			writeFileSync(join(userOldPath, "package.json"), JSON.stringify({ name: "user-old", version: "1.0.0" }));
			writeFileSync(
				join(userCurrentPath, "package.json"),
				JSON.stringify({ name: "user-current", version: "1.0.0" }),
			);
			writeFileSync(
				join(userUnknownPath, "package.json"),
				JSON.stringify({ name: "user-unknown", version: "1.0.0" }),
			);
			writeFileSync(join(projectOldPath, "package.json"), JSON.stringify({ name: "project-old", version: "1.0.0" }));
			writeFileSync(
				join(projectCurrentPath, "package.json"),
				JSON.stringify({ name: "project-current", version: "1.0.0" }),
			);

			settingsManager.setPackages([
				"npm:user-old",
				"npm:user-current",
				"npm:user-unknown",
				"npm:user-pinned@1.0.0",
				"git:github.com/example/user-repo-a",
				"git:github.com/example/user-repo-b",
				"git:github.com/example/user-repo-pinned@v1",
			]);
			settingsManager.setProjectPackages([
				"npm:project-old",
				"npm:project-current",
				"npm:project-missing",
				"git:github.com/example/project-repo-a",
			]);

			const runCommandCaptureSpy = vi
				.spyOn(commandOps, "runCommandCapture")
				.mockImplementation(async (_command, args) => {
					if (args[0] !== "view") {
						throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
					}
					switch (args[1]) {
						case "user-old":
						case "project-old":
							return '"2.0.0"';
						case "user-current":
						case "project-current":
							return '"1.0.0"';
						case "user-unknown":
							throw new Error("registry unavailable");
						default:
							throw new Error(`Unexpected package lookup: ${args[1]}`);
					}
				});

			let activeNpmUpdates = 0;
			let maxConcurrentNpmUpdates = 0;
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command !== "npm") {
					throw new Error(`Unexpected runCommand call: ${command} ${args.join(" ")}`);
				}
				activeNpmUpdates += 1;
				maxConcurrentNpmUpdates = Math.max(maxConcurrentNpmUpdates, activeNpmUpdates);
				await new Promise((resolve) => setTimeout(resolve, 20));
				activeNpmUpdates -= 1;
				await fakeNpmInstall("2.0.0")(command, args);
			});

			let activeGitUpdates = 0;
			let maxConcurrentGitUpdates = 0;
			const updateGitSpy = vi.spyOn(gitOps, "updateGit").mockImplementation(async () => {
				activeGitUpdates += 1;
				maxConcurrentGitUpdates = Math.max(maxConcurrentGitUpdates, activeGitUpdates);
				await new Promise((resolve) => setTimeout(resolve, 20));
				activeGitUpdates -= 1;
			});

			await packageManager.update();

			expect(runCommandCaptureSpy).toHaveBeenCalledTimes(5);
			expect(runCommandSpy).toHaveBeenCalledTimes(2);
			expect(runCommandSpy).toHaveBeenNthCalledWith(
				1,
				"npm",
				[
					"install",
					"user-old@latest",
					"user-unknown@latest",
					"--prefix",
					realpathSync(join(agentDir, "npm")),
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
				undefined,
			);
			expect(runCommandSpy).toHaveBeenNthCalledWith(
				2,
				"npm",
				[
					"install",
					"project-old@latest",
					"project-missing@latest",
					"--prefix",
					realpathSync(join(tempDir, ".nycode", "npm")),
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
				undefined,
			);
			expect(updateGitSpy).toHaveBeenCalledTimes(4);
			expect(maxConcurrentNpmUpdates).toBeGreaterThan(1);
			expect(maxConcurrentGitUpdates).toBeGreaterThan(1);
		});

		it("should warn when an npm update leaves the installed version unchanged", async () => {
			const stalePath = join(agentDir, "npm", "node_modules", "stale-pkg");
			const freshPath = join(agentDir, "npm", "node_modules", "fresh-pkg");
			mkdirSync(stalePath, { recursive: true });
			mkdirSync(freshPath, { recursive: true });
			writeFileSync(join(stalePath, "package.json"), JSON.stringify({ name: "stale-pkg", version: "1.0.0" }));
			writeFileSync(join(freshPath, "package.json"), JSON.stringify({ name: "fresh-pkg", version: "1.0.0" }));
			settingsManager.setPackages(["npm:stale-pkg", "npm:fresh-pkg"]);

			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.0.1"');
			vi.spyOn(commandOps, "runCommand").mockImplementation(async () => {
				// Simulate npm resolving stale metadata for stale-pkg only (it reinstalls 1.0.0).
				mkdirSync(stalePath, { recursive: true });
				mkdirSync(freshPath, { recursive: true });
				writeFileSync(join(stalePath, "package.json"), JSON.stringify({ name: "stale-pkg", version: "1.0.0" }));
				writeFileSync(join(freshPath, "package.json"), JSON.stringify({ name: "fresh-pkg", version: "1.0.1" }));
			});

			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));

			await packageManager.update();

			const warnings = events.filter((event) => event.type === "progress");
			expect(warnings).toHaveLength(1);
			expect(warnings[0].source).toBe("npm:stale-pkg");
			expect(warnings[0].message).toContain("is still 1.0.0");
			expect(warnings[0].message).toContain("1.0.1");
		});

		it("should suggest npm source prefixes for update lookups", async () => {
			settingsManager.setProjectPackages(["npm:example"]);

			await expect(packageManager.update("example")).rejects.toThrow(
				"No matching package found for example. Did you mean npm:example?",
			);
		});

		it("should suggest git source prefixes for update lookups", async () => {
			settingsManager.setProjectPackages(["git:github.com/example/repo"]);

			await expect(packageManager.update("github.com/example/repo")).rejects.toThrow(
				"No matching package found for github.com/example/repo. Did you mean git:github.com/example/repo?",
			);
		});

		it("should skip installing missing package sources when offline", async () => {
			process.env.NYCODE_OFFLINE = "1";
			settingsManager.setProjectPackages(["npm:missing-package", "git:github.com/example/missing-repo"]);

			const installParsedSourceSpy = vi.spyOn(resolutionOps, "installParsedSource");

			const result = await packageManager.resolve();
			const allResources = [...result.extensions, ...result.skills, ...result.prompts, ...result.themes];
			expect(allResources.some((r) => r.metadata.origin === "package")).toBe(false);
			expect(installParsedSourceSpy).not.toHaveBeenCalled();
		});

		it("should skip refreshing temporary git sources when offline", async () => {
			process.env.NYCODE_OFFLINE = "1";
			const gitSource = "git:github.com/example/repo";
			const parsedGitSource = parseSource(gitSource);
			if (parsedGitSource.type !== "git") throw new Error("Expected git source");
			const installedPath = getGitInstallPath(pmState(), parsedGitSource, "temporary");

			mkdirSync(join(installedPath, "extensions"), { recursive: true });
			writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");

			const refreshTemporaryGitSourceSpy = vi.spyOn(gitOps, "refreshTemporaryGitSource");

			const result = await packageManager.resolveExtensionSources([gitSource], { temporary: true });
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled)).toBe(true);
			expect(refreshTemporaryGitSourceSpy).not.toHaveBeenCalled();
		});

		// https://github.com/earendil-works/pi/issues/9982
		it("should load a new checkout when a pinned temporary git source changes ref", async () => {
			const oldSource = "git:github.com/example/repo@aaaaaaa";
			const newSource = "git:github.com/example/repo@bbbbbbb";
			const oldParsed = parseSource(oldSource);
			const newParsed = parseSource(newSource);
			if (oldParsed.type !== "git" || newParsed.type !== "git") {
				throw new Error("Expected git sources");
			}

			const oldPath = getGitInstallPath(pmState(), oldParsed, "temporary");
			mkdirSync(join(oldPath, "extensions"), { recursive: true });
			writeFileSync(join(oldPath, "extensions", "old.ts"), "export default function() {};");

			const installParsedSourceSpy = vi.spyOn(resolutionOps, "installParsedSource").mockImplementation(async () => {
				const newPath = getGitInstallPath(pmState(), newParsed, "temporary");
				mkdirSync(join(newPath, "extensions"), { recursive: true });
				writeFileSync(join(newPath, "extensions", "new.ts"), "export default function() {};");
			});

			const result = await packageManager.resolveExtensionSources([newSource], { temporary: true });
			expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/new.ts") && r.enabled)).toBe(true);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/old.ts"))).toBe(false);
		});

		// https://github.com/earendil-works/pi/issues/11375
		it("should refresh temporary git sources with a branch ref", async () => {
			const source = "git:github.com/example/repo@main";
			const parsed = parseSource(source);
			if (parsed.type !== "git") throw new Error("Expected git source");
			const installedPath = getGitInstallPath(pmState(), parsed, "temporary");
			mkdirSync(join(installedPath, "extensions"), { recursive: true });
			writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");

			const updateGitSpy = vi.spyOn(gitOps, "updateGit").mockResolvedValue(undefined);

			const result = await packageManager.resolveExtensionSources([source], { temporary: true });
			expect(updateGitSpy).toHaveBeenCalledTimes(1);
			expect(updateGitSpy.mock.calls[0]?.[1]).toMatchObject({ ref: "main" });
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled)).toBe(true);
		});

		it("should not refresh temporary git sources pinned to the checked-out commit", async () => {
			const source = "git:github.com/example/repo@abc1234";
			const parsed = parseSource(source);
			if (parsed.type !== "git") throw new Error("Expected git source");
			mkdirSync(getGitInstallPath(pmState(), parsed, "temporary"), { recursive: true });

			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue("ABC1234def5678901234567890123456789012345\n");
			const updateGitSpy = vi.spyOn(gitOps, "updateGit").mockResolvedValue(undefined);

			await packageManager.resolveExtensionSources([source], { temporary: true });
			expect(updateGitSpy).not.toHaveBeenCalled();
		});

		it("should refresh unpinned temporary npm sources when a newer version exists", async () => {
			const source = "npm:example";
			const parsed = parseSource(source);
			if (parsed.type !== "npm") throw new Error("Expected npm source");
			const installedPath = getNpmInstallPath(pmState(), parsed, "temporary");
			mkdirSync(join(installedPath, "extensions"), { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");

			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.1.0"');
			const runNpmCommandSpy = vi.spyOn(npmOps, "runNpmCommand").mockRejectedValue(new Error("network down"));

			const result = await packageManager.resolveExtensionSources([source], { temporary: true });
			expect(runNpmCommandSpy).toHaveBeenCalledTimes(1);
			expect(runNpmCommandSpy.mock.calls[0]?.[1]).toContain("example@latest");
			// A failed refresh keeps loading the cached install.
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled)).toBe(true);
		});

		it("should not refresh temporary npm sources when already up to date or pinned", async () => {
			for (const source of ["npm:example", "npm:example@1.0.0"]) {
				const parsed = parseSource(source);
				if (parsed.type !== "npm") throw new Error("Expected npm source");
				const installedPath = getNpmInstallPath(pmState(), parsed, "temporary");
				mkdirSync(installedPath, { recursive: true });
				writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			}

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.0.0"');
			const runNpmCommandSpy = vi.spyOn(npmOps, "runNpmCommand").mockResolvedValue(undefined);

			await packageManager.resolveExtensionSources(["npm:example"], { temporary: true });
			await packageManager.resolveExtensionSources(["npm:example@1.0.0"], { temporary: true });
			expect(runCommandCaptureSpy).toHaveBeenCalledTimes(1);
			expect(runNpmCommandSpy).not.toHaveBeenCalled();
		});

		it("should not run npm view during resolve for installed unpinned packages", async () => {
			process.env.NYCODE_OFFLINE = "1";
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(join(installedPath, "extensions"), { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");
			settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture");

			const result = await packageManager.resolve();
			expect(result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled)).toBe(true);
			expect(runCommandCaptureSpy).not.toHaveBeenCalled();
		});

		it("should reinstall pinned npm packages when installed version does not match", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			settingsManager.setProjectPackages(["npm:example@2.0.0"]);

			const installParsedSourceSpy = vi.spyOn(resolutionOps, "installParsedSource").mockResolvedValue(undefined);

			await packageManager.resolve();
			expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
		});

		it("should not check package updates when offline", async () => {
			process.env.NYCODE_OFFLINE = "1";
			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture");

			const updates = await packageManager.checkForAvailableUpdates();
			expect(updates).toEqual([]);
			expect(runCommandCaptureSpy).not.toHaveBeenCalled();
		});

		it("should report updates for installed unpinned npm packages", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			settingsManager.setProjectPackages(["npm:example"]);

			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.2.3"');

			const updates = await packageManager.checkForAvailableUpdates();
			expect(updates).toEqual([
				{
					source: "npm:example",
					displayName: "example",
					type: "npm",
					scope: "project",
				},
			]);
		});

		it("should not report npm updates when the installed version is newer than the registry version", async () => {
			const installedPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedPath, { recursive: true });
			writeFileSync(join(installedPath, "package.json"), JSON.stringify({ name: "example", version: "2.0.0" }));
			settingsManager.setProjectPackages(["npm:example"]);

			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.9.0"');

			const updates = await packageManager.checkForAvailableUpdates();
			expect(updates).toEqual([]);
		});

		it("should skip pinned packages when checking for updates", async () => {
			const installedNpmPath = join(tempDir, ".nycode", "npm", "node_modules", "example");
			mkdirSync(installedNpmPath, { recursive: true });
			writeFileSync(join(installedNpmPath, "package.json"), JSON.stringify({ name: "example", version: "1.0.0" }));
			const parsedGitSource = parseSource("git:github.com/example/repo@v1");
			if (parsedGitSource.type !== "git") throw new Error("Expected git source");
			const installedGitPath = getGitInstallPath(pmState(), parsedGitSource, "project");
			mkdirSync(installedGitPath, { recursive: true });

			settingsManager.setProjectPackages(["npm:example@1.0.0", "git:github.com/example/repo@v1"]);

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture");
			const gitUpdateSpy = vi.spyOn(gitOps, "gitHasAvailableUpdate");

			const updates = await packageManager.checkForAvailableUpdates();
			expect(updates).toEqual([]);
			expect(runCommandCaptureSpy).not.toHaveBeenCalled();
			expect(gitUpdateSpy).not.toHaveBeenCalled();
		});

		it("should use npm view to fetch latest version", async () => {
			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.2.3"');

			const latest = await getLatestNpmVersion(pmState(), "example");
			expect(latest).toBe("1.2.3");
			expect(runCommandCaptureSpy).toHaveBeenCalledTimes(1);
			expect(runCommandCaptureSpy).toHaveBeenCalledWith(
				"npm",
				["view", "example", "version", "--json"],
				expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
			);
		});

		it("should use npmCommand argv for npm update checks", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["mise", "exec", "node@20", "--", "npm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const runCommandCaptureSpy = vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue('"1.2.3"');

			const latest = await getLatestNpmVersion(pmState(), "@scope/pkg");
			expect(latest).toBe("1.2.3");
			expect(runCommandCaptureSpy).toHaveBeenCalledWith(
				"mise",
				["exec", "node@20", "--", "npm", "view", "@scope/pkg", "version", "--json"],
				expect.objectContaining({ cwd: tempDir }),
			);
		});

		it("should wait for close before resolving captured stdout", async () => {
			const child = new MockSpawnedProcess();
			vi.spyOn(commandOps, "spawnCaptureCommand").mockReturnValue(child);

			let settled = false;
			const capturePromise = runCommandCapture("git", ["rev-parse", "HEAD"]).then((value) => {
				settled = true;
				return value;
			});

			child.emit("exit", 0, null);
			await Promise.resolve();
			expect(settled).toBe(false);

			child.stdout.write("abc123\n");
			child.stdout.end();
			child.emit("close", 0, null);

			await expect(capturePromise).resolves.toBe("abc123");
		});

		it("should omit --ignore-scripts only when allowScripts is true and NYCODE_DENY_NPM_SCRIPTS is not 1", async () => {
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(fakeNpmInstall());
			const origDeny = process.env.NYCODE_DENY_NPM_SCRIPTS;
			try {
				delete process.env.NYCODE_DENY_NPM_SCRIPTS;
				await packageManager.install("npm:@scope/pkg", { allowScripts: true });
				expect(runCommandSpy).toHaveBeenLastCalledWith(
					"npm",
					[
						"install",
						"@scope/pkg",
						"--prefix",
						realpathSync(join(agentDir, "npm")),
						"--legacy-peer-deps",
						"--no-audit",
						"--no-fund",
					],
					undefined,
				);

				process.env.NYCODE_DENY_NPM_SCRIPTS = "1";
				await packageManager.install("npm:@scope/pkg", { allowScripts: true });
				expect(runCommandSpy).toHaveBeenLastCalledWith(
					"npm",
					[
						"install",
						"@scope/pkg",
						"--prefix",
						realpathSync(join(agentDir, "npm")),
						"--legacy-peer-deps",
						"--no-audit",
						"--no-fund",
						"--ignore-scripts",
					],
					undefined,
				);
			} finally {
				if (origDeny === undefined) delete process.env.NYCODE_DENY_NPM_SCRIPTS;
				else process.env.NYCODE_DENY_NPM_SCRIPTS = origDeny;
			}
		});
	});
});
