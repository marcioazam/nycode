// DefaultPackageManager: extension sources, progress, command spawning, source parsing, install paths, settings normalization, HTTPS git URLs.

import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commandOps, runCommandSync } from "../../../../../src/core/resources/package-manager/command-runner.ts";
import { getNpmInstallPath } from "../../../../../src/core/resources/package-manager/npm-operations.ts";
import { getPackageIdentity, parseSource } from "../../../../../src/core/resources/package-manager/source-parsing.ts";
import type { ProgressEvent } from "../../../../../src/core/resources/package-manager/types.ts";
import {
	createPackageManagerState,
	getGitInstallPath,
} from "../../../../../src/core/resources/package-manager/types.ts";
import { agentDir, packageManager, pathEndsWith, settingsManager, tempDir } from "./package-manager-test-support.ts";

const pmState = () => createPackageManagerState({ cwd: tempDir, agentDir, settingsManager });

describe("DefaultPackageManager", () => {
	describe("resolveExtensionSources", () => {
		it("should resolve local paths", async () => {
			const extPath = join(tempDir, "ext.ts");
			writeFileSync(extPath, "export default function() {}");

			const result = await packageManager.resolveExtensionSources([extPath]);
			expect(result.extensions.some((r) => r.path === extPath && r.enabled)).toBe(true);
		});

		it("should handle directories with Nycode manifest", async () => {
			const pkgDir = join(tempDir, "my-package");
			mkdirSync(pkgDir, { recursive: true });
			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "my-package",
					nycode: {
						extensions: ["./src/index.ts"],
						skills: ["./skills"],
					},
				}),
			);
			mkdirSync(join(pkgDir, "src"), { recursive: true });
			writeFileSync(join(pkgDir, "src", "index.ts"), "export default function() {}");
			mkdirSync(join(pkgDir, "skills", "my-skill"), { recursive: true });
			writeFileSync(
				join(pkgDir, "skills", "my-skill", "SKILL.md"),
				"---\nname: my-skill\ndescription: Test\n---\nContent",
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			expect(result.extensions.some((r) => r.path === join(pkgDir, "src", "index.ts") && r.enabled)).toBe(true);
			// Skills with SKILL.md are returned as file paths
			expect(result.skills.some((r) => r.path === join(pkgDir, "skills", "my-skill", "SKILL.md") && r.enabled)).toBe(
				true,
			);
		});

		it("should keep Nycode manifest entries with leading tilde package-relative", async () => {
			const pkgDir = join(tempDir, "tilde-manifest-package");
			const directExtensionPath = join(pkgDir, "~extensions", "main.ts");
			const slashExtensionPath = join(pkgDir, "~", "extensions", "alt.ts");
			const directSkillPath = join(pkgDir, "~skills", "direct-skill", "SKILL.md");
			const slashSkillPath = join(pkgDir, "~", "skills", "slash-skill", "SKILL.md");

			mkdirSync(join(pkgDir, "~extensions"), { recursive: true });
			mkdirSync(join(pkgDir, "~", "extensions"), { recursive: true });
			mkdirSync(join(pkgDir, "~skills", "direct-skill"), { recursive: true });
			mkdirSync(join(pkgDir, "~", "skills", "slash-skill"), { recursive: true });
			writeFileSync(directExtensionPath, "export default function() {}");
			writeFileSync(slashExtensionPath, "export default function() {}");
			writeFileSync(directSkillPath, "---\nname: direct-skill\ndescription: Direct\n---\nContent");
			writeFileSync(slashSkillPath, "---\nname: slash-skill\ndescription: Slash\n---\nContent");
			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "tilde-manifest-package",
					nycode: {
						extensions: ["~extensions/main.ts", "~/extensions/alt.ts"],
						skills: ["~skills", "~/skills"],
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);

			expect(result.extensions.some((r) => r.path === directExtensionPath && r.enabled)).toBe(true);
			expect(result.extensions.some((r) => r.path === slashExtensionPath && r.enabled)).toBe(true);
			expect(result.skills.some((r) => r.path === directSkillPath && r.enabled)).toBe(true);
			expect(result.skills.some((r) => r.path === slashSkillPath && r.enabled)).toBe(true);
		});

		it("should expose manifest changelogPath on package resources", async () => {
			const pkgDir = join(tempDir, "changelog-manifest-package");
			const extensionPath = join(pkgDir, "src", "index.ts");
			const changelogPath = join(pkgDir, "docs", "CHANGELOG.md");
			mkdirSync(join(pkgDir, "src"), { recursive: true });
			mkdirSync(join(pkgDir, "docs"), { recursive: true });
			writeFileSync(extensionPath, "export default function() {}");
			writeFileSync(changelogPath, "## [1.0.0]\n\n- Initial release");
			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "changelog-manifest-package",
					nycode: {
						extensions: ["src/index.ts"],
						changelogPath: "docs/CHANGELOG.md",
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			const extension = result.extensions.find((r) => r.path === extensionPath);

			expect(extension?.metadata.changelogPath).toBe(changelogPath);
		});

		it("should expose package CHANGELOG.md by convention", async () => {
			const pkgDir = join(tempDir, "changelog-convention-package");
			const extensionPath = join(pkgDir, "extensions", "index.ts");
			const changelogPath = join(pkgDir, "CHANGELOG.md");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(extensionPath, "export default function() {}");
			writeFileSync(changelogPath, "## [1.0.0]\n\n- Initial release");

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			const extension = result.extensions.find((r) => r.path === extensionPath);

			expect(extension?.metadata.changelogPath).toBe(changelogPath);
		});

		it("should still auto-discover resources when Nycode manifest only declares changelogPath", async () => {
			const pkgDir = join(tempDir, "changelog-only-manifest-package");
			const extensionPath = join(pkgDir, "extensions", "index.ts");
			const changelogPath = join(pkgDir, "CHANGELOG.md");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(extensionPath, "export default function() {}");
			writeFileSync(changelogPath, "## [1.0.0]\n\n- Initial release");
			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "changelog-only-manifest-package",
					nycode: {
						changelogPath: "CHANGELOG.md",
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			const extension = result.extensions.find((r) => r.path === extensionPath);

			expect(extension?.metadata.changelogPath).toBe(changelogPath);
		});

		it("should ignore manifest changelogPath outside the package root", async () => {
			const pkgDir = join(tempDir, "unsafe-changelog-package");
			const extensionPath = join(pkgDir, "src", "index.ts");
			mkdirSync(join(pkgDir, "src"), { recursive: true });
			writeFileSync(extensionPath, "export default function() {}");
			writeFileSync(join(tempDir, "CHANGELOG.md"), "## [1.0.0]\n\n- Outside");
			writeFileSync(join(pkgDir, "CHANGELOG.md"), "## [1.0.0]\n\n- Fallback should not be used");
			writeFileSync(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "unsafe-changelog-package",
					nycode: {
						extensions: ["src/index.ts"],
						changelogPath: "../CHANGELOG.md",
					},
				}),
			);

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			const extension = result.extensions.find((r) => r.path === extensionPath);

			expect(extension?.metadata.changelogPath).toBeUndefined();
		});

		it("should handle directories with auto-discovery layout", async () => {
			const pkgDir = join(tempDir, "auto-pkg");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			mkdirSync(join(pkgDir, "themes"), { recursive: true });
			writeFileSync(join(pkgDir, "extensions", "main.ts"), "export default function() {}");
			writeFileSync(join(pkgDir, "themes", "dark.json"), "{}");

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			expect(result.extensions.some((r) => pathEndsWith(r.path, "main.ts") && r.enabled)).toBe(true);
			expect(result.themes.some((r) => pathEndsWith(r.path, "dark.json") && r.enabled)).toBe(true);
		});

		it("should stop recursing when a package skill directory contains SKILL.md", async () => {
			const pkgDir = join(tempDir, "skill-root-pkg");
			mkdirSync(join(pkgDir, "skills", "root-skill", "nested-skill"), { recursive: true });
			const rootSkill = join(pkgDir, "skills", "root-skill", "SKILL.md");
			const nestedSkill = join(pkgDir, "skills", "root-skill", "nested-skill", "SKILL.md");
			writeFileSync(rootSkill, "---\nname: root-skill\ndescription: Root skill\n---\n");
			writeFileSync(nestedSkill, "---\nname: nested-skill\ndescription: Nested skill\n---\n");

			const result = await packageManager.resolveExtensionSources([pkgDir]);
			expect(result.skills.some((r) => r.path === rootSkill && r.enabled)).toBe(true);
			expect(result.skills.some((r) => r.path === nestedSkill)).toBe(false);
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("progress callback", () => {
		it("should emit progress events", async () => {
			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));

			const extPath = join(tempDir, "ext.ts");
			writeFileSync(extPath, "export default function() {}");

			// Local paths don't trigger install progress, but we can verify the callback is set
			await packageManager.resolveExtensionSources([extPath]);

			// For now just verify no errors - npm/git would trigger actual events
			expect(events.length).toBe(0);
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("command spawning", () => {
		it("should preserve argv entries containing spaces", () => {
			const valueWithSpace = "C:\\Users\\A B\\.nycode\\npm";
			const output = runCommandSync(process.execPath, ["-e", "console.log(process.argv[1])", valueWithSpace]);

			expect(output).toBe(valueWithSpace);
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("source parsing", () => {
		it("should emit progress events on install attempt", async () => {
			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));
			vi.spyOn(commandOps, "runCommand").mockRejectedValue(new Error("simulated npm install failure"));

			await expect(packageManager.install("npm:nonexistent-package@1.0.0")).rejects.toThrow(
				"simulated npm install failure",
			);

			expect(events.some((e) => e.type === "start" && e.action === "install")).toBe(true);
			expect(events.some((e) => e.type === "error")).toBe(true);
		});

		it("should recognize github URLs without git: prefix", async () => {
			const events: ProgressEvent[] = [];
			packageManager.setProgressCallback((event) => events.push(event));
			const runCommand = vi
				.spyOn(commandOps, "runCommand")
				.mockRejectedValue(new Error("simulated git clone failure"));
			const source = "https://github.com/nonexistent/repo";

			await expect(packageManager.install(source)).rejects.toThrow("simulated git clone failure");

			expect(runCommand).toHaveBeenCalledWith("git", [
				"-c",
				"protocol.ext.allow=never",
				"clone",
				"--",
				source,
				expect.any(String),
			]);
			expect(events.some((e) => e.type === "start" && e.action === "install")).toBe(true);
		});

		it("should parse package source types from docs examples", () => {
			const parseNpm = (source: string) => {
				const parsed = parseSource(source);
				if (parsed.type !== "npm") {
					throw new Error(`Expected npm source: ${source}`);
				}
				return parsed;
			};

			expect(parseNpm("npm:@scope/pkg@1.2.3").pinned).toBe(true);
			expect(parseNpm("npm:@scope/pkg@^1.2.3").pinned).toBe(false);
			expect(parseNpm("npm:pkg").pinned).toBe(false);

			expect(parseSource("git:github.com/user/repo@v1").type).toBe("git");
			expect(parseSource("https://github.com/user/repo@v1").type).toBe("git");
			expect(parseSource("git:git@github.com:user/repo@v1").type).toBe("git");
			expect(parseSource("ssh://git@github.com/user/repo@v1").type).toBe("git");

			expect(parseSource("/absolute/path/to/package").type).toBe("local");
			expect(parseSource("./relative/path/to/package").type).toBe("local");
			expect(parseSource("../relative/path/to/package").type).toBe("local");
		});

		it("should never parse dot-relative paths as git", () => {
			const dotSlash = parseSource("./packages/agent-timers");
			if (dotSlash.type !== "local") throw new Error("Expected local source");
			expect(dotSlash.path).toBe("./packages/agent-timers");

			const dotDotSlash = parseSource("../packages/agent-timers");
			if (dotDotSlash.type !== "local") throw new Error("Expected local source");
			expect(dotDotSlash.path).toBe("../packages/agent-timers");
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("git install paths", () => {
		it("should reject paths outside git install roots", () => {
			const state = pmState();
			const traversalSource = {
				type: "git" as const,
				repo: "git@evil.example:../../victim/repo",
				host: "evil.example",
				path: "../../victim/repo",
				pinned: false,
			};

			for (const scope of ["user", "project", "temporary"] as const) {
				expect(() => getGitInstallPath(state, traversalSource, scope)).toThrow("outside package install root");
			}
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("temporary install paths", () => {
		it("should place temporary npm packages under the agent temp extension folder", () => {
			const source = parseSource("npm:left-pad");
			if (source.type !== "npm") {
				throw new Error("Expected npm source");
			}

			const installPath = getNpmInstallPath(pmState(), source, "temporary");
			const tempRoot = join(agentDir, "tmp", "extensions");

			expect(pathEndsWith(installPath, "node_modules/left-pad")).toBe(true);
			expect(relative(tempRoot, installPath).startsWith("..")).toBe(false);
			expect(installPath.startsWith(join(tmpdir(), "nycode-extensions"))).toBe(false);
			if (process.platform !== "win32") {
				expect(statSync(tempRoot).mode & 0o777).toBe(0o700);
			}
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("settings source normalization", () => {
		it("should store global local packages relative to agent settings base", () => {
			const pkgDir = join(tempDir, "packages", "local-global-pkg");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(join(pkgDir, "extensions", "index.ts"), "export default function() {}");

			const added = packageManager.addSourceToSettings("./packages/local-global-pkg");
			expect(added).toBe(true);

			const settings = settingsManager.getGlobalSettings();
			const rel = relative(agentDir, pkgDir);
			const expected = rel.startsWith(".") ? rel : `./${rel}`;
			expect(settings.packages?.[0]).toBe(expected);
		});

		it("should store project local packages relative to .nycode settings base", () => {
			const projectPkgDir = join(tempDir, "project-local-pkg");
			mkdirSync(join(projectPkgDir, "extensions"), { recursive: true });
			writeFileSync(join(projectPkgDir, "extensions", "index.ts"), "export default function() {}");

			const added = packageManager.addSourceToSettings("./project-local-pkg", { local: true });
			expect(added).toBe(true);

			const settings = settingsManager.getProjectSettings();
			const rel = relative(join(tempDir, ".nycode"), projectPkgDir);
			const expected = rel.startsWith(".") ? rel : `./${rel}`;
			expect(settings.packages?.[0]).toBe(expected);
		});

		it("should remove local package entries using equivalent path forms", () => {
			const pkgDir = join(tempDir, "remove-local-pkg");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(join(pkgDir, "extensions", "index.ts"), "export default function() {}");

			packageManager.addSourceToSettings("./remove-local-pkg");
			const removed = packageManager.removeSourceFromSettings(`${pkgDir}/`);
			expect(removed).toBe(true);
			expect(settingsManager.getGlobalSettings().packages ?? []).toHaveLength(0);
		});

		it("should return false when adding the same git source with the same ref", () => {
			const first = packageManager.addSourceToSettings("git:github.com/user/repo@v1");
			expect(first).toBe(true);

			const second = packageManager.addSourceToSettings("git:github.com/user/repo@v1");
			expect(second).toBe(false);
			expect(settingsManager.getGlobalSettings().packages).toEqual(["git:github.com/user/repo@v1"]);
		});

		it("should update the ref when adding the same git source with a different ref", () => {
			packageManager.addSourceToSettings("git:github.com/user/repo@v1");

			const updated = packageManager.addSourceToSettings("git:github.com/user/repo@v2");
			expect(updated).toBe(true);
			expect(settingsManager.getGlobalSettings().packages).toEqual(["git:github.com/user/repo@v2"]);
		});

		it("should preserve package filters when replacing a package source ref", () => {
			settingsManager.setPackages([
				{
					source: "git:github.com/user/repo@v1",
					extensions: ["extensions/main.ts"],
					skills: [],
					prompts: ["prompts/review.md"],
					themes: ["themes/dark.json"],
				},
			]);

			const updated = packageManager.addSourceToSettings("git:github.com/user/repo@v2");
			expect(updated).toBe(true);
			expect(settingsManager.getGlobalSettings().packages).toEqual([
				{
					source: "git:github.com/user/repo@v2",
					extensions: ["extensions/main.ts"],
					skills: [],
					prompts: ["prompts/review.md"],
					themes: ["themes/dark.json"],
				},
			]);
		});
	});
});

describe("DefaultPackageManager", () => {
	describe("HTTPS git URL parsing (old behavior)", () => {
		const parseGit = (source: string) => {
			const parsed = parseSource(source);
			if (parsed.type !== "git") throw new Error(`Expected git source: ${source}`);
			return parsed;
		};

		it("should parse HTTPS GitHub URLs correctly", async () => {
			const parsed = parseGit("https://github.com/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("github.com");
			expect(parsed.path).toBe("user/repo");
			expect(parsed.pinned).toBe(false);
		});

		it("should parse HTTPS URLs with git: prefix", async () => {
			const parsed = parseGit("git:https://github.com/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("github.com");
			expect(parsed.path).toBe("user/repo");
		});

		it("should parse HTTPS URLs with ref", async () => {
			const parsed = parseGit("https://github.com/user/repo@v1.2.3");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("github.com");
			expect(parsed.path).toBe("user/repo");
			expect(parsed.ref).toBe("v1.2.3");
			expect(parsed.pinned).toBe(true);
		});

		it("should parse host/path shorthand only with git: prefix", async () => {
			const parsed = parseGit("git:github.com/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("github.com");
			expect(parsed.path).toBe("user/repo");
		});

		it("should treat host/path shorthand as local without git: prefix", async () => {
			const parsed = parseSource("github.com/user/repo");
			expect(parsed.type).toBe("local");
		});

		it("should parse HTTPS URLs with .git suffix", async () => {
			const parsed = parseGit("https://github.com/user/repo.git");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("github.com");
			expect(parsed.path).toBe("user/repo");
		});

		it("should parse GitLab HTTPS URLs", async () => {
			const parsed = parseGit("https://gitlab.com/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("gitlab.com");
			expect(parsed.path).toBe("user/repo");
		});

		it("should parse Bitbucket HTTPS URLs", async () => {
			const parsed = parseGit("https://bitbucket.org/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("bitbucket.org");
			expect(parsed.path).toBe("user/repo");
		});

		it("should parse Codeberg HTTPS URLs", async () => {
			const parsed = parseGit("https://codeberg.org/user/repo");
			expect(parsed.type).toBe("git");
			expect(parsed.host).toBe("codeberg.org");
			expect(parsed.path).toBe("user/repo");
		});

		it("should generate correct package identity for protocol and git:-prefixed URLs", async () => {
			const state = pmState();
			const identity1 = getPackageIdentity(state, "https://github.com/user/repo");
			const identity2 = getPackageIdentity(state, "https://github.com/user/repo@v1.0.0");
			const identity3 = getPackageIdentity(state, "git:github.com/user/repo");
			const identity4 = getPackageIdentity(state, "https://github.com/user/repo.git");

			// All should have the same identity (normalized)
			expect(identity1).toBe("git:github.com/user/repo");
			expect(identity2).toBe("git:github.com/user/repo");
			expect(identity3).toBe("git:github.com/user/repo");
			expect(identity4).toBe("git:github.com/user/repo");
		});

		it("should deduplicate git URLs with different supported formats", async () => {
			const pkgDir = join(tempDir, "https-dedup-pkg");
			mkdirSync(join(pkgDir, "extensions"), { recursive: true });
			writeFileSync(join(pkgDir, "extensions", "test.ts"), "export default function() {}");

			// Mock the package as if it were cloned from different URL formats
			// In reality, these would all point to the same local dir after install
			settingsManager.setPackages([
				"https://github.com/user/repo",
				"git:github.com/user/repo",
				"https://github.com/user/repo.git",
			]);

			// Since these URLs don't actually exist and we can't clone them,
			// we verify they produce the same identity
			const state = pmState();
			const id1 = getPackageIdentity(state, "https://github.com/user/repo");
			const id2 = getPackageIdentity(state, "git:github.com/user/repo");
			const id3 = getPackageIdentity(state, "https://github.com/user/repo.git");

			expect(id1).toBe(id2);
			expect(id2).toBe(id3);
		});

		it("should handle HTTPS URLs with refs in resolve", async () => {
			// This tests that the ref is properly extracted and stored
			const parsed = parseGit("https://github.com/user/repo@main");
			expect(parsed.ref).toBe("main");
			expect(parsed.pinned).toBe(true);

			const parsed2 = parseGit("https://github.com/user/repo@feature/branch");
			expect(parsed2.ref).toBe("feature/branch");
		});
	});
});
