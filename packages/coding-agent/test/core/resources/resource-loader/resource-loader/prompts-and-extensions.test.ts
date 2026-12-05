// DefaultResourceLoader: system prompt sources, extendResources, the noSkills option, override functions.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import type { Skill } from "../../../../../src/core/prompts/skills.ts";
import { DefaultResourceLoader } from "../../../../../src/core/resources/resource-loader.ts";
import { createSyntheticSourceInfo } from "../../../../../src/core/resources/source-info.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import { agentDir, cwd, tempDir } from "./resource-loader-test-support.ts";

describe("DefaultResourceLoader", () => {
	describe("system prompt sources", () => {
		it("exposes discovered project SYSTEM.md as the system prompt source", async () => {
			const nycodeDir = join(cwd, ".nycode");
			const systemPromptPath = join(nycodeDir, "SYSTEM.md");
			mkdirSync(nycodeDir, { recursive: true });
			writeFileSync(systemPromptPath, "Project system prompt.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Project system prompt.");
			expect(loader.getSystemPromptSource()).toEqual({ path: systemPromptPath });
		});

		it("exposes discovered global SYSTEM.md as the system prompt source", async () => {
			const systemPromptPath = join(agentDir, "SYSTEM.md");
			writeFileSync(systemPromptPath, "Global system prompt.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Global system prompt.");
			expect(loader.getSystemPromptSource()).toEqual({ path: systemPromptPath });
		});

		it("does not expose literal system prompt text as a source", async () => {
			const loader = new DefaultResourceLoader({ cwd, agentDir, systemPrompt: "Literal system prompt." });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Literal system prompt.");
			expect(loader.getSystemPromptSource()).toBeUndefined();
		});

		it("exposes file-backed system prompt options as a source", async () => {
			const systemPromptPath = join(tempDir, "custom-system.md");
			writeFileSync(systemPromptPath, "Custom system prompt.");

			const loader = new DefaultResourceLoader({ cwd, agentDir, systemPrompt: systemPromptPath });
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Custom system prompt.");
			expect(loader.getSystemPromptSource()).toEqual({ path: systemPromptPath });
		});

		it("exposes discovered APPEND_SYSTEM.md as an append system prompt source", async () => {
			const nycodeDir = join(cwd, ".nycode");
			const appendSystemPromptPath = join(nycodeDir, "APPEND_SYSTEM.md");
			mkdirSync(nycodeDir, { recursive: true });
			writeFileSync(appendSystemPromptPath, "Project append prompt.");

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			expect(loader.getAppendSystemPrompt()).toEqual(["Project append prompt."]);
			expect(loader.getAppendSystemPromptSources()).toEqual([{ path: appendSystemPromptPath }]);
		});

		it("does not expose literal append system prompt text as a source", async () => {
			const loader = new DefaultResourceLoader({ cwd, agentDir, appendSystemPrompt: ["Literal append prompt."] });
			await loader.reload();

			expect(loader.getAppendSystemPrompt()).toEqual(["Literal append prompt."]);
			expect(loader.getAppendSystemPromptSources()).toEqual([]);
		});

		it("only exposes file-backed append system prompt options as sources", async () => {
			const appendSystemPromptPath = join(tempDir, "custom-append.md");
			writeFileSync(appendSystemPromptPath, "Custom append prompt.");

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				appendSystemPrompt: [appendSystemPromptPath, "Literal append prompt."],
			});
			await loader.reload();

			expect(loader.getAppendSystemPrompt()).toEqual(["Custom append prompt.", "Literal append prompt."]);
			expect(loader.getAppendSystemPromptSources()).toEqual([{ path: appendSystemPromptPath }]);
		});
	});
});

describe("DefaultResourceLoader", () => {
	describe("extendResources", () => {
		it("should load skills and prompts with extension metadata", async () => {
			const extraSkillDir = join(tempDir, "extra-skills", "extra-skill");
			mkdirSync(extraSkillDir, { recursive: true });
			const skillPath = join(extraSkillDir, "SKILL.md");
			writeFileSync(
				skillPath,
				`---
name: extra-skill
description: Extra skill
---
Extra content`,
			);

			const extraPromptDir = join(tempDir, "extra-prompts");
			mkdirSync(extraPromptDir, { recursive: true });
			const promptPath = join(extraPromptDir, "extra.md");
			writeFileSync(
				promptPath,
				`---
description: Extra prompt
---
Extra prompt content`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			loader.extendResources({
				skillPaths: [
					{
						path: extraSkillDir,
						metadata: {
							source: "extension:extra",
							scope: "temporary",
							origin: "top-level",
							baseDir: extraSkillDir,
						},
					},
				],
				promptPaths: [
					{
						path: promptPath,
						metadata: {
							source: "extension:extra",
							scope: "temporary",
							origin: "top-level",
							baseDir: extraPromptDir,
						},
					},
				],
			});

			const { skills } = loader.getSkills();
			const loadedSkill = skills.find((skill) => skill.name === "extra-skill");
			expect(loadedSkill).toBeDefined();
			expect(loadedSkill?.sourceInfo?.source).toBe("extension:extra");
			expect(loadedSkill?.sourceInfo?.path).toBe(skillPath);

			const { prompts } = loader.getPrompts();
			const loadedPrompt = prompts.find((prompt) => prompt.name === "extra");
			expect(loadedPrompt).toBeDefined();
			expect(loadedPrompt?.sourceInfo?.source).toBe("extension:extra");
			expect(loadedPrompt?.sourceInfo?.path).toBe(promptPath);
		});

		it("should load extension resources returned as file URLs", async () => {
			const extraSkillDir = join(tempDir, "extra skills", "file-url-skill");
			mkdirSync(extraSkillDir, { recursive: true });
			const skillPath = join(extraSkillDir, "SKILL.md");
			writeFileSync(
				skillPath,
				`---
name: file-url-skill
description: File URL skill
---
Extra content`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			loader.extendResources({
				skillPaths: [
					{
						path: pathToFileURL(extraSkillDir).href,
						metadata: {
							source: "extension:file-url",
							scope: "temporary",
							origin: "top-level",
							baseDir: extraSkillDir,
						},
					},
				],
			});

			const { skills, diagnostics } = loader.getSkills();
			expect(diagnostics).toEqual([]);
			const loadedSkill = skills.find((skill) => skill.name === "file-url-skill");
			expect(loadedSkill).toBeDefined();
			expect(loadedSkill?.filePath).toBe(skillPath);
			expect(loadedSkill?.sourceInfo?.source).toBe("extension:file-url");
		});

		// Regression: extension discovery used to drop package scope/source, collapsing every
		// autocomplete source tag to [t]. See issue #6968.
		it("should keep package metadata for skills, prompts, and themes", async () => {
			const packageRoot = join(agentDir, "npm", "node_modules", "metadata-pkg");
			const packageSkillDir = join(packageRoot, "skills", "package-skill");
			const packagePromptsDir = join(packageRoot, "prompts");
			const packageThemesDir = join(packageRoot, "themes");
			mkdirSync(packageSkillDir, { recursive: true });
			mkdirSync(packagePromptsDir, { recursive: true });
			mkdirSync(packageThemesDir, { recursive: true });
			writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "metadata-pkg", version: "1.0.0" }));
			writeFileSync(
				join(packageSkillDir, "SKILL.md"),
				`---
name: package-skill
description: Package skill
---
Package skill content`,
			);
			writeFileSync(
				join(packagePromptsDir, "package-prompt.md"),
				`---
description: Package prompt
---
Package prompt content`,
			);
			const baseTheme = JSON.parse(
				readFileSync(join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"), "utf-8"),
			) as { name: string };
			writeFileSync(
				join(packageThemesDir, "package-theme.json"),
				JSON.stringify({ ...baseTheme, name: "package-theme" }),
			);

			const extensionResourceDir = join(tempDir, "extension-resources");
			const extensionSkillDir = join(extensionResourceDir, "extension-skill");
			const extensionPromptsDir = join(extensionResourceDir, "prompts");
			const extensionThemesDir = join(extensionResourceDir, "themes");
			mkdirSync(extensionSkillDir, { recursive: true });
			mkdirSync(extensionPromptsDir, { recursive: true });
			mkdirSync(extensionThemesDir, { recursive: true });
			writeFileSync(
				join(extensionSkillDir, "SKILL.md"),
				`---
name: extension-skill
description: Extension skill
---
Extension skill content`,
			);
			writeFileSync(
				join(extensionPromptsDir, "extension-prompt.md"),
				`---
description: Extension prompt
---
Extension prompt content`,
			);
			writeFileSync(
				join(extensionThemesDir, "extension.json"),
				JSON.stringify({ ...baseTheme, name: "extension-theme" }),
			);

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				settingsManager: SettingsManager.inMemory({ packages: ["npm:metadata-pkg"] }),
			});
			await loader.reload();

			const extensionMetadata = {
				source: "extension:discovery",
				scope: "temporary",
				origin: "top-level",
			} as const;
			loader.extendResources({
				skillPaths: [{ path: extensionSkillDir, metadata: extensionMetadata }],
				promptPaths: [{ path: extensionPromptsDir, metadata: extensionMetadata }],
				themePaths: [{ path: extensionThemesDir, metadata: extensionMetadata }],
			});

			const packageSourceInfo = { source: "npm:metadata-pkg", scope: "user", origin: "package" };
			expect(loader.getSkills().skills.find((skill) => skill.name === "package-skill")?.sourceInfo).toMatchObject(
				packageSourceInfo,
			);
			expect(
				loader.getPrompts().prompts.find((prompt) => prompt.name === "package-prompt")?.sourceInfo,
			).toMatchObject(packageSourceInfo);
			expect(loader.getThemes().themes.find((theme) => theme.name === "package-theme")?.sourceInfo).toMatchObject(
				packageSourceInfo,
			);

			expect(loader.getSkills().skills.find((skill) => skill.name === "extension-skill")?.sourceInfo).toMatchObject(
				extensionMetadata,
			);
			expect(
				loader.getPrompts().prompts.find((prompt) => prompt.name === "extension-prompt")?.sourceInfo,
			).toMatchObject(extensionMetadata);
			expect(loader.getThemes().themes.find((theme) => theme.name === "extension-theme")?.sourceInfo).toMatchObject(
				extensionMetadata,
			);
		});
	});
});

describe("DefaultResourceLoader", () => {
	describe("noSkills option", () => {
		it("should skip skill discovery when noSkills is true", async () => {
			const skillsDir = join(agentDir, "skills");
			mkdirSync(skillsDir, { recursive: true });
			writeFileSync(
				join(skillsDir, "test-skill.md"),
				`---
name: test-skill
description: A test skill
---
Content`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir, noSkills: true });
			await loader.reload();

			const { skills } = loader.getSkills();
			expect(skills).toEqual([]);
		});

		it("should still load additional skill paths when noSkills is true", async () => {
			const customSkillDir = join(tempDir, "custom-skills");
			mkdirSync(customSkillDir, { recursive: true });
			writeFileSync(
				join(customSkillDir, "custom.md"),
				`---
name: custom
description: Custom skill
---
Content`,
			);

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				noSkills: true,
				additionalSkillPaths: [customSkillDir],
			});
			await loader.reload();

			const { skills } = loader.getSkills();
			expect(skills.some((s) => s.name === "custom")).toBe(true);
		});
	});
});

describe("DefaultResourceLoader", () => {
	describe("override functions", () => {
		it("should apply skillsOverride", async () => {
			const injectedSkill: Skill = {
				name: "injected",
				description: "Injected skill",
				filePath: "/fake/path",
				baseDir: "/fake",
				sourceInfo: createSyntheticSourceInfo("/fake/path", { source: "custom" }),
				disableModelInvocation: false,
			};
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				skillsOverride: () => ({
					skills: [injectedSkill],
					diagnostics: [],
				}),
			});
			await loader.reload();

			const { skills } = loader.getSkills();
			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("injected");
		});

		it("should apply systemPromptOverride", async () => {
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				systemPromptOverride: () => "Custom system prompt",
			});
			await loader.reload();

			expect(loader.getSystemPrompt()).toBe("Custom system prompt");
		});
	});
});
