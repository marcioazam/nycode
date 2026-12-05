// Regression test for H-027: a subagent's `skills:` frontmatter preloaded only from the
// claude-skills roots (enterprise, user, project `.claude/skills`, embedded), so a project
// skill in `.nycode/skills` — Nycode's own project config directory — resolved to
// "(skill not found)". The preload search must cover the project `.nycode/skills` ancestors
// nearest-first, gated by project trust exactly like the `.claude/skills` entries.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../../../../src/config.ts";
import { subagentSkillRoots, withPreloadedSkills } from "../../../../src/extensions/subagent/registry/agents.ts";

describe("subagentSkillRoots", () => {
	let tmp: string;
	let projectRoot: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "nycode-skill-preload-"));
		projectRoot = join(tmp, "repo");
		// ancestorDirs bounds its walk at the repository root, marked by `.git`.
		mkdirSync(join(projectRoot, ".git"), { recursive: true });
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	const writeSkill = (skillsDir: string, name: string, body: string): void => {
		mkdirSync(join(skillsDir, name), { recursive: true });
		writeFileSync(join(skillsDir, name, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\n${body}\n`);
	};

	it("includes the project .nycode/skills directory when the project is trusted", () => {
		const skillsDir = join(projectRoot, CONFIG_DIR_NAME, "skills");
		writeSkill(skillsDir, "repo-skill", "REPO SKILL BODY");
		const roots = subagentSkillRoots(projectRoot, [], true);
		expect(roots).toContain(skillsDir);
		const preloaded = withPreloadedSkills("base", ["repo-skill"], roots);
		expect(preloaded).toContain("REPO SKILL BODY");
		expect(preloaded).not.toContain("(skill not found)");
	});

	it("orders nested .nycode/skills ancestors nearest-first", () => {
		const rootSkills = join(projectRoot, CONFIG_DIR_NAME, "skills");
		const nested = join(projectRoot, "pkg", "sub");
		const nestedSkills = join(nested, CONFIG_DIR_NAME, "skills");
		writeSkill(rootSkills, "shared", "ROOT BODY");
		writeSkill(nestedSkills, "shared", "NESTED BODY");
		const roots = subagentSkillRoots(nested, [], true);
		expect(roots.indexOf(nestedSkills)).toBeLessThan(roots.indexOf(rootSkills));
		// First match wins the preload, so the nearest definition is the one inlined.
		expect(withPreloadedSkills("base", ["shared"], roots)).toContain("NESTED BODY");
	});

	it("adds nothing when the project is not trusted", () => {
		const skillsDir = join(projectRoot, CONFIG_DIR_NAME, "skills");
		writeSkill(skillsDir, "repo-skill", "REPO SKILL BODY");
		const roots = subagentSkillRoots(projectRoot, [], false);
		expect(roots).not.toContain(skillsDir);
		expect(withPreloadedSkills("base", ["repo-skill"], roots)).toContain("(skill not found)");
	});

	it("keeps the claude roots after the project .nycode/skills roots", () => {
		const skillsDir = join(projectRoot, CONFIG_DIR_NAME, "skills");
		writeSkill(skillsDir, "repo-skill", "REPO SKILL BODY");
		const userClaude = join(tmp, "user-claude-skills");
		const projectClaude = join(projectRoot, ".claude", "skills");
		const roots = subagentSkillRoots(projectRoot, [userClaude, projectClaude], true);
		expect(roots.indexOf(skillsDir)).toBeLessThan(roots.indexOf(projectClaude));
		expect(roots).toContain(userClaude);
	});
});
