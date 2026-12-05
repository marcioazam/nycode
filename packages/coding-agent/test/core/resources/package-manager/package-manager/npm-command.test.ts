// DefaultPackageManager: npmCommand.

import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commandOps } from "../../../../../src/core/resources/package-manager/command-runner.ts";
import { gitOps } from "../../../../../src/core/resources/package-manager/git-operations.ts";
import {
	getGitDependencyInstallArgs,
	getPackageManagerName,
} from "../../../../../src/core/resources/package-manager/npm-operations.ts";
import { createPackageManagerState } from "../../../../../src/core/resources/package-manager/types.ts";
import { DefaultPackageManager } from "../../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import {
	agentDir,
	fakeNpmInstall,
	packageManager,
	setPackageManager,
	setSettingsManager,
	settingsManager,
	tempDir,
} from "./package-manager-test-support.ts";

describe("DefaultPackageManager", () => {
	describe("npmCommand", () => {
		it("should use npmCommand argv for npm installs", async () => {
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

			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(fakeNpmInstall());

			await packageManager.install("npm:@scope/pkg");

			expect(runCommandSpy).toHaveBeenCalledWith(
				"mise",
				[
					"exec",
					"node@20",
					"--",
					"npm",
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
		});

		it("should pass legacy peer deps when uninstalling npm packages", async () => {
			mkdirSync(join(agentDir, "npm"), { recursive: true });
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.remove("npm:@scope/pkg");

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				[
					"uninstall",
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
		});

		// Regression test for #11358: npm writes nested package-lock.json entries for a symlinked --prefix
		it("should pass the real path as --prefix when the agent dir is a symlink", async () => {
			const realAgentDir = join(tempDir, "dotfiles", "agent");
			mkdirSync(realAgentDir, { recursive: true });
			const linkedAgentDir = join(tempDir, "linked-agent");
			symlinkSync(realAgentDir, linkedAgentDir, "dir");
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir: linkedAgentDir,
					settingsManager,
				}),
			);
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(fakeNpmInstall());
			const realNpmRoot = join(realpathSync(realAgentDir), "npm");

			await packageManager.install("npm:@scope/pkg");
			await packageManager.remove("npm:@scope/pkg");

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				[
					"install",
					"@scope/pkg",
					"--prefix",
					realNpmRoot,
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
				undefined,
			);
			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				[
					"uninstall",
					"@scope/pkg",
					"--prefix",
					realNpmRoot,
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
				undefined,
			);
		});

		it("should use bun --cwd for npm package installs", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["mise", "exec", "bun@1", "--", "bun"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(fakeNpmInstall());

			await packageManager.install("npm:@scope/pkg");

			expect(runCommandSpy).toHaveBeenCalledWith(
				"mise",
				[
					"exec",
					"bun@1",
					"--",
					"bun",
					"install",
					"@scope/pkg",
					"--cwd",
					realpathSync(join(agentDir, "npm")),
					"--omit=peer",
					"--ignore-scripts",
				],
				undefined,
			);
		});

		it("should install git package dependencies without auto-installing peers", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command === "git" && args.includes("clone")) {
					mkdirSync(targetDir, { recursive: true });
					writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
				}
			});

			await packageManager.install(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
		});

		it("should remove a newly created checkout when git clone fails", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command === "git" && args.includes("clone")) {
					mkdirSync(targetDir, { recursive: true });
					throw new Error("simulated git clone failure");
				}
			});

			await expect(packageManager.install(source)).rejects.toThrow("simulated git clone failure");

			expect(existsSync(targetDir)).toBe(false);
		});

		it("should remove a newly cloned checkout when dependency installation fails", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command === "git" && args.includes("clone")) {
					mkdirSync(targetDir, { recursive: true });
					writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
					return;
				}
				if (command === "npm") {
					throw new Error("simulated dependency install failure");
				}
			});

			await expect(packageManager.install(source)).rejects.toThrow("simulated dependency install failure");

			expect(existsSync(targetDir)).toBe(false);
		});

		it("should reconcile an existing git checkout to a pinned ref during install", async () => {
			const source = "git:github.com/user/repo@v2";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			mkdirSync(targetDir, { recursive: true });
			writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));

			vi.spyOn(commandOps, "runCommandCapture").mockImplementation(async (_command, args) => {
				if (args[0] === "rev-parse" && args[1] === "HEAD") {
					return "old-head";
				}
				if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD^{commit}") {
					return "new-head";
				}
				throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.install(source);

			expect(runCommandSpy).toHaveBeenCalledWith("git", ["fetch", "--", "origin", "v2"], { cwd: targetDir });
			expect(runCommandSpy).toHaveBeenCalledWith("git", ["reset", "--hard", "FETCH_HEAD^{commit}"], {
				cwd: targetDir,
			});
			expect(runCommandSpy).toHaveBeenCalledWith("git", ["clean", "-fdx"], { cwd: targetDir });
			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
		});

		it("should refuse a pinned ref that selects a git option before fetching an existing checkout", async () => {
			const source = "git:github.com/user/option-repo@--upload-pack=evil";
			const targetDir = join(agentDir, "git", "github.com", "user", "option-repo");
			mkdirSync(targetDir, { recursive: true });
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await expect(packageManager.install(source)).rejects.toThrow(
				"Refusing a git operand that selects an option or the ext:: transport",
			);
			expect(runCommandSpy).not.toHaveBeenCalled();
		});

		it("should reconcile an existing git checkout to its update target when installing without a ref", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const fetchArgs = ["fetch", "--prune", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"];
			mkdirSync(targetDir, { recursive: true });

			vi.spyOn(gitOps, "getLocalGitUpdateTarget").mockResolvedValue({
				ref: "origin/HEAD",
				head: "new-head",
				fetchArgs,
			});
			vi.spyOn(commandOps, "runCommandCapture").mockImplementation(async (_command, args) => {
				if (args[0] === "rev-parse" && args[1] === "HEAD") {
					return "old-head";
				}
				if (args[0] === "rev-parse" && args[1] === "origin/HEAD^{commit}") {
					return "new-head";
				}
				throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.install(source);

			expect(runCommandSpy).toHaveBeenCalledWith("git", fetchArgs, { cwd: targetDir });
			expect(runCommandSpy).toHaveBeenCalledWith("git", ["reset", "--hard", "origin/HEAD^{commit}"], {
				cwd: targetDir,
			});
			expect(runCommandSpy).toHaveBeenCalledWith("git", ["clean", "-fdx"], { cwd: targetDir });
		});

		it("should prefer the package manager after a separator over the outer executable", () => {
			// Regression for #9863.
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["npm", "exec", "--", "pnpm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const state = createPackageManagerState({ cwd: tempDir, agentDir, settingsManager });
			expect(getPackageManagerName(state)).toBe("pnpm");
			expect(getGitDependencyInstallArgs(state)).toEqual([
				"install",
				"--prod",
				"--config.auto-install-peers=false",
				"--config.strict-peer-dependencies=false",
				"--config.strict-dep-builds=false",
				"--ignore-scripts",
			]);
		});

		it("should detect pnpm through a corepack wrapper without a separator", async () => {
			// Regression for #9863.
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["corepack", "pnpm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command === "git" && args.includes("clone")) {
					mkdirSync(targetDir, { recursive: true });
					writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
				}
			});

			await packageManager.install(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"corepack",
				[
					"pnpm",
					"install",
					"--prod",
					"--config.auto-install-peers=false",
					"--config.strict-peer-dependencies=false",
					"--config.strict-dep-builds=false",
					"--ignore-scripts",
				],
				{ cwd: targetDir },
			);
		});

		it("should disable peer installation for git package dependencies with bun", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["bun"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				if (command === "git" && args.includes("clone")) {
					mkdirSync(targetDir, { recursive: true });
					writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
				}
			});

			await packageManager.install(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"bun",
				["install", "--omit=dev", "--omit=peer", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
		});

		it("should update git package dependencies without auto-installing peers", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(tempDir, ".nycode", "git", "github.com", "user", "repo");
			mkdirSync(targetDir, { recursive: true });
			writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
			settingsManager.setProjectPackages([source]);

			vi.spyOn(commandOps, "runCommandCapture").mockImplementation(async (_command, args) => {
				if (args[0] === "rev-parse" && args[1] === "--abbrev-ref" && args[2] === "@{upstream}") {
					return "origin/main";
				}
				if (args[0] === "rev-parse" && (args[1] === "@{upstream}" || args[1] === "@{upstream}^{commit}")) {
					return "remote-head";
				}
				if (args[0] === "rev-parse" && args[1] === "HEAD") {
					return "local-head";
				}
				throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.update(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
		});

		it("should repair missing git package dependencies when the checkout is already current", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const fetchArgs = ["fetch", "--prune", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"];
			mkdirSync(targetDir, { recursive: true });
			writeFileSync(
				join(targetDir, "package.json"),
				JSON.stringify({ name: "repo", version: "1.0.0", dependencies: { dependency: "1.0.0" } }),
			);
			settingsManager.setPackages([source]);

			vi.spyOn(gitOps, "getLocalGitUpdateTarget").mockResolvedValue({
				ref: "@{upstream}",
				head: "current-head",
				fetchArgs,
			});
			vi.spyOn(commandOps, "runCommandCapture").mockResolvedValue("current-head");
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.update(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
			expect(runCommandSpy).not.toHaveBeenCalledWith("git", ["clean", "-fdx"], { cwd: targetDir });
		});

		// https://github.com/earendil-works/pi/issues/11597
		it("should install git package dependencies when cleaning fails", async () => {
			const source = "git:github.com/user/repo";
			const targetDir = join(agentDir, "git", "github.com", "user", "repo");
			const fetchArgs = ["fetch", "--prune", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"];
			mkdirSync(targetDir, { recursive: true });
			writeFileSync(
				join(targetDir, "package.json"),
				JSON.stringify({ name: "repo", version: "1.0.0", dependencies: { dependency: "1.0.0" } }),
			);
			settingsManager.setPackages([source]);

			vi.spyOn(gitOps, "getLocalGitUpdateTarget").mockResolvedValue({
				ref: "@{upstream}",
				head: "new-head",
				fetchArgs,
			});
			vi.spyOn(commandOps, "runCommandCapture").mockImplementation(async (_command, args) =>
				args[1] === "HEAD" ? "old-head" : "new-head",
			);
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (_command, args) => {
				if (args[0] === "clean") throw new Error("simulated clean failure");
			});

			await packageManager.update(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"npm",
				["install", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", "--ignore-scripts"],
				{
					cwd: targetDir,
				},
			);
		});

		it("should disable peer installation through wrapped pnpm when updating git dependencies", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["mise", "exec", "node@20", "--", "pnpm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const source = "git:github.com/user/repo";
			const targetDir = join(tempDir, ".nycode", "git", "github.com", "user", "repo");
			mkdirSync(targetDir, { recursive: true });
			writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0" }));
			settingsManager.setProjectPackages([source]);

			vi.spyOn(commandOps, "runCommandCapture").mockImplementation(async (_command, args) => {
				if (args[0] === "rev-parse" && args[1] === "--abbrev-ref" && args[2] === "@{upstream}") {
					return "origin/main";
				}
				if (args[0] === "rev-parse" && (args[1] === "@{upstream}" || args[1] === "@{upstream}^{commit}")) {
					return "remote-head";
				}
				if (args[0] === "rev-parse" && args[1] === "HEAD") {
					return "local-head";
				}
				throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await packageManager.update(source);

			expect(runCommandSpy).toHaveBeenCalledWith(
				"mise",
				[
					"exec",
					"node@20",
					"--",
					"pnpm",
					"install",
					"--prod",
					"--config.auto-install-peers=false",
					"--config.strict-peer-dependencies=false",
					"--config.strict-dep-builds=false",
					"--ignore-scripts",
				],
				{ cwd: targetDir },
			);
		});

		it("should use npmCommand argv for npm root lookup and invalidate cached root when npmCommand changes", () => {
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

			const root20 = join(tempDir, "node20", "lib", "node_modules");
			const root22 = join(tempDir, "node22", "lib", "node_modules");
			mkdirSync(join(root20, "@scope", "pkg"), { recursive: true });

			const runCommandSyncSpy = vi.spyOn(commandOps, "runCommandSync").mockImplementation((command, args) => {
				if (command !== "mise") {
					throw new Error(`unexpected command ${command}`);
				}
				if (args[1] === "node@20") {
					return root20;
				}
				if (args[1] === "node@22") {
					return root22;
				}
				throw new Error(`unexpected args ${args.join(" ")}`);
			});

			expect(packageManager.getInstalledPath("npm:@scope/pkg", "user")).toBe(join(root20, "@scope", "pkg"));
			expect(runCommandSyncSpy).toHaveBeenNthCalledWith(1, "mise", ["exec", "node@20", "--", "npm", "root", "-g"]);

			settingsManager.setNpmCommand(["mise", "exec", "node@22", "--", "npm"]);

			expect(packageManager.getInstalledPath("npm:@scope/pkg", "user")).toBeUndefined();
			expect(runCommandSyncSpy).toHaveBeenNthCalledWith(2, "mise", ["exec", "node@22", "--", "npm", "root", "-g"]);
		});

		it("should install user npm packages into the nycode-managed npm root", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["pnpm"],
					packages: ["npm:pnpm-pkg"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const packagePath = join(agentDir, "npm", "node_modules", "pnpm-pkg");
			vi.spyOn(commandOps, "runCommandSync").mockImplementation(() => {
				throw new Error("legacy lookup unavailable");
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockImplementation(async (command, args) => {
				expect(command).toBe("pnpm");
				expect(args).toEqual([
					"install",
					"pnpm-pkg",
					"--prefix",
					realpathSync(join(agentDir, "npm")),
					"--config.auto-install-peers=false",
					"--config.strict-peer-dependencies=false",
					"--config.strict-dep-builds=false",
					"--ignore-scripts",
				]);
				mkdirSync(join(packagePath, "extensions"), { recursive: true });
				writeFileSync(join(packagePath, "package.json"), JSON.stringify({ name: "pnpm-pkg", version: "1.0.0" }));
				writeFileSync(join(packagePath, "extensions", "index.ts"), "export default function() {};");
			});

			const first = await packageManager.resolve();
			const second = await packageManager.resolve();

			expect(first.extensions.some((r) => r.path === join(packagePath, "extensions", "index.ts") && r.enabled)).toBe(
				true,
			);
			expect(
				second.extensions.some((r) => r.path === join(packagePath, "extensions", "index.ts") && r.enabled),
			).toBe(true);
			expect(runCommandSpy).toHaveBeenCalledTimes(1);
			expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBe(packagePath);
		});

		it("should load legacy pnpm global package paths from pnpm list output", async () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["pnpm"],
					packages: ["npm:pnpm-pkg"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const pnpmRoot = join(tempDir, "pnpm", "global", "v11");
			const packagePath = join(pnpmRoot, "20-hash", "node_modules", "pnpm-pkg");
			mkdirSync(join(packagePath, "extensions"), { recursive: true });
			writeFileSync(join(packagePath, "package.json"), JSON.stringify({ name: "pnpm-pkg", version: "1.0.0" }));
			writeFileSync(join(packagePath, "extensions", "index.ts"), "export default function() {};");

			vi.spyOn(commandOps, "runCommandSync").mockImplementation((command, args) => {
				if (command !== "pnpm") {
					throw new Error(`unexpected command ${command}`);
				}
				if (args.join(" ") === "list -g --depth 0 --json") {
					return JSON.stringify([
						{
							path: pnpmRoot,
							dependencies: { "pnpm-pkg": { version: "1.0.0", path: packagePath } },
						},
					]);
				}
				throw new Error(`unexpected args ${args.join(" ")}`);
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			const result = await packageManager.resolve();

			expect(
				result.extensions.some((r) => r.path === join(packagePath, "extensions", "index.ts") && r.enabled),
			).toBe(true);
			expect(runCommandSpy).not.toHaveBeenCalled();
			expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBe(packagePath);
		});

		it("should resolve wrapped pnpm global package paths from pnpm list output", () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["mise", "exec", "node@20", "--", "pnpm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			const pnpmRoot = join(tempDir, "pnpm", "global", "v11");
			const packagePath = join(pnpmRoot, "20-hash", "node_modules", "pnpm-pkg");
			mkdirSync(packagePath, { recursive: true });

			vi.spyOn(commandOps, "runCommandSync").mockImplementation((command, args) => {
				expect(command).toBe("mise");
				if (args.join(" ") === "exec node@20 -- pnpm list -g --depth 0 --json") {
					return JSON.stringify([{ path: pnpmRoot, dependencies: { "pnpm-pkg": { path: packagePath } } }]);
				}
				throw new Error(`unexpected args ${args.join(" ")}`);
			});

			expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBe(packagePath);
		});

		it("should ignore malformed legacy pnpm global package lists", () => {
			setSettingsManager(
				SettingsManager.inMemory({
					npmCommand: ["pnpm"],
				}),
			);
			setPackageManager(
				new DefaultPackageManager({
					cwd: tempDir,
					agentDir,
					settingsManager,
				}),
			);

			vi.spyOn(commandOps, "runCommandSync").mockReturnValue("not json");

			expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBeUndefined();
		});
	});
});
