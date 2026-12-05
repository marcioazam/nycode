// DefaultResourceLoader: reload.

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../../../../../src/core/auth/auth-storage.ts";
import { ExtensionRunner } from "../../../../../src/core/extensions/runner.ts";
import { DefaultResourceLoader } from "../../../../../src/core/resources/resource-loader.ts";
import { SessionManager } from "../../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import { createModelRegistry } from "../../../../session-builders/in-memory-model-registry.ts";
import { agentDir, cwd, tempDir } from "./resource-loader-test-support.ts";

describe("DefaultResourceLoader", () => {
	describe("reload", () => {
		it("should initialize with empty results before reload", () => {
			const loader = new DefaultResourceLoader({ cwd, agentDir });

			expect(loader.getExtensions().extensions).toEqual([]);
			expect(loader.getSkills().skills).toEqual([]);
			expect(loader.getPrompts().prompts).toEqual([]);
			expect(loader.getThemes().themes).toEqual([]);
		});

		it("should not treat a project manifest as the owner of a project extension", async () => {
			const extensionsDir = join(cwd, ".nycode", "extensions");
			mkdirSync(extensionsDir, { recursive: true });
			writeFileSync(
				join(cwd, "package.json"),
				JSON.stringify({ dependencies: { "@nycode/coding-agent": "1.0.0" } }),
			);
			writeFileSync(join(extensionsDir, "project-extension.ts"), "export default function() {}");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getExtensions().extensions).toHaveLength(1);
			expect(loader.getExtensions().warnings).toEqual([]);
		});

		it("should warn about host dependencies in an extension package manifest", async () => {
			// Regression for #9863.
			const packageRoot = join(tempDir, "extension-package");
			const extensionsDir = join(packageRoot, "extensions");
			mkdirSync(extensionsDir, { recursive: true });
			writeFileSync(
				join(packageRoot, "package.json"),
				JSON.stringify({ dependencies: { "@nycode/coding-agent": "1.0.0" } }),
			);
			writeFileSync(join(extensionsDir, "package-extension.ts"), "export default function() {}");

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.inMemory({ packages: [packageRoot] }),
			});
			await loader.reload();

			expect(loader.getExtensions().extensions).toHaveLength(1);
			expect(loader.getExtensions().warnings).toEqual([
				{
					path: join(packageRoot, "package.json"),
					warning:
						'Host-provided extension packages must be declared in peerDependencies with a "*" range, not dependencies: @nycode/coding-agent. Installed copies can bypass the extension loader and create duplicate runtime modules.',
				},
			]);
		});

		// #11088
		it("should warn and keep loading when a configured package cannot be installed", async () => {
			vi.stubEnv("NYCODE_OFFLINE", "");
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.inMemory({
					packages: ["npm:broken-package"],
					// Any non-zero exit stands in for an npm install that cannot reach the registry.
					npmCommand: [process.execPath, "-e", "process.exit(1)"],
				}),
			});

			await loader.reload();

			const warnings = loader.getExtensions().warnings ?? [];
			expect(warnings).toHaveLength(1);
			expect(warnings[0].path).toBe("npm:broken-package");
			expect(warnings[0].warning).toMatch(/^failed to install \(.*failed with code 1\)\./);
			expect(warnings[0].warning).toContain(
				'Run "nycode remove npm:broken-package" to remove it from settings.json.',
			);
		});

		// #11088
		it("should point temporary extension sources at the source instead of nycode remove", async () => {
			vi.stubEnv("NYCODE_OFFLINE", "");
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				additionalExtensionPaths: ["npm:broken-package"],
				settingsManager: SettingsManager.inMemory({
					npmCommand: [process.execPath, "-e", "process.exit(1)"],
				}),
			});

			await loader.reload();

			const warnings = loader.getExtensions().warnings ?? [];
			expect(warnings).toHaveLength(1);
			expect(warnings[0].path).toBe("npm:broken-package");
			expect(warnings[0].warning).toContain("Check the source and try again.");
			expect(warnings[0].warning).not.toContain("nycode remove");
		});

		// #11088
		it("should point project extension packages at nycode remove --local", async () => {
			vi.stubEnv("NYCODE_OFFLINE", "");
			writeFileSync(
				join(agentDir, "settings.json"),
				JSON.stringify({ npmCommand: [process.execPath, "-e", "process.exit(1)"] }),
			);
			mkdirSync(join(cwd, ".nycode"), { recursive: true });
			writeFileSync(join(cwd, ".nycode", "settings.json"), JSON.stringify({ packages: ["npm:broken-package"] }));
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: true }),
			});

			await loader.reload();

			const warnings = loader.getExtensions().warnings ?? [];
			expect(warnings).toHaveLength(1);
			expect(warnings[0].warning).toContain('Run "nycode remove npm:broken-package --local"');
		});

		// #11088
		it("should warn once about a failing install when project trust is resolved", async () => {
			vi.stubEnv("NYCODE_OFFLINE", "");
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.inMemory({
					packages: ["npm:broken-package"],
					npmCommand: [process.execPath, "-e", "process.exit(1)"],
				}),
			});

			await loader.reload({ resolveProjectTrust: async () => false });

			const warnings = loader.getExtensions().warnings ?? [];
			expect(warnings).toHaveLength(1);
			expect(warnings[0].path).toBe("npm:broken-package");
		});

		it("should warn and continue when an extension package manifest cannot be parsed", async () => {
			const packageRoot = join(tempDir, "invalid-extension-package");
			const extensionsDir = join(packageRoot, "extensions");
			mkdirSync(extensionsDir, { recursive: true });
			writeFileSync(join(packageRoot, "package.json"), "{");
			writeFileSync(join(extensionsDir, "package-extension.ts"), "export default function() {}");

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.inMemory({ packages: [packageRoot] }),
			});

			await expect(loader.reload()).resolves.toBeUndefined();
			expect(loader.getExtensions().extensions).toHaveLength(1);
			expect(loader.getExtensions().warnings).toEqual([
				{
					path: join(packageRoot, "package.json"),
					warning: expect.stringContaining("Could not read or parse package.json"),
				},
			]);
		});

		it("should discover skills from agentDir", async () => {
			const skillsDir = join(agentDir, "skills");
			mkdirSync(skillsDir, { recursive: true });
			writeFileSync(
				join(skillsDir, "test-skill.md"),
				`---
name: test-skill
description: A test skill
---
Skill content here.`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { skills } = loader.getSkills();
			expect(skills.some((s) => s.name === "test-skill")).toBe(true);
		});

		it("should ignore extra markdown files in auto-discovered skill dirs", async () => {
			const skillDir = join(agentDir, "skills", "nycode-skills", "browser-tools");
			mkdirSync(skillDir, { recursive: true });
			writeFileSync(
				join(skillDir, "SKILL.md"),
				`---
name: browser-tools
description: Browser tools
---
Skill content here.`,
			);
			writeFileSync(join(skillDir, "EFFICIENCY.md"), "No frontmatter here");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { skills, diagnostics } = loader.getSkills();
			expect(skills.some((s) => s.name === "browser-tools")).toBe(true);
			expect(diagnostics.some((d) => d.path?.endsWith("EFFICIENCY.md"))).toBe(false);
		});

		it("should discover prompts from agentDir", async () => {
			const promptsDir = join(agentDir, "prompts");
			mkdirSync(promptsDir, { recursive: true });
			writeFileSync(
				join(promptsDir, "test-prompt.md"),
				`---
description: A test prompt
---
Prompt content.`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { prompts } = loader.getPrompts();
			expect(prompts.some((p) => p.name === "test-prompt")).toBe(true);
		});

		// Regression test for #9354.
		it("should report invalid prompt frontmatter while loading valid siblings", async () => {
			const promptsDir = join(agentDir, "prompts");
			const invalidPromptPath = join(promptsDir, "invalid.md");
			mkdirSync(promptsDir, { recursive: true });
			writeFileSync(invalidPromptPath, "---\ndescription: Broken: unquoted colon\n---\nDo something.\n");
			writeFileSync(join(promptsDir, "valid.md"), "Valid prompt content.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { prompts, diagnostics } = loader.getPrompts();
			expect(prompts.map((prompt) => prompt.name)).toEqual(["valid"]);
			expect(diagnostics).toEqual([
				expect.objectContaining({
					type: "warning",
					path: invalidPromptPath,
					message: expect.stringContaining("line 1, column 14"),
				}),
			]);
		});

		it("should prefer project resources over user on name collisions", async () => {
			const userPromptsDir = join(agentDir, "prompts");
			const projectPromptsDir = join(cwd, ".nycode", "prompts");
			mkdirSync(userPromptsDir, { recursive: true });
			mkdirSync(projectPromptsDir, { recursive: true });
			const userPromptPath = join(userPromptsDir, "commit.md");
			const projectPromptPath = join(projectPromptsDir, "commit.md");
			writeFileSync(userPromptPath, "User prompt");
			writeFileSync(projectPromptPath, "Project prompt");

			const userSkillDir = join(agentDir, "skills", "collision-skill");
			const projectSkillDir = join(cwd, ".nycode", "skills", "collision-skill");
			mkdirSync(userSkillDir, { recursive: true });
			mkdirSync(projectSkillDir, { recursive: true });
			const userSkillPath = join(userSkillDir, "SKILL.md");
			const projectSkillPath = join(projectSkillDir, "SKILL.md");
			writeFileSync(
				userSkillPath,
				`---
name: collision-skill
description: user
---
User skill`,
			);
			writeFileSync(
				projectSkillPath,
				`---
name: collision-skill
description: project
---
Project skill`,
			);

			const baseTheme = JSON.parse(
				readFileSync(join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"), "utf-8"),
			) as { name: string; vars?: Record<string, string> };
			baseTheme.name = "collision-theme";
			const userThemePath = join(agentDir, "themes", "collision.json");
			const projectThemePath = join(cwd, ".nycode", "themes", "collision.json");
			mkdirSync(join(agentDir, "themes"), { recursive: true });
			mkdirSync(join(cwd, ".nycode", "themes"), { recursive: true });
			writeFileSync(userThemePath, JSON.stringify(baseTheme, null, 2));
			if (baseTheme.vars) {
				baseTheme.vars.accent = "#ff00ff";
			}
			writeFileSync(projectThemePath, JSON.stringify(baseTheme, null, 2));

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const prompt = loader.getPrompts().prompts.find((p) => p.name === "commit");
			expect(prompt?.filePath).toBe(projectPromptPath);

			const skill = loader.getSkills().skills.find((s) => s.name === "collision-skill");
			expect(skill?.filePath).toBe(projectSkillPath);

			const theme = loader.getThemes().themes.find((t) => t.name === "collision-theme");
			expect(theme?.sourcePath).toBe(projectThemePath);
		});

		it("should load symlinked user and project extensions once", async () => {
			const sharedExtDir = join(tempDir, "shared-extensions");
			mkdirSync(sharedExtDir, { recursive: true });
			writeFileSync(
				join(sharedExtDir, "shared.ts"),
				`export default function(nycode) {
	nycode.registerCommand("shared", {
		description: "shared command",
		handler: async () => {},
	});
}`,
			);

			mkdirSync(agentDir, { recursive: true });
			mkdirSync(join(cwd, ".nycode"), { recursive: true });
			symlinkSync(sharedExtDir, join(agentDir, "extensions"), "dir");
			symlinkSync(sharedExtDir, join(cwd, ".nycode", "extensions"), "dir");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const extensionsResult = loader.getExtensions();
			expect(extensionsResult.extensions).toHaveLength(1);
			expect(extensionsResult.errors).toEqual([]);

			// mergePaths processes project paths before user paths, so the project
			// alias is the canonical survivor.
			expect(extensionsResult.extensions[0].path).toBe(join(cwd, ".nycode", "extensions", "shared.ts"));
		});

		it("should load user extensions before trust and reuse them after trust resolves", async () => {
			const userExtDir = join(agentDir, "extensions");
			const projectExtDir = join(cwd, ".nycode", "extensions");
			mkdirSync(userExtDir, { recursive: true });
			mkdirSync(projectExtDir, { recursive: true });
			const loadCountKey = `__nycodeTrustPreloadCount_${Date.now()}_${Math.random().toString(36).slice(2)}`;
			const globalState = globalThis as typeof globalThis & Record<string, number | undefined>;

			writeFileSync(
				join(userExtDir, "user.ts"),
				`globalThis[${JSON.stringify(loadCountKey)}] = (globalThis[${JSON.stringify(loadCountKey)}] ?? 0) + 1;
export default function(nycode) {
	nycode.on("project_trust", () => ({ trusted: "yes" }));
	nycode.registerCommand("user-trust", {
		description: "user trust",
		handler: async () => {},
	});
}`,
			);
			writeFileSync(
				join(projectExtDir, "project.ts"),
				`export default function(nycode) {
	nycode.registerCommand("project-trusted", {
		description: "project trusted",
		handler: async () => {},
	});
}`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload({
				resolveProjectTrust: async ({ extensionsResult }) => {
					expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual([
						join(userExtDir, "user.ts"),
					]);
					return true;
				},
			});

			const extensionsResult = loader.getExtensions();
			expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual([
				join(cwd, ".nycode", "extensions", "project.ts"),
				join(userExtDir, "user.ts"),
			]);
			expect(globalState[loadCountKey]).toBe(1);
		});

		it("should keep both extensions loaded when command names collide", async () => {
			const userExtDir = join(agentDir, "extensions");
			const projectExtDir = join(cwd, ".nycode", "extensions");
			mkdirSync(userExtDir, { recursive: true });
			mkdirSync(projectExtDir, { recursive: true });

			writeFileSync(
				join(projectExtDir, "project.ts"),
				`export default function(nycode) {
	nycode.registerCommand("deploy", {
		description: "project deploy",
		handler: async () => {},
	});
	nycode.registerCommand("project-only", {
		description: "project only",
		handler: async () => {},
	});
}`,
			);

			writeFileSync(
				join(userExtDir, "user.ts"),
				`export default function(nycode) {
	nycode.registerCommand("deploy", {
		description: "user deploy",
		handler: async () => {},
	});
	nycode.registerCommand("user-only", {
		description: "user only",
		handler: async () => {},
	});
}`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const extensionsResult = loader.getExtensions();
			expect(extensionsResult.extensions).toHaveLength(2);
			expect(extensionsResult.errors.some((e) => e.error.includes('Command "/deploy" conflicts'))).toBe(false);

			const sessionManager = SessionManager.inMemory();
			const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
			const modelRegistry = await createModelRegistry(authStorage);
			const runner = new ExtensionRunner(
				extensionsResult.extensions,
				extensionsResult.runtime,
				cwd,
				sessionManager,
				modelRegistry,
			);

			expect(runner.getCommand("deploy:1")?.description).toBe("project deploy");
			expect(runner.getCommand("deploy:2")?.description).toBe("user deploy");
			expect(runner.getCommand("project-only")?.description).toBe("project only");
			expect(runner.getCommand("user-only")?.description).toBe("user only");

			const commands = runner.getRegisteredCommands();
			expect(commands.map((command) => command.invocationName)).toEqual([
				"deploy:1",
				"project-only",
				"deploy:2",
				"user-only",
			]);
		});

		it("should honor overrides for auto-discovered resources", async () => {
			const settingsManager = SettingsManager.inMemory();
			settingsManager.setExtensionPaths(["-extensions/disabled.ts"]);
			settingsManager.setSkillPaths(["-skills/skip-skill"]);
			settingsManager.setPromptTemplatePaths(["-prompts/skip.md"]);
			settingsManager.setThemePaths(["-themes/skip.json"]);

			const extensionsDir = join(agentDir, "extensions");
			mkdirSync(extensionsDir, { recursive: true });
			writeFileSync(join(extensionsDir, "disabled.ts"), "export default function() {}");

			const skillDir = join(agentDir, "skills", "skip-skill");
			mkdirSync(skillDir, { recursive: true });
			writeFileSync(
				join(skillDir, "SKILL.md"),
				`---
name: skip-skill
description: Skip me
---
Content`,
			);

			const promptsDir = join(agentDir, "prompts");
			mkdirSync(promptsDir, { recursive: true });
			writeFileSync(join(promptsDir, "skip.md"), "Skip prompt");

			const themesDir = join(agentDir, "themes");
			mkdirSync(themesDir, { recursive: true });
			writeFileSync(join(themesDir, "skip.json"), "{}");

			const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
			await loader.reload();

			const { extensions } = loader.getExtensions();
			const { skills } = loader.getSkills();
			const { prompts } = loader.getPrompts();
			const { themes } = loader.getThemes();

			expect(extensions.some((e) => e.path.endsWith("disabled.ts"))).toBe(false);
			expect(skills.some((s) => s.name === "skip-skill")).toBe(false);
			expect(prompts.some((p) => p.name === "skip")).toBe(false);
			expect(themes.some((t) => t.sourcePath?.endsWith("skip.json"))).toBe(false);
		});

		it("should discover AGENTS.md context files", async () => {
			writeFileSync(join(cwd, "AGENTS.md"), "# Project Guidelines\n\nBe helpful.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { agentsFiles } = loader.getAgentsFiles();
			expect(agentsFiles.some((f) => f.path.includes("AGENTS.md"))).toBe(true);
		});

		it("should prefer AGENTS.override.md within each directory while preserving ancestor layering", async () => {
			const nestedCwd = join(cwd, "service");
			mkdirSync(nestedCwd);
			writeFileSync(join(agentDir, "AGENTS.md"), "global instructions");
			writeFileSync(join(agentDir, "AGENTS.override.md"), "global override");
			writeFileSync(join(cwd, "AGENTS.md"), "project instructions");
			writeFileSync(join(nestedCwd, "AGENTS.md"), "service instructions");
			writeFileSync(join(nestedCwd, "AGENTS.override.md"), "service override");

			const loader = new DefaultResourceLoader({ cwd: nestedCwd, agentDir });
			await loader.reload();

			expect(loader.getAgentsFiles().agentsFiles).toEqual([
				{ path: join(agentDir, "AGENTS.override.md"), content: "global override" },
				{ path: join(cwd, "AGENTS.md"), content: "project instructions" },
				{ path: join(nestedCwd, "AGENTS.override.md"), content: "service override" },
			]);
		});

		it("should ignore context file candidates that are directories", async () => {
			mkdirSync(join(cwd, "AGENTS.override.md"));
			mkdirSync(join(cwd, "AGENTS.md"));
			writeFileSync(join(cwd, "CLAUDE.md"), "Fallback instructions");
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getAgentsFiles().agentsFiles).toContainEqual({
				path: join(cwd, "CLAUDE.md"),
				content: "Fallback instructions",
			});
			expect(consoleError).not.toHaveBeenCalledWith(expect.stringContaining(join(cwd, "AGENTS.md")));
			expect(consoleError).not.toHaveBeenCalledWith(expect.stringContaining(join(cwd, "AGENTS.override.md")));
			consoleError.mockRestore();
		});

		it("should skip context file discovery when noContextFiles is true", async () => {
			writeFileSync(join(cwd, "AGENTS.override.md"), "# Override Guidelines\n\nBe helpful.");
			writeFileSync(join(cwd, "AGENTS.md"), "# Project Guidelines\n\nBe helpful.");
			writeFileSync(join(cwd, "CLAUDE.md"), "# Claude Guidelines\n\nBe helpful.");

			const loader = new DefaultResourceLoader({ cwd, agentDir, noContextFiles: true });
			await loader.reload();

			const { agentsFiles } = loader.getAgentsFiles();
			expect(agentsFiles).toEqual([]);
		});

		it("should discover SYSTEM.md from cwd/.nycode", async () => {
			const nycodeDir = join(cwd, ".nycode");
			mkdirSync(nycodeDir, { recursive: true });
			writeFileSync(join(nycodeDir, "SYSTEM.md"), "You are a helpful assistant.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("You are a helpful assistant.");
		});

		it("should skip project resources that require trust when project is not trusted", async () => {
			const nycodeDir = join(cwd, ".nycode");
			const extensionsDir = join(nycodeDir, "extensions");
			const skillDir = join(nycodeDir, "skills", "project-skill");
			const promptsDir = join(nycodeDir, "prompts");
			const themesDir = join(nycodeDir, "themes");
			mkdirSync(extensionsDir, { recursive: true });
			mkdirSync(skillDir, { recursive: true });
			mkdirSync(promptsDir, { recursive: true });
			mkdirSync(themesDir, { recursive: true });
			writeFileSync(join(nycodeDir, "SYSTEM.md"), "Project system prompt.");
			writeFileSync(join(agentDir, "SYSTEM.md"), "Global system prompt.");
			writeFileSync(join(agentDir, "AGENTS.md"), "Global instructions");
			writeFileSync(join(cwd, "AGENTS.md"), "Project instructions");
			writeFileSync(join(extensionsDir, "project.ts"), `throw new Error("should not load");`);
			writeFileSync(
				join(skillDir, "SKILL.md"),
				`---
name: project-skill
description: Project skill
---
Project skill content`,
			);
			writeFileSync(join(promptsDir, "project.md"), "Project prompt");
			const themeData = JSON.parse(
				readFileSync(join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"), "utf-8"),
			) as { name: string };
			themeData.name = "project-theme";
			writeFileSync(join(themesDir, "project.json"), JSON.stringify(themeData, null, 2));
			const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });

			const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Global system prompt.");
			expect(loader.getAgentsFiles().agentsFiles.some((file) => file.path === join(agentDir, "AGENTS.md"))).toBe(
				true,
			);
			expect(loader.getAgentsFiles().agentsFiles.some((file) => file.path === join(cwd, "AGENTS.md"))).toBe(true);
			expect(loader.getExtensions().extensions).toHaveLength(0);
			expect(loader.getExtensions().errors).toEqual([]);
			expect(loader.getSkills().skills.some((skill) => skill.name === "project-skill")).toBe(false);
			expect(loader.getPrompts().prompts.some((prompt) => prompt.name === "project")).toBe(false);
			expect(loader.getThemes().themes.some((theme) => theme.name === "project-theme")).toBe(false);
		});

		it("should discover APPEND_SYSTEM.md", async () => {
			const nycodeDir = join(cwd, ".nycode");
			mkdirSync(nycodeDir, { recursive: true });
			writeFileSync(join(nycodeDir, "APPEND_SYSTEM.md"), "Additional instructions.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getAppendSystemPrompt()).toContain("Additional instructions.");
		});
	});
});
