import { afterEach, describe, expect, it, vi } from "vitest";
import { formatSkillsForPrompt, type Skill } from "../../../src/core/prompts/skills.ts";
import { capContextFile } from "../../../src/core/resources/resource-loader/context-files.ts";

// Audit 16: opt-in caps on AGENTS.md size and on the skills catalog.
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

const skill = (n: number, description: string): Skill =>
	({ name: `s${n}`, description, filePath: `/skills/s${n}/SKILL.md`, disableModelInvocation: false }) as Skill;

describe("context budget", () => {
	it("leaves context files and the catalog untouched by default", () => {
		const big = "x".repeat(40_000);
		expect(capContextFile(big, "AGENTS.md")).toBe(big);
		const catalog = formatSkillsForPrompt(Array.from({ length: 20 }, (_, n) => skill(n, "d".repeat(900))));
		expect(catalog.match(/<description>/g)).toHaveLength(20);
	});

	it("caps a context file at 32 KiB on a character boundary under NYCODE_CONTEXT_BUDGET=1", () => {
		vi.stubEnv("NYCODE_CONTEXT_BUDGET", "1");
		vi.spyOn(console, "error").mockImplementation(() => {});
		const capped = capContextFile("é".repeat(20_000), "AGENTS.md");
		expect(capped).toContain("[truncated: AGENTS.md is over 32768 bytes]");
		expect(capped).not.toContain("\uFFFD");
		expect(capContextFile("small", "AGENTS.md")).toBe("small");
	});

	// Merge of the Claude Code audit (finding 26): the catalog budget (1% of the window, capped at 8,000 characters)
	// is always on and shortens descriptions before dropping them, so NYCODE_CONTEXT_BUDGET no longer changes it.
	it("keeps every skill's name but keeps the catalog within its budget", () => {
		vi.stubEnv("NYCODE_CONTEXT_BUDGET", "1");
		const catalog = formatSkillsForPrompt(Array.from({ length: 20 }, (_, n) => skill(n, "d".repeat(2000))));
		expect(catalog.match(/<name>/g)).toHaveLength(20);
		expect(catalog.length).toBeLessThanOrEqual(8_001);
		expect(catalog).not.toContain("d".repeat(1025));
	});
});
