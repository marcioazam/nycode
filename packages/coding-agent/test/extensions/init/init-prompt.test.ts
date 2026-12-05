import { describe, expect, test } from "vitest";
import { buildInitPrompt } from "../../../src/extensions/init/index.ts";

describe("buildInitPrompt", () => {
	test("asks for commands and conventions, not a repository overview", () => {
		const prompt = buildInitPrompt();

		expect(prompt).toContain("Build, lint, and test commands");
		expect(prompt).toContain("Code conventions");
		expect(prompt).toContain("Link existing documentation");
		expect(prompt).toContain("source of truth");
		expect(prompt).not.toContain("Architecture notes");
		expect(prompt).not.toContain("Project layout");
	});

	test("includes focus area only when non-empty and detects Windsurf/Cline rules", () => {
		expect(buildInitPrompt({ focus: "  " })).not.toContain("Focus area");
		expect(buildInitPrompt({ focus: "database migrations" })).toContain(
			"Focus area requested by the user: database migrations",
		);
		const withRules = buildInitPrompt({ windsurfRules: true, clineRules: true, existingContextFile: "AGENTS.md" });
		expect(withRules).toContain("Windsurf rules exist");
		expect(withRules).toContain("Cline rules exist");
		expect(withRules).toContain("removing or replacing stale");
	});
});
