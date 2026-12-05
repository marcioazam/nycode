import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

function normalize(p: string): string {
	return p.replace(/\\/g, "/");
}

describe("DefaultPackageManager cyclic directory symlinks (S01B0-002)", () => {
	let tempDir: string;
	let agentDir: string;
	let settingsManager: SettingsManager;
	let packageManager: DefaultPackageManager;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pm-symlink-cycle-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });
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
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("terminates cleanly on cyclic symlinks in local package skills", async () => {
		const pkgDir = join(tempDir, "local-skills-pkg");
		const skillsDir = join(pkgDir, "skills");
		const realSkillDir = join(skillsDir, "real");
		const nestedDir = join(skillsDir, "nested");
		mkdirSync(realSkillDir, { recursive: true });
		mkdirSync(nestedDir, { recursive: true });

		writeFileSync(join(realSkillDir, "SKILL.md"), "---\nname: real\ndescription: Real skill\n---\nBody\n");
		symlinkSync(".", join(skillsDir, "a"));
		symlinkSync(".", join(skillsDir, "b"));
		symlinkSync("..", join(nestedDir, "up"));

		settingsManager.setPackages([pkgDir]);
		const result = await packageManager.resolve();

		const pkgSkills = result.skills.filter((s) => s.metadata.source === pkgDir);
		expect(pkgSkills.length).toBe(1);
		expect(normalize(pkgSkills[0]?.path ?? "").endsWith("/skills/real/SKILL.md")).toBe(true);
	});

	it("terminates cleanly on cyclic symlinks in local package prompts and themes", async () => {
		const pkgDir = join(tempDir, "local-files-pkg");
		const promptsDir = join(pkgDir, "prompts");
		const promptSubDir = join(promptsDir, "nested");
		const themesDir = join(pkgDir, "themes");
		mkdirSync(promptSubDir, { recursive: true });
		mkdirSync(themesDir, { recursive: true });

		writeFileSync(join(promptsDir, "hello.md"), "# Hello\n");
		writeFileSync(join(promptSubDir, "deep.md"), "# Deep\n");
		symlinkSync(".", join(promptsDir, "a"));
		symlinkSync(".", join(promptsDir, "b"));
		symlinkSync("..", join(promptSubDir, "up"));

		writeFileSync(join(themesDir, "dark.json"), JSON.stringify({ name: "dark" }));
		symlinkSync(".", join(themesDir, "a"));
		symlinkSync(".", join(themesDir, "b"));

		settingsManager.setPackages([pkgDir]);
		const result = await packageManager.resolve();

		const promptPaths = result.prompts.filter((p) => p.metadata.source === pkgDir).map((p) => normalize(p.path));
		expect(promptPaths.length).toBe(2);
		expect(promptPaths.some((p) => p.endsWith("/prompts/hello.md"))).toBe(true);
		expect(promptPaths.some((p) => p.endsWith("/prompts/nested/deep.md"))).toBe(true);

		const themePaths = result.themes.filter((t) => t.metadata.source === pkgDir).map((t) => normalize(t.path));
		expect(themePaths.length).toBe(1);
		expect(themePaths[0]?.endsWith("/themes/dark.json")).toBe(true);
	});

	it("terminates cleanly on cyclic symlinks in a git package fixture", async () => {
		const gitSource = "git:github.com/example/cyclic-pkg";
		const gitPkgDir = join(agentDir, "git", "github.com", "example", "cyclic-pkg");
		const skillsDir = join(gitPkgDir, "skills");
		const realSkillDir = join(skillsDir, "helper");
		const promptsDir = join(gitPkgDir, "prompts");
		mkdirSync(realSkillDir, { recursive: true });
		mkdirSync(promptsDir, { recursive: true });

		writeFileSync(join(realSkillDir, "SKILL.md"), "---\nname: helper\ndescription: Helper\n---\nBody\n");
		symlinkSync(".", join(skillsDir, "a"));
		symlinkSync(".", join(skillsDir, "b"));

		writeFileSync(join(promptsDir, "review.md"), "# Review\n");
		symlinkSync(".", join(promptsDir, "a"));
		symlinkSync(".", join(promptsDir, "b"));

		settingsManager.setPackages([gitSource]);
		const result = await packageManager.resolve();

		const gitSkills = result.skills.filter((s) => s.metadata.source === gitSource);
		expect(gitSkills.length).toBe(1);
		expect(normalize(gitSkills[0]?.path ?? "").endsWith("/skills/helper/SKILL.md")).toBe(true);

		const gitPrompts = result.prompts.filter((p) => p.metadata.source === gitSource);
		expect(gitPrompts.length).toBe(1);
		expect(normalize(gitPrompts[0]?.path ?? "").endsWith("/prompts/review.md")).toBe(true);
	});

	it("still follows non-cyclic symlinked subdirectories", async () => {
		const externalDir = join(tempDir, "shared-resources");
		const externalSkillDir = join(externalDir, "ext-skill");
		const externalPromptDir = join(externalDir, "ext-prompts");
		mkdirSync(externalSkillDir, { recursive: true });
		mkdirSync(externalPromptDir, { recursive: true });
		writeFileSync(join(externalSkillDir, "SKILL.md"), "---\nname: ext\ndescription: External\n---\nBody\n");
		writeFileSync(join(externalPromptDir, "shared.md"), "# Shared\n");

		const pkgDir = join(tempDir, "symlink-consumer-pkg");
		mkdirSync(join(pkgDir, "skills"), { recursive: true });
		mkdirSync(join(pkgDir, "prompts"), { recursive: true });
		symlinkSync(externalSkillDir, join(pkgDir, "skills", "linked-skill"));
		symlinkSync(externalPromptDir, join(pkgDir, "prompts", "linked-prompts"));

		settingsManager.setPackages([pkgDir]);
		const result = await packageManager.resolve();

		const pkgSkills = result.skills.filter((s) => s.metadata.source === pkgDir);
		expect(pkgSkills.length).toBe(1);
		expect(normalize(pkgSkills[0]?.path ?? "").endsWith("/skills/linked-skill/SKILL.md")).toBe(true);

		const pkgPrompts = result.prompts.filter((p) => p.metadata.source === pkgDir);
		expect(pkgPrompts.length).toBe(1);
		expect(normalize(pkgPrompts[0]?.path ?? "").endsWith("/prompts/linked-prompts/shared.md")).toBe(true);
	});
});
