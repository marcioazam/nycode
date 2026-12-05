import { describe, expect, test } from "vitest";
import type { Skill } from "../../../src/core/prompts/skills.ts";
import {
	buildDynamicPromptSections,
	buildSystemPrompt,
	buildSystemPromptSections,
	SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
} from "../../../src/core/prompts/system-prompt.ts";
import { createSyntheticSourceInfo } from "../../../src/core/resources/source-info.ts";

const testSkill: Skill = {
	name: "test-skill",
	description: "A test skill.",
	filePath: "/skills/test-skill/SKILL.md",
	baseDir: "/skills/test-skill",
	sourceInfo: createSyntheticSourceInfo("/skills/test-skill/SKILL.md", { source: "test" }),
	disableModelInvocation: false,
};

describe("buildSystemPrompt", () => {
	describe("empty tools", () => {
		test("shows (none) for empty tools list", () => {
			const prompt = buildSystemPrompt({
				selectedTools: [],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("<tools>\n(none)\n");
		});

		test("shows file paths guideline even with no tools", () => {
			const prompt = buildSystemPrompt({
				selectedTools: [],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("Show file paths clearly");
		});
	});

	describe("scope guideline", () => {
		test("states the scope and ambiguity rules even with no tools", () => {
			const prompt = buildSystemPrompt({ selectedTools: [], contextFiles: [], skills: [], cwd: process.cwd() });

			expect(prompt).toContain("smallest sufficient change and stop once its acceptance criteria are met");
			expect(prompt).toContain("read the repository's requirements and instructions");
		});
	});

	describe("prompt structure", () => {
		test("keeps the default and custom prompt prefixes exact", () => {
			const defaultPrompt = buildSystemPrompt({ cwd: "/tmp", selectedTools: [], contextFiles: [], skills: [] });
			const customPrompt = buildSystemPrompt({
				customPrompt: "You are Exact.",
				cwd: "/tmp",
				selectedTools: [],
				contextFiles: [],
				skills: [],
			});

			expect(
				defaultPrompt.startsWith("You are a coding assistant running inside Nycode, a coding agent harness."),
			).toBe(true);
			expect(customPrompt.startsWith("You are Exact.\n\n<cwd>")).toBe(true);
		});

		test("preserves an exact forced prompt without sections", () => {
			expect(buildSystemPrompt({ forceSystemPrompt: "exact", cwd: "/tmp" })).toBe("exact");
		});

		test("maps appended instructions and project context to stable sections", () => {
			const prompt = buildSystemPrompt({
				customPrompt: "You are Exact.",
				appendSystemPrompt: "Additional instructions.",
				contextFiles: [{ path: "/tmp/AGENTS.md", content: "Project instructions." }],
				selectedTools: [],
				skills: [],
				cwd: "/tmp",
			});

			expect(prompt).toContain("<addendum>\nAdditional instructions.\n</addendum>");
			expect(prompt).toContain(
				'<project_context>\nProject-specific instructions and guidelines:\n\n<project_instructions path="/tmp/AGENTS.md">',
			);
			expect(prompt).toContain("<cwd>\n/tmp\n</cwd>");
		});
	});

	describe("default tools", () => {
		test("includes all default tools when snippets are provided", () => {
			const prompt = buildSystemPrompt({
				toolSnippets: {
					read: "Read file contents",
					bash: "Execute bash commands",
					edit: "Make surgical edits",
					write: "Create or overwrite files",
				},
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- read:");
			expect(prompt).toContain("- bash:");
			expect(prompt).toContain("- edit:");
			expect(prompt).toContain("- write:");
		});

		test.each([
			[["powershell"], "Use PowerShell for file operations"],
			[["bash", "powershell"], "Use bash or PowerShell for file operations"],
		] as const)("uses shell-specific guidance for %j", (selectedTools, expected) => {
			const prompt = buildSystemPrompt({
				selectedTools: [...selectedTools],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain(expected);
		});

		test("instructs models to resolve Nycode docs and examples under absolute base paths", () => {
			const prompt = buildSystemPrompt({
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain(
				"- When reading Nycode docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory",
			);
			expect(prompt).toContain("environment variables (docs/environment-variables.md), MCP servers (docs/mcp.md)");
			expect(prompt).toContain(
				"Before implementing harness changes, read the relevant docs and examples in full, following related cross-references.",
			);
		});
	});

	describe("custom tool snippets", () => {
		test("includes custom tools in available tools section when promptSnippet is provided", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				toolSnippets: {
					dynamic_tool: "Run dynamic test behavior",
				},
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- dynamic_tool: Run dynamic test behavior");
		});

		test("omits custom tools from available tools section when promptSnippet is not provided", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).not.toContain("dynamic_tool");
		});
	});

	describe("prompt guidelines", () => {
		test("appends promptGuidelines to default guidelines", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				promptGuidelines: ["Use dynamic_tool for project summaries."],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("- Use dynamic_tool for project summaries.");
		});

		test("deduplicates and trims promptGuidelines", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["read", "dynamic_tool"],
				promptGuidelines: ["Use dynamic_tool for summaries.", "  Use dynamic_tool for summaries.  ", "   "],
				contextFiles: [],
				skills: [],
				cwd: process.cwd(),
			});

			expect(prompt.match(/- Use dynamic_tool for summaries\./g)).toHaveLength(1);
		});
	});

	describe("skills", () => {
		test.each([
			{ name: "default prompt", customPrompt: undefined },
			{ name: "custom prompt", customPrompt: "Custom system prompt" },
		])("includes skills with only bash in the $name", ({ customPrompt }) => {
			const prompt = buildSystemPrompt({
				customPrompt,
				selectedTools: ["bash"],
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

			expect(prompt).toContain("<skills>");
			expect(prompt).toContain("<available_skills>");
			expect(prompt).toContain("<name>test-skill</name>");
			expect(prompt).toContain("Use bash to load a skill's file");
			expect(prompt).toContain(
				"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
			);
		});

		test("omits skills without read or bash", () => {
			const prompt = buildSystemPrompt({
				selectedTools: ["write"],
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

			expect(prompt).not.toContain("<available_skills>");
		});
	});

	// #10343
	describe("hidden tools", () => {
		const build = (hiddenTools: string[]) =>
			buildSystemPrompt({
				selectedTools: ["read", "bash", "run"],
				hiddenTools,
				toolSnippets: { read: "Read files", bash: "Run commands", run: "Run a task" },
				toolGuidelines: { read: ["Use read for files."], run: ["Prefer run."] },
				contextFiles: [],
				skills: [testSkill],
				cwd: process.cwd(),
			});

		test("leaves hidden tools out of the tool list and rules", () => {
			const prompt = build(["read", "bash"]);

			expect(prompt).toContain("<tools>\n- run: Run a task\n");
			expect(prompt).not.toContain("- read: ");
			expect(prompt).not.toContain("Use read for files.");
			expect(prompt).not.toContain("Use bash for file operations");
			expect(prompt).toContain("- Prefer run.");
		});

		test("keeps skills without naming a hidden reader", () => {
			expect(build(["read", "bash"])).toContain("\nLoad a skill's file when the task matches its description.");
			expect(build(["read"])).toContain("Use bash to load a skill's file");
			expect(build([])).toContain("Use the read tool to load a skill's file");
		});
	});

	describe("dynamic boundary and excluded dynamic sections", () => {
		test("omits SYSTEM_PROMPT_DYNAMIC_BOUNDARY by default and emits it only when includeDynamicBoundary is true", () => {
			const baseOpts = {
				selectedTools: ["read"],
				contextFiles: [{ path: "/tmp/AGENTS.md", content: "Project rule." }],
				skills: [testSkill],
				cwd: "/tmp/work",
			};
			const withoutBoundary = buildSystemPrompt(baseOpts);
			expect(withoutBoundary).not.toContain(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);

			const withBoundary = buildSystemPrompt({ ...baseOpts, includeDynamicBoundary: true });
			const boundaryIdx = withBoundary.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
			expect(boundaryIdx).toBeGreaterThan(0);
			expect(withBoundary.indexOf("<docs>")).toBeLessThan(boundaryIdx);
			expect(withBoundary.indexOf("<project_context>")).toBeGreaterThan(boundaryIdx);
			expect(withBoundary.indexOf("<skills>")).toBeGreaterThan(boundaryIdx);
			expect(withBoundary.indexOf("<cwd>")).toBeGreaterThan(boundaryIdx);
		});

		test("omits dynamic sections when excludeDynamicSections is true and formats them via buildDynamicPromptSections", () => {
			const opts = {
				selectedTools: ["read"],
				appendSystemPrompt: "Extra user note.",
				contextFiles: [{ path: "/tmp/AGENTS.md", content: "Project rule." }],
				skills: [testSkill],
				sections: { custom_note: "Session-specific." },
				cwd: "/tmp/work",
				includeDynamicBoundary: true,
				excludeDynamicSections: true,
			};
			const sections = buildSystemPromptSections(opts);
			expect(Object.keys(sections)).toEqual(["preamble", "tools", "rules", "docs"]);

			const prompt = buildSystemPrompt(opts);
			expect(prompt).not.toContain(SYSTEM_PROMPT_DYNAMIC_BOUNDARY);
			expect(prompt).not.toContain("<addendum>");
			expect(prompt).not.toContain("<project_context>");
			expect(prompt).not.toContain("<skills>");
			expect(prompt).not.toContain("<cwd>");
			expect(prompt).not.toContain("<custom_note>");

			const reminder = buildDynamicPromptSections(opts);
			expect(reminder).toBeDefined();
			expect(reminder?.startsWith("<system-reminder>\n")).toBe(true);
			expect(reminder?.endsWith("\n</system-reminder>")).toBe(true);
			expect(reminder).toContain("<addendum>\nExtra user note.\n</addendum>");
			expect(reminder).toContain("<project_context>");
			expect(reminder).toContain("<skills>");
			expect(reminder).toContain("<cwd>\n/tmp/work\n</cwd>");
			expect(reminder).toContain("<custom_note>\nSession-specific.\n</custom_note>");
		});
	});
});
