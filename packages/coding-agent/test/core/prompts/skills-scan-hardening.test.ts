import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSkillsFromDir } from "../../../src/core/prompts/skills.ts";

// Audit 33: a symlink cycle in a skills folder and an unquoted colon in a description.
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-skills-scan-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function skill(at: string, frontmatter: string): void {
	mkdirSync(at, { recursive: true });
	writeFileSync(join(at, "SKILL.md"), `---\n${frontmatter}\n---\nBody\n`);
}

describe.skipIf(process.platform === "win32")("skills scan", () => {
	it("visits each real directory once when a symlink loops back to an ancestor", () => {
		skill(join(dir, "deploy"), "name: deploy\ndescription: Deploys things");
		mkdirSync(join(dir, "group"));
		symlinkSync(dir, join(dir, "group", "loop"));
		const start = performance.now();
		const { skills } = loadSkillsFromDir({ dir, source: "user" });
		expect(performance.now() - start).toBeLessThan(2_000);
		expect(skills.map((s) => s.name)).toEqual(["deploy"]);
	});
});

describe("skill frontmatter", () => {
	it("repairs an unquoted colon in a one-line description and warns", () => {
		skill(join(dir, "aws"), "name: aws\ndescription: Deploy AWS: ECS and Lambda");
		const { skills, diagnostics } = loadSkillsFromDir({ dir, source: "user" });
		expect(skills.map((s) => [s.name, s.description])).toEqual([["aws", "Deploy AWS: ECS and Lambda"]]);
		expect(diagnostics.some((d) => d.message.includes("repaired"))).toBe(true);
	});

	it("still rejects frontmatter that is not a flat key: value list", () => {
		skill(join(dir, "bad"), "name: [unclosed\n  - x: : :");
		const { skills } = loadSkillsFromDir({ dir, source: "user" });
		expect(skills).toEqual([]);
	});
});
