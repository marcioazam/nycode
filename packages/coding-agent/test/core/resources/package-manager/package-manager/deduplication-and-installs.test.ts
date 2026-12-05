// DefaultPackageManager: package deduplication, multi-file extension discovery, installs under the TUI, install failures.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commandOps } from "../../../../../src/core/resources/package-manager/command-runner.ts";
import { resolutionOps } from "../../../../../src/core/resources/package-manager/resource-resolution.ts";
import { getPackageIdentity } from "../../../../../src/core/resources/package-manager/source-parsing.ts";
import {
	createPackageManagerState,
	type ProgressEvent,
} from "../../../../../src/core/resources/package-manager/types.ts";
import { agentDir, packageManager, pathEndsWith, settingsManager, tempDir } from "./package-manager-test-support.ts";

describe("DefaultPackageManager", () => {
	describe("package deduplication", () => {
		const createState = () => createPackageManagerState({ cwd: tempDir, agentDir, settingsManager });

		it("should dedupe same local package in global and project (project wins)", async () => {
			const pkgDir = join(tempDir, "shared-pkg");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(join(pkgDir, "extensions", "shared.ts"), "export default function() {}");

			// Same package in both global and project
			settingsManager.setPackages([pkgDir]); // global
			settingsManager.setProjectPackages([pkgDir]); // project

			// Debug: verify settings are stored correctly
			const globalSettings = settingsManager.getGlobalSettings();
			const projectSettings = settingsManager.getProjectSettings();
			expect(globalSettings.packages).toEqual([pkgDir]);
			expect(projectSettings.packages).toEqual([pkgDir]);

			const result = await packageManager.resolve();
			// Should only appear once (deduped), with project scope
			const sharedPaths = result.extensions.filter((r) => r.path.includes("shared-pkg"));
			expect(sharedPaths.length).toBe(1);
			expect(sharedPaths[0]?.metadata.scope).toBe("project");
		});

		it("should keep both if different packages", async () => {
			const pkg1Dir = join(tempDir, "pkg1");
			const pkg2Dir = join(tempDir, "pkg2");
			mkdirSync(join(pkg1Dir, "extensions"), { recursive: true });
			mkdirSync(join(pkg2Dir, "extensions"), { recursive: true });
			writeFileSync(join(pkg1Dir, "extensions", "from-pkg1.ts"), "export default function() {}");
			writeFileSync(join(pkg2Dir, "extensions", "from-pkg2.ts"), "export default function() {}");

			settingsManager.setPackages([pkg1Dir]); // global
			settingsManager.setProjectPackages([pkg2Dir]); // project

			const result = await packageManager.resolve();
			expect(result.extensions.some((r) => r.path.includes("pkg1"))).toBe(true);
			expect(result.extensions.some((r) => r.path.includes("pkg2"))).toBe(true);
		});

		it("should dedupe SSH and HTTPS URLs for same repo", async () => {
			// Same repository, different URL formats
			const state = createState();
			const httpsUrl = "https://github.com/user/repo";
			const sshUrl = "git:git@github.com:user/repo";

			const httpsIdentity = getPackageIdentity(state, httpsUrl);
			const sshIdentity = getPackageIdentity(state, sshUrl);

			// Both should resolve to the same identity
			expect(httpsIdentity).toBe("git:github.com/user/repo");
			expect(sshIdentity).toBe("git:github.com/user/repo");
			expect(httpsIdentity).toBe(sshIdentity);
		});

		it("should dedupe SSH and HTTPS with refs", async () => {
			const state = createState();
			const httpsUrl = "https://github.com/user/repo@v1.0.0";
			const sshUrl = "git:git@github.com:user/repo@v1.0.0";

			const httpsIdentity = getPackageIdentity(state, httpsUrl);
			const sshIdentity = getPackageIdentity(state, sshUrl);

			// Identity should ignore ref (version)
			expect(httpsIdentity).toBe("git:github.com/user/repo");
			expect(sshIdentity).toBe("git:github.com/user/repo");
			expect(httpsIdentity).toBe(sshIdentity);
		});

		it("should dedupe SSH URL with ssh:// protocol and git@ format", async () => {
			const state = createState();
			const sshProtocol = "ssh://git@github.com/user/repo";
			const gitAt = "git:git@github.com:user/repo";

			const sshProtocolIdentity = getPackageIdentity(state, sshProtocol);
			const gitAtIdentity = getPackageIdentity(state, gitAt);

			// Both SSH formats should resolve to same identity
			expect(sshProtocolIdentity).toBe("git:github.com/user/repo");
			expect(gitAtIdentity).toBe("git:github.com/user/repo");
			expect(sshProtocolIdentity).toBe(gitAtIdentity);
		});

		it("should dedupe all supported URL formats for same repo", async () => {
			const state = createState();
			const urls = [
				"https://github.com/user/repo",
				"https://github.com/user/repo.git",
				"ssh://git@github.com/user/repo",
				"git:https://github.com/user/repo",
				"git:github.com/user/repo",
				"git:git@github.com:user/repo",
				"git:git@github.com:user/repo.git",
			];

			const identities = urls.map((url) => getPackageIdentity(state, url));

			// All should produce the same identity
			const uniqueIdentities = [...new Set(identities)];
			expect(uniqueIdentities.length).toBe(1);
			expect(uniqueIdentities[0]).toBe("git:github.com/user/repo");
		});

		it("should keep different repos separate (HTTPS vs SSH)", async () => {
			const state = createState();
			const repo1Https = "https://github.com/user/repo1";
			const repo2Ssh = "git:git@github.com:user/repo2";

			const id1 = getPackageIdentity(state, repo1Https);
			const id2 = getPackageIdentity(state, repo2Ssh);

			// Different repos should have different identities
			expect(id1).toBe("git:github.com/user/repo1");
			expect(id2).toBe("git:github.com/user/repo2");
			expect(id1).not.toBe(id2);
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("multi-file extension discovery (issue #1102)", () => {
		it("should only load index.ts from subdirectories, not helper modules", async () => {
			// Regression test: packages with multi-file extensions in subdirectories
			// should only load the index.ts entry point, not helper modules like agents.ts
			const pkgDir = join(tempDir, "multifile-pkg");
			mkdirSync(join(pkgDir, "extensions", "subagent"), { recursive: true });

			// Main entry point
			writeFileSync(
				join(pkgDir, "extensions", "subagent", "index.ts"),
				`import { helper } from "./agents.ts";
export default function(api) { api.registerTool({ name: "test", description: "test", execute: async () => helper() }); }`,
			);
			// Helper module (should NOT be loaded as standalone extension)
			writeFileSync(
				join(pkgDir, "extensions", "subagent", "agents.ts"),
				`export function helper() { return "helper"; }`,
			);
			// Top-level extension file (should be loaded)
			writeFileSync(join(pkgDir, "extensions", "standalone.ts"), "export default function(api) {}");

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			// Should find the index.ts and standalone.ts
			expect(result.extensions.some((r) => pathEndsWith(r.path, "subagent/index.ts") && r.enabled)).toBe(true);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "standalone.ts") && r.enabled)).toBe(true);

			// Should NOT find agents.ts as a standalone extension
			expect(result.extensions.some((r) => pathEndsWith(r.path, "agents.ts"))).toBe(false);
		});

		it("should respect package.json nycode.extensions manifest in subdirectories", async () => {
			const pkgDir = join(tempDir, "manifest-subdir-pkg");
			mkdirSync(join(pkgDir, "extensions", "custom"), { recursive: true });

			// Subdirectory with its own manifest
			writeFileSync(
				join(pkgDir, "extensions", "custom", "package.json"),
				JSON.stringify({
					nycode: {
						extensions: ["./main.ts"],
					},
				}),
			);
			writeFileSync(join(pkgDir, "extensions", "custom", "main.ts"), "export default function(api) {}");
			writeFileSync(join(pkgDir, "extensions", "custom", "utils.ts"), "export const util = 1;");

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			// Should find main.ts declared in manifest
			expect(result.extensions.some((r) => pathEndsWith(r.path, "custom/main.ts") && r.enabled)).toBe(true);

			// Should NOT find utils.ts (not declared in manifest)
			expect(result.extensions.some((r) => pathEndsWith(r.path, "utils.ts"))).toBe(false);
		});

		it("should handle mixed top-level files and subdirectories", async () => {
			const pkgDir = join(tempDir, "mixed-pkg");
			mkdirSync(join(pkgDir, "extensions", "complex"), { recursive: true });

			// Top-level extension
			writeFileSync(join(pkgDir, "extensions", "simple.ts"), "export default function(api) {}");

			// Subdirectory with index.ts + helpers
			writeFileSync(
				join(pkgDir, "extensions", "complex", "index.ts"),
				"import { a } from './a.ts'; export default function(api) {}",
			);
			writeFileSync(join(pkgDir, "extensions", "complex", "a.ts"), "export const a = 1;");
			writeFileSync(join(pkgDir, "extensions", "complex", "b.ts"), "export const b = 2;");

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			// Should find simple.ts and complex/index.ts
			expect(result.extensions.some((r) => pathEndsWith(r.path, "simple.ts") && r.enabled)).toBe(true);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "complex/index.ts") && r.enabled)).toBe(true);

			// Should NOT find helper modules
			expect(result.extensions.some((r) => pathEndsWith(r.path, "complex/a.ts"))).toBe(false);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "complex/b.ts"))).toBe(false);

			// Total should be exactly 2
			expect(result.extensions.filter((r) => r.enabled).length).toBe(2);
		});

		it("should skip subdirectories without index.ts or manifest", async () => {
			const pkgDir = join(tempDir, "no-entry-pkg");
			mkdirSync(join(pkgDir, "extensions", "broken"), { recursive: true });

			// Subdirectory with no index.ts and no manifest
			writeFileSync(join(pkgDir, "extensions", "broken", "helper.ts"), "export const x = 1;");
			writeFileSync(join(pkgDir, "extensions", "broken", "another.ts"), "export const y = 2;");

			// Valid top-level extension
			writeFileSync(join(pkgDir, "extensions", "valid.ts"), "export default function(api) {}");

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			// Should only find the valid top-level extension
			expect(result.extensions.some((r) => pathEndsWith(r.path, "valid.ts") && r.enabled)).toBe(true);
			expect(result.extensions.filter((r) => r.enabled).length).toBe(1);
		});
	});
});

describe("DefaultPackageManager", () => {
	// #11264: interactive mode runs installs while the TUI draws on the terminal, so their output is captured.
	describe("captured command output", () => {
		const runCapturing = (command: string, args: string[]) =>
			commandOps.runCommand(command, args, { commandOutput: "capture" });

		it("reports the end of a failing command's output in the error", async () => {
			const script =
				"process.stdout.write('npm out\\n'); process.stderr.write('npm ERR! broken\\n'); process.exit(3)";

			await expect(runCapturing(process.execPath, ["-e", script])).rejects.toThrow(
				/failed with code 3:\nnpm out\nnpm ERR! broken/,
			);
		});

		it("returns when the command exits although a background process still holds its output", async () => {
			const script =
				"require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'inherit', detached: true }).unref()";
			const started = Date.now();

			await runCapturing(process.execPath, ["-e", script]);

			expect(Date.now() - started).toBeLessThan(3000);
		});

		it.skipIf(process.platform === "win32")(
			"stops git and ssh from prompting and names the fix when git could not ask for credentials",
			async () => {
				const binDir = join(tempDir, "bin");
				mkdirSync(binDir, { recursive: true });
				const fakeGit = join(binDir, "git");
				writeFileSync(
					fakeGit,
					'#!/bin/sh\necho "prompt=$GIT_TERMINAL_PROMPT ssh=$GIT_SSH_COMMAND"\necho "fatal: could not read Username for \'https://example.com\': terminal prompts disabled" >&2\nexit 128\n',
				);
				chmodSync(fakeGit, 0o755);
				vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
				vi.stubEnv("GIT_SSH_COMMAND", undefined);

				const error = await runCapturing("git", ["clone", "https://example.com/private.git"]).catch(
					(caught: unknown) => caught,
				);

				expect(error).toBeInstanceOf(Error);
				if (!(error instanceof Error)) {
					throw new Error("Expected Error");
				}
				expect(error.message).toContain("prompt=0 ssh=ssh -o BatchMode=yes");
				expect(error.message).toContain("Set up a git credential helper or an ssh agent");
			},
		);

		it("announces a package that resolve() installs", async () => {
			settingsManager.setProjectPackages(["npm:new-package"]);
			vi.spyOn(resolutionOps, "installParsedSource").mockResolvedValue(undefined);
			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));

			await packageManager.resolve();

			expect(events).toContainEqual({
				type: "start",
				action: "install",
				source: "npm:new-package",
				message: "Installing npm:new-package...",
			});
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("package install failures", () => {
		// #11088
		it("should skip a package source that fails to install and report it", async () => {
			settingsManager.setProjectPackages(["npm:broken-package"]);
			const installParsedSource = vi
				.spyOn(resolutionOps, "installParsedSource")
				.mockRejectedValue(new Error("npm install broken-package failed with code 1"));

			const result = await packageManager.resolve();

			expect(installParsedSource).toHaveBeenCalledTimes(1);
			expect(result.installFailures).toEqual([
				{
					source: "npm:broken-package",
					scope: "project",
					message: "npm install broken-package failed with code 1",
				},
			]);
			expect(result.extensions).toEqual([]);
		});

		it("should not report install failures for sources that are skipped", async () => {
			settingsManager.setProjectPackages(["npm:missing-package"]);
			const installParsedSource = vi.spyOn(resolutionOps, "installParsedSource");

			const result = await packageManager.resolve(async () => "skip");

			expect(installParsedSource).not.toHaveBeenCalled();
			expect(result.installFailures).toEqual([]);
		});

		it("should keep a missing source an error when the caller asks for one", async () => {
			settingsManager.setProjectPackages(["npm:missing-package"]);

			await expect(packageManager.resolve(async () => "error")).rejects.toThrow(
				"Missing source: npm:missing-package",
			);
		});
	});
});
