import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandOps } from "../../../../src/core/resources/package-manager/command-runner.ts";
import { parseSource } from "../../../../src/core/resources/package-manager/source-parsing.ts";
import {
	createPackageManagerState,
	getManagedNpmInstallPath,
} from "../../../../src/core/resources/package-manager/types.ts";
import { DefaultPackageManager } from "../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

describe("DefaultPackageManager security containment and offline guarantees", () => {
	let tempDir: string;
	let agentDir: string;
	let settingsManager: SettingsManager;
	let packageManager: DefaultPackageManager;
	let previousOfflineEnv: string | undefined;

	beforeEach(() => {
		previousOfflineEnv = process.env.NYCODE_OFFLINE;
		delete process.env.NYCODE_OFFLINE;
		tempDir = join(tmpdir(), `nycode-pm-sec-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
		settingsManager = SettingsManager.inMemory();
		packageManager = new DefaultPackageManager({
			cwd: tempDir,
			agentDir,
			settingsManager,
		});
	});

	afterEach(() => {
		if (previousOfflineEnv === undefined) {
			delete process.env.NYCODE_OFFLINE;
		} else {
			process.env.NYCODE_OFFLINE = previousOfflineEnv;
		}
		vi.restoreAllMocks();
		rmSync(tempDir, { recursive: true, force: true });
	});

	describe("manifest path containment (U01-RES-001)", () => {
		it("rejects relative parent escapes, absolute paths, escaping globs, and escaping symlinks in nycode manifest", async () => {
			const outsideDir = join(tempDir, "outside");
			mkdirSync(join(outsideDir, "skills", "stolen"), { recursive: true });
			const outsideExt = join(outsideDir, "evil.ts");
			const outsidePrompt = join(outsideDir, "stolen.md");
			const outsideTheme = join(outsideDir, "stolen.json");
			const outsideSkill = join(outsideDir, "skills", "stolen", "SKILL.md");
			writeFileSync(outsideExt, "export default function() {}");
			writeFileSync(outsidePrompt, "# Outside prompt");
			writeFileSync(outsideTheme, "{}");
			writeFileSync(outsideSkill, "---\nname: stolen\ndescription: outside\n---\n");

			const pkgDir = join(tempDir, "pkg");
			mkdirSync(join(pkgDir, "src"), { recursive: true });
			mkdirSync(join(pkgDir, "internal-link-target"), { recursive: true });
			const safeExt = join(pkgDir, "src", "safe.ts");
			const safeInternalLinkExt = join(pkgDir, "internal-link-target", "linked-safe.ts");
			writeFileSync(safeExt, "export default function() {}");
			writeFileSync(safeInternalLinkExt, "export default function() {}");

			const dirLinkType = process.platform === "win32" ? "junction" : "dir";
			symlinkSync(outsideDir, join(pkgDir, "escape-link"), dirLinkType);
			symlinkSync(join(pkgDir, "internal-link-target"), join(pkgDir, "safe-link"), dirLinkType);

			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "escape-pkg",
					nycode: {
						extensions: [
							"../outside/evil.ts",
							outsideExt,
							"../outside/*.ts",
							"./escape-link/evil.ts",
							"./escape-link/*.ts",
							"./src/../src/safe.ts",
							"./safe-link/linked-safe.ts",
						],
						skills: ["../outside/skills", outsideDir, "./escape-link/skills"],
						prompts: ["../outside/stolen.md", outsidePrompt, "./escape-link/stolen.md"],
						themes: ["../outside/stolen.json", outsideTheme, "./escape-link/stolen.json"],
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			expect(result.extensions.map((r) => r.path)).toEqual([safeExt, join(pkgDir, "safe-link", "linked-safe.ts")]);
			expect(result.skills).toEqual([]);
			expect(result.prompts).toEqual([]);
			expect(result.themes).toEqual([]);
		});

		it("rejects escaping paths in subdirectory package.json nycode.extensions", async () => {
			const outsideExt = join(tempDir, "outside-subdir-ext.ts");
			writeFileSync(outsideExt, "export default function() {}");

			const pkgDir = join(tempDir, "subdir-escape-pkg");
			const extSubDir = join(pkgDir, "extensions", "nested");
			mkdirSync(extSubDir, { recursive: true });
			const insideExt = join(extSubDir, "inside.ts");
			writeFileSync(insideExt, "export default function() {}");
			symlinkSync(outsideExt, join(extSubDir, "symlink-escape.ts"));

			writeFileSync(
				join(extSubDir, "package.json"),
				JSON.stringify({
					nycode: {
						extensions: ["../../../outside-subdir-ext.ts", outsideExt, "./symlink-escape.ts", "./inside.ts"],
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			expect(result.extensions.map((r) => r.path)).toEqual([insideExt]);
		});
	});

	describe("npm install path containment (U01-RES-002)", () => {
		it.each([
			"npm:../../victim",
			"npm:@scope/../../victim",
			"npm:/etc/passwd",
			"npm:.",
		])("rejects %s outside the managed node_modules root", (maliciousSource) => {
			const parsed = parseSource(maliciousSource);
			if (parsed.type !== "npm") {
				throw new Error(`Expected npm source for ${maliciousSource}`);
			}
			const state = createPackageManagerState({
				cwd: tempDir,
				agentDir,
				settingsManager,
			});
			for (const scope of ["user", "project", "temporary"] as const) {
				expect(() => getManagedNpmInstallPath(state, parsed, scope)).toThrow("outside package install root");
			}
		});
	});

	describe("npm uninstall disables lifecycle scripts (U01-RES-003)", () => {
		it.each([
			{
				label: "npm",
				npmCommand: ["npm"],
				expectedCommand: "npm",
				expectedArgs: (root: string) => [
					"uninstall",
					"@scope/pkg",
					"--prefix",
					root,
					"--legacy-peer-deps",
					"--no-audit",
					"--no-fund",
					"--ignore-scripts",
				],
			},
			{
				label: "pnpm",
				npmCommand: ["pnpm"],
				expectedCommand: "pnpm",
				expectedArgs: (root: string) => ["uninstall", "@scope/pkg", "--prefix", root, "--ignore-scripts"],
			},
			{
				label: "bun",
				npmCommand: ["bun"],
				expectedCommand: "bun",
				expectedArgs: (root: string) => ["uninstall", "@scope/pkg", "--cwd", root, "--ignore-scripts"],
			},
		])("passes --ignore-scripts when uninstalling with $label", async ({
			npmCommand,
			expectedCommand,
			expectedArgs,
		}) => {
			mkdirSync(join(agentDir, "npm"), { recursive: true });
			const pm = new DefaultPackageManager({
				cwd: tempDir,
				agentDir,
				settingsManager: SettingsManager.inMemory({ npmCommand }),
			});
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await pm.remove("npm:@scope/pkg");

			expect(runCommandSpy).toHaveBeenCalledWith(
				expectedCommand,
				expectedArgs(realpathSync(join(agentDir, "npm"))),
				undefined,
			);
		});
	});

	describe("offline mode on install (U01-RES-004)", () => {
		it("blocks remote npm and git installs when NYCODE_OFFLINE=1 without invoking commands or persisting", async () => {
			process.env.NYCODE_OFFLINE = "1";
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await expect(packageManager.installAndPersist("npm:@scope/pkg")).rejects.toThrow(/offline/i);
			await expect(packageManager.installAndPersist("git:github.com/example/repo")).rejects.toThrow(/offline/i);

			expect(runCommandSpy).not.toHaveBeenCalled();
			expect(settingsManager.getGlobalSettings().packages ?? []).toEqual([]);
		});

		it("still allows installing local packages when NYCODE_OFFLINE=1", async () => {
			process.env.NYCODE_OFFLINE = "1";
			const localPkgDir = join(tempDir, "offline-local-pkg");
			mkdirSync(localPkgDir, { recursive: true });

			await expect(packageManager.install(localPkgDir)).resolves.toBeUndefined();
		});
	});

	describe("npm option operand guard (U01-RES-005)", () => {
		it("rejects npm specs starting with '-' before invoking npm", async () => {
			mkdirSync(join(agentDir, "npm"), { recursive: true });
			const runCommandSpy = vi.spyOn(commandOps, "runCommand").mockResolvedValue(undefined);

			await expect(packageManager.install("npm:--registry=https://evil.example")).rejects.toThrow(/option/i);
			await expect(packageManager.remove("npm:--prefix=/tmp")).rejects.toThrow(/option/i);

			expect(runCommandSpy).not.toHaveBeenCalled();
		});
	});
});
