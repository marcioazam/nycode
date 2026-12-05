import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Skill } from "../../../../src/core/prompts/skills.ts";
import { createSyntheticSourceInfo } from "../../../../src/core/resources/source-info.ts";
import { expandSkillTokens } from "../../../../src/core/skill-expansion.ts";

describe("expandSkillTokens", () => {
	let dir: string;
	let skills: Skill[];
	const errors: string[] = [];

	function skill(name: string, body: string, extra: Partial<Skill> = {}): Skill {
		const baseDir = join(dir, name);
		mkdirSync(baseDir, { recursive: true });
		const filePath = join(baseDir, "SKILL.md");
		writeFileSync(filePath, `---\nname: ${name}\ndescription: d\n---\n${body}\n`);
		return {
			name,
			description: "d",
			filePath,
			baseDir,
			sourceInfo: createSyntheticSourceInfo(filePath, { source: "test" }),
			disableModelInvocation: false,
			...extra,
		};
	}

	const block = (s: Skill, body: string) =>
		`<skill name="${s.name}" location="${s.filePath}">\nReferences are relative to ${s.baseDir}.\n\n${body}\n</skill>`;
	const expand = (text: string) => expandSkillTokens(text, skills, (_path, message) => errors.push(message));

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-skill-expand-"));
		errors.length = 0;
		skills = [
			skill("alpha", "Alpha body"),
			skill("beta", "Beta body"),
			skill("hidden", "Hidden", { userInvocable: false }),
		];
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("keeps the single leading case byte-identical", () => {
		const [alpha] = skills;
		expect(expand("/skill:alpha")).toBe(block(alpha, "Alpha body"));
		expect(expand("/skill:alpha  do the thing  ")).toBe(`${block(alpha, "Alpha body")}\n\ndo the thing`);
	});

	it("expands a token in any position and several tokens in order, each skill once", () => {
		const [alpha, beta] = skills;
		expect(expand("fix it /skill:beta then /skill:alpha please")).toBe(
			`${block(beta, "Beta body")}\n\n${block(alpha, "Alpha body")}\n\nfix it then please`,
		);
		expect(expand("/skill:alpha and /skill:alpha again")).toBe(`${block(alpha, "Alpha body")}\n\nand again`);
	});

	it("keeps unknown, non-invocable and mid-word tokens as typed", () => {
		const [alpha] = skills;
		expect(expand("/skill:nope run")).toBe("/skill:nope run");
		expect(expand("use /skill:hidden")).toBe("use /skill:hidden");
		expect(expand("path/skill:alpha is text")).toBe("path/skill:alpha is text");
		expect(expand("/skill:nope and /skill:alpha")).toBe(`${block(alpha, "Alpha body")}\n\n/skill:nope and`);
	});

	it("reports an unreadable skill and leaves its token as typed", () => {
		skills[0] = { ...skills[0], filePath: join(dir, "missing", "SKILL.md") };
		expect(expand("run /skill:alpha")).toBe("run /skill:alpha");
		expect(errors).toHaveLength(1);
	});
});
