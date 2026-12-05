/**
 * System prompt construction and project context loading
 */

import { getSystemMessageText, SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from "@nycode/ai";
import * as Diff from "diff";
import { getDocsPath, getExamplesPath, getReadmePath } from "../../config.ts";
import { withBuiltinInstructions } from "./builtin-instructions.ts";
import { formatSkillsForPrompt, type Skill } from "./skills.ts";

export { SYSTEM_PROMPT_DYNAMIC_BOUNDARY };

export interface BuildSystemPromptOptions {
	/** Custom system prompt (replaces the default prefix). */
	customPrompt?: string;
	/** Exact full prompt replacement set by a before_agent_start handler. */
	forceSystemPrompt?: string;
	/** Tools to include in prompt. Default: [read, bash, edit, write]. */
	selectedTools?: string[];
	/**
	 * Selected tools whose declarations requests leave out (`prepareLoadout` hidden declarations).
	 * They are reachable only through another tool, so the tool list and rules leave them out too.
	 */
	hiddenTools?: string[];
	/** Optional one-line tool snippets keyed by tool name. */
	toolSnippets?: Record<string, string>;
	/** Guideline bullets contributed by each tool, keyed by tool name. */
	toolGuidelines?: Record<string, string[]>;
	/** Additional guideline bullets appended to the default system prompt rules. */
	promptGuidelines?: string[];
	/** Text appended from user configuration before project context, skills, and cwd. */
	appendSystemPrompt?: string;
	/** Additional XML-wrapped prompt sections keyed by tag name. */
	sections?: Record<string, string>;
	/** Working directory. */
	cwd: string;
	/** Pre-loaded context files. */
	contextFiles?: Array<{ path: string; content: string }>;
	/** Pre-loaded skills. */
	skills?: Skill[];
	/**
	 * When true, emit `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` between static and dynamic sections
	 * so providers such as Anthropic can place independent prompt-cache breakpoints.
	 */
	includeDynamicBoundary?: boolean;
	/**
	 * When true, omit dynamic sections (`addendum`, `project_context`, `skills`, `cwd`, custom
	 * `sections`) from the system prompt so they can be sent via `buildDynamicPromptSections()`.
	 */
	excludeDynamicSections?: boolean;
	/** Optional character budget for `<available_skills>` listing. */
	skillBudgetChars?: number;
	/** Optional per-skill listing overrides (`off`, `user-invocable-only`, `name-only`, `on`). */
	skillOverrides?: Record<string, string>;
}

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
};

/**
 * Ordered system prompt sections, keyed by name. `preamble` is untagged text; every other
 * section is wrapped in a tag of the same name so the model can match later updates to it.
 * These become `SystemMessage.sections` in the transcript.
 */
export type SystemPromptSections = Record<string, string>;

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;
/** Normalize prompt input into the mutable, collection-complete shape exposed to extensions. */
export function normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions {
	// The result is a public contract type (ADR-0037): optional keys are absent, never `undefined`.
	return {
		...(input.customPrompt === undefined ? {} : { customPrompt: input.customPrompt }),
		...(input.forceSystemPrompt === undefined ? {} : { forceSystemPrompt: input.forceSystemPrompt }),
		selectedTools: [...(input.selectedTools ?? ["read", "bash", "edit", "write"])],
		hiddenTools: [...(input.hiddenTools ?? [])],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		toolGuidelines: Object.fromEntries(
			Object.entries(input.toolGuidelines ?? {}).map(([name, guidelines]) => [name, [...guidelines]]),
		),
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
		skills: (input.skills ?? []).map((skill) => ({ ...skill })),
		...(input.includeDynamicBoundary === undefined ? {} : { includeDynamicBoundary: input.includeDynamicBoundary }),
		...(input.excludeDynamicSections === undefined ? {} : { excludeDynamicSections: input.excludeDynamicSections }),
		skillBudgetChars: input.skillBudgetChars,
		skillOverrides: input.skillOverrides ? { ...input.skillOverrides } : undefined,
	};
}

function splitComparablePromptBlocks(content: string): string[] {
	return content
		.replace(/\r\n/g, "\n")
		.trim()
		.split(/\n{2,}/)
		.map((block) => block.trim())
		.filter((block) => block.length > 0);
}

/**
 * Drop earlier (less-specific / ancestor) context files whose normalized paragraph blocks are
 * 100% contained verbatim in a later (more-specific / closer-to-cwd) context file.
 */
export function dedupeContainedContextFiles<T extends { path: string; content: string }>(contextFiles: T[]): T[] {
	if (contextFiles.length <= 1) return contextFiles;
	const entries = contextFiles.map((file) => {
		const blocks = splitComparablePromptBlocks(file.content);
		return { file, blocks, set: new Set(blocks) };
	});
	return entries
		.filter((current, index) =>
			entries.slice(index + 1).every((later) => {
				if (current.blocks.length === 0) return later.blocks.length !== 0;
				return !current.blocks.every((block) => later.set.has(block));
			}),
		)
		.map((entry) => entry.file);
}

function renderProjectContext(contextFiles: Array<{ path: string; content: string }>): string {
	return [
		"Project-specific instructions and guidelines:",
		...contextFiles.map(
			({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
}

function buildRules(
	selectedTools: string[],
	toolGuidelines: Record<string, string[]>,
	promptGuidelines: string[],
): string {
	const rules: string[] = [];
	const seen = new Set<string>();
	const addRule = (rule: string): void => {
		const normalized = rule.trim();
		if (!normalized || seen.has(normalized)) return;
		seen.add(normalized);
		rules.push(normalized);
	};

	const hasBash = selectedTools.includes("bash");
	const hasPowerShell = selectedTools.includes("powershell");
	const hasGrep = selectedTools.includes("grep");
	const hasFind = selectedTools.includes("find");
	const hasLs = selectedTools.includes("ls");

	if ((hasBash || hasPowerShell) && !hasGrep && !hasFind && !hasLs) {
		if (hasBash && hasPowerShell) {
			addRule("Use bash or PowerShell for file operations like listing, searching, and finding files");
		} else if (hasPowerShell) {
			addRule("Use PowerShell for file operations like listing, searching, and finding files");
		} else {
			addRule("Use bash for file operations like ls, rg, find");
		}
	}

	for (const name of selectedTools) {
		for (const rule of toolGuidelines[name] ?? []) addRule(rule);
	}
	for (const rule of promptGuidelines) addRule(rule);
	// Scope rule lives here, not in the contract: this prompt applies even when the contract is off (waste study, arXiv 2608.01347).
	addRule(
		"Keep to the scope of the request: make the smallest sufficient change and stop once its acceptance criteria are met",
	);
	addRule(
		"When the task is ambiguous, read the repository's requirements and instructions before deciding what to build",
	);
	addRule("Be concise in your responses");
	addRule("Show file paths clearly when working with files");
	return rules.map((rule) => `- ${rule}`).join("\n");
}

function collectDynamicSections(options: NormalizedBuildSystemPromptOptions): Record<string, string> {
	const {
		selectedTools,
		hiddenTools,
		appendSystemPrompt,
		sections: customSections,
		cwd,
		contextFiles,
		skills,
		skillBudgetChars,
		skillOverrides,
	} = options;
	const declaredTools = selectedTools.filter((name) => !hiddenTools.includes(name));
	const dynamicSections: Record<string, string> = {};

	if (appendSystemPrompt) dynamicSections.addendum = appendSystemPrompt;
	// nycode: K7 built-in contract as the lowest-precedence context file, before the global and project AGENTS.md
	const projectContext = withBuiltinInstructions(dedupeContainedContextFiles(contextFiles));
	if (projectContext.length > 0) dynamicSections.project_context = renderProjectContext(projectContext);
	// A hidden reader is still reachable through another tool, so skills stay but the hint names no tool.
	const readers = ["read", "bash"] as const;
	const skillFileReadTool =
		readers.find((tool) => declaredTools.includes(tool)) ??
		(readers.some((tool) => selectedTools.includes(tool)) ? "indirect" : undefined);
	if (skillFileReadTool && skills.length > 0) {
		const formatOpts =
			skillBudgetChars !== undefined || skillOverrides !== undefined
				? {
						...(skillBudgetChars !== undefined ? { budgetChars: skillBudgetChars } : {}),
						...(skillOverrides !== undefined ? { skillOverrides } : {}),
					}
				: undefined;
		const skillsPrompt = formatSkillsForPrompt(skills, skillFileReadTool, formatOpts).trim();
		if (skillsPrompt) dynamicSections.skills = skillsPrompt;
	}
	if (cwd) dynamicSections.cwd = cwd.replace(/\\/g, "/");
	for (const [name, content] of Object.entries(customSections)) {
		if (content) dynamicSections[name] = content;
	}
	return dynamicSections;
}

function validateCustomSections(customSections: Record<string, string>): void {
	for (const name of Object.keys(customSections)) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || name === "preamble" || name === "dynamic_boundary") {
			throw new Error(`Invalid system prompt section name: ${name}`);
		}
	}
}

/**
 * Format the dynamic prompt sections (`addendum`, `project_context`, `skills`, `cwd`, custom
 * `sections`) as a `<system-reminder>` block suitable for prepending to the first user turn
 * when `excludeDynamicSections: true` is used.
 */
export function buildDynamicPromptSections(input: BuildSystemPromptOptions): string | undefined {
	const options = normalizeBuildSystemPromptOptions(input);
	validateCustomSections(options.sections);
	const dynamicSections = collectDynamicSections(options);
	const rendered = Object.entries(dynamicSections).map(([name, content]) => `<${name}>\n${content}\n</${name}>`);
	if (rendered.length === 0) return undefined;
	return `<system-reminder>\n${rendered.join("\n\n")}\n</system-reminder>`;
}

/** Build the ordered, independently replaceable sections of the structured system prompt. */
export function buildSystemPromptSections(input: BuildSystemPromptOptions): SystemPromptSections {
	const options = normalizeBuildSystemPromptOptions(input);
	const {
		customPrompt,
		selectedTools,
		hiddenTools,
		toolSnippets,
		toolGuidelines,
		promptGuidelines,
		sections: customSections,
		includeDynamicBoundary,
		excludeDynamicSections,
	} = options;

	validateCustomSections(customSections);

	const declaredTools = selectedTools.filter((name) => !hiddenTools.includes(name));
	const staticSections: Record<string, string> = {};
	let preamble: string;
	if (customPrompt) {
		preamble = customPrompt;
	} else {
		preamble =
			"You are a coding assistant running inside Nycode, a coding agent harness. Help users inspect files, run commands, and modify code.";
		const visibleTools = declaredTools.filter((name) => !!toolSnippets[name]);
		const tools =
			visibleTools.length > 0 ? visibleTools.map((name) => `- ${name}: ${toolSnippets[name]}`).join("\n") : "(none)";
		staticSections.tools = `${tools}\n\nAdditional tools may be available.`;
		staticSections.rules = buildRules(declaredTools, toolGuidelines, promptGuidelines);
		staticSections.docs = `Nycode documentation (read only when the user asks about the harness itself, its SDK, extensions, themes, skills, or TUI):
- Main documentation: ${getReadmePath()}
- Additional docs: ${getDocsPath()}
- Examples: ${getExamplesPath()} (extensions, custom tools, SDK)
- When reading Nycode docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory
- When asked about: extensions (docs/extensions.md, examples/extensions/), themes (docs/themes.md), skills (docs/skills.md), prompt templates (docs/prompt-templates.md), TUI components (docs/tui.md), keybindings (docs/keybindings.md), SDK integrations (docs/sdk.md), custom providers (docs/custom-provider.md), adding models (docs/models.md), packages (docs/packages.md), environment variables (docs/environment-variables.md), MCP servers (docs/mcp.md), codemode scripts and non-LLM models such as classifiers and image models (docs/codemode.md)
- Before implementing harness changes, read the relevant docs and examples in full, following related cross-references.`;
	}

	const sections: SystemPromptSections = { preamble };
	for (const [name, content] of Object.entries(staticSections)) {
		sections[name] = `<${name}>\n${content}\n</${name}>`;
	}

	if (!excludeDynamicSections) {
		const dynamicSections = collectDynamicSections(options);
		const dynamicEntries = Object.entries(dynamicSections);
		if (includeDynamicBoundary === true && dynamicEntries.length > 0) {
			sections.dynamic_boundary = SYSTEM_PROMPT_DYNAMIC_BOUNDARY;
		}
		for (const [name, content] of dynamicEntries) {
			sections[name] = `<${name}>\n${content}\n</${name}>`;
		}
	}

	return sections;
}

/**
 * The complete prompt state for `input`. A forced prompt is opaque and lives in `content`
 * with no sections; otherwise `content` is empty and the structured sections carry the prompt.
 */
export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined) return { content: input.forceSystemPrompt };
	return { content: "", sections: buildSystemPromptSections(input) };
}

/** Build the system prompt text, rendered exactly as the transcript's system message replays it. */
export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	return getSystemMessageText({ role: "system", ...buildSystemPromptState(input), timestamp: 0 });
}

/**
 * Diff the sections the model currently has (replayed from the transcript, so never null)
 * against the desired ones. Returns a `SystemMessage.sections` patch, or undefined when
 * nothing changed.
 */
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}

// Mirrors renderProjectContext: a block ends at its closing tag followed by the next block or the section's closing tag.
const PROJECT_FILE_BLOCK =
	/<project_instructions path="([^"]*)">\n([\s\S]*?)\n<\/project_instructions>(?=\n\n<project_instructions path="|\n<\/project_context>$)/g;

/** The context files of a built `project_context` section, or undefined when the text is not exactly that. */
function parseProjectContext(section: string): Array<{ path: string; content: string }> | undefined {
	const files = [...section.matchAll(PROJECT_FILE_BLOCK)].map(([, path = "", content = ""]) => ({ path, content }));
	// The round trip guards against text the pattern only partly understood: a note must never hide a change.
	return files.length > 0 && `<project_context>\n${renderProjectContext(files)}\n</project_context>` === section
		? files
		: undefined;
}

function renderUnifiedHunks(path: string, before: string, after: string): string {
	return Diff.structuredPatch(path, path, before, after, "", "", { context: 3 })
		.hunks.map(
			(hunk) =>
				`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join("\n")}`,
		)
		.join("\n");
}

/**
 * A note telling the model what changed in the project context files, file by file, for `SystemMessage.sectionUpdates`.
 * Each changed file gets the unified diff, or its new text when the diff is not smaller. Returns undefined when the
 * note would not be smaller than the full new section (the caller then sends the section as usual) or when either
 * text is not a rendered project context.
 */
export function buildProjectContextUpdate(previous: string | null | undefined, current: string): string | undefined {
	if (!previous) return undefined;
	const before = parseProjectContext(previous);
	const after = parseProjectContext(current);
	if (!before || !after) return undefined;
	const beforeByPath = new Map(before.map((file) => [file.path, file.content]));
	const notes: string[] = [];
	for (const { path, content } of after) {
		const old = beforeByPath.get(path);
		if (old === undefined) notes.push(`New instructions from ${path}:\n${content}`);
		else if (old !== content) {
			const patch = renderUnifiedHunks(path, old, content);
			notes.push(
				patch.length < content.length
					? `The instructions from ${path} changed. Here's the diff:\n${patch}`
					: `The instructions from ${path} changed. Here is the new text:\n${content}`,
			);
		}
	}
	const afterPaths = new Set(after.map((file) => file.path));
	for (const { path } of before) {
		if (!afterPaths.has(path)) notes.push(`The instructions from ${path} were removed.`);
	}
	const note = notes.join("\n\n");
	return note.length > 0 && note.length < current.length ? note : undefined;
}

/**
 * `SystemMessage.sectionUpdates` for a section patch from {@link diffSystemPromptSections}: today only
 * `project_context` has a note. Undefined when no note saves tokens.
 */
export function buildSectionUpdates(
	previous: Record<string, string | null>,
	patch: Record<string, string | null>,
): Record<string, string> | undefined {
	const next = patch.project_context;
	const note = next ? buildProjectContextUpdate(previous.project_context, next) : undefined;
	return note === undefined ? undefined : { project_context: note };
}
