import type { FormatSkillsOptions, Skill } from "./skills.ts";

const SKILL_BUDGET_CAP_CHARS = 8000;
const SKILL_DEFAULT_BUDGET_FRACTION = 0.01;
const SKILL_DEFAULT_MAX_DESC_CHARS = 1536;
const SKILL_OVER_BUDGET_DESC_CHARS = 250;

function truncateDesc(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	if (maxChars <= 1) return text.slice(0, maxChars);
	return `${text.slice(0, maxChars - 1)}…`;
}

function renderSkillEntry(skill: Skill, descText: string | undefined, includeLocation: boolean): string {
	const parts = ["  <skill>", `    <name>${escapeXml(skill.name)}</name>`];
	if (descText !== undefined) {
		parts.push(`    <description>${escapeXml(descText)}</description>`);
	}
	if (includeLocation) {
		parts.push(`    <location>${escapeXml(skill.filePath)}</location>`);
	}
	parts.push("  </skill>");
	return parts.join("\n");
}

/**
 * Format skills for inclusion in a system prompt.
 * Uses XML format per Agent Skills standard.
 * See: https://agentskills.io/integrate-skills
 *
 * Skills with disableModelInvocation=true (or skillOverrides "off" / "user-invocable-only")
 * are excluded from the prompt (they can only be invoked explicitly via /skill:name commands).
 *
 * `fileReadToolOrOptions` names the tool that loads skill files (`read` | `bash` | `indirect` | `skill`)
 * or provides structured formatting/budget options. Always preserves the
 * `The following skills provide...<available_skills>...</available_skills>` structure expected by `headless-lean`.
 */
export function formatSkillsForPrompt(
	skills: Skill[],
	fileReadToolOrOptions: "read" | "bash" | "indirect" | "skill" | FormatSkillsOptions = "read",
	extraOptions?: FormatSkillsOptions,
): string {
	const opts: FormatSkillsOptions =
		typeof fileReadToolOrOptions === "string"
			? { ...extraOptions, fileReadTool: extraOptions?.fileReadTool ?? fileReadToolOrOptions }
			: { ...fileReadToolOrOptions, ...extraOptions };
	const fileReadTool = opts.fileReadTool ?? (opts.useSkillTool ? "skill" : "read");
	const useSkillTool = opts.useSkillTool === true || fileReadTool === "skill";
	const overrides = opts.skillOverrides ?? {};
	const activatedPaths = opts.activatedPathsSkills;

	const visibleSkills = skills.filter((s) => {
		if (s.disableModelInvocation) return false;
		const override = overrides[s.name];
		if (override === "off" || override === "user-invocable-only") return false;
		if (s.paths && s.paths.length > 0 && !activatedPaths?.has(s.name)) return false;
		return true;
	});

	if (visibleSkills.length === 0) {
		return "";
	}

	const headerLines = [
		"\n\nThe following skills provide specialized instructions for specific tasks.",
		useSkillTool
			? 'Use the skill tool (skill({ skill: "<name>", args?: "..." })) to invoke a skill when the task matches its description.'
			: fileReadTool === "read"
				? "Use the read tool to load a skill's file when the task matches its description."
				: fileReadTool === "bash"
					? "Use bash to load a skill's file when the task matches its description."
					: "Load a skill's file when the task matches its description.",
		...(useSkillTool
			? []
			: [
					"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
				]),
		"",
		"<available_skills>",
	];
	const header = headerLines.join("\n");
	const footer = "\n</available_skills>";
	const includeLocation = !useSkillTool;
	const maxDescChars = opts.maxDescChars ?? opts.maxDescriptionChars ?? SKILL_DEFAULT_MAX_DESC_CHARS;

	const combinedDesc = (skill: Skill, cap: number): string | undefined => {
		if (overrides[skill.name] === "name-only") return undefined;
		const full = skill.whenToUse ? `${skill.description} ${skill.whenToUse}` : skill.description;
		return truncateDesc(full, cap);
	};

	if (opts.budgetChars !== undefined) {
		const budget = opts.budgetChars;
		const entries = visibleSkills.map((skill) => {
			const desc = combinedDesc(skill, maxDescChars);
			return {
				skill,
				nameOnly: desc === undefined,
				rendered: renderSkillEntry(skill, desc, includeLocation),
			};
		});
		const joinAll = (blocks: string[], omitted = 0): string => {
			const body =
				omitted > 0
					? [...blocks, `  <!-- ${omitted} more skills omitted due to budget -->`].join("\n")
					: blocks.join("\n");
			return `${header}\n${body}${footer}`;
		};

		let rendered = joinAll(entries.map((e) => e.rendered));
		if (rendered.length <= budget) return rendered;

		// Degrade descriptions from the tail to name+location first so every skill remains discoverable.
		for (let i = entries.length - 1; i >= 0 && rendered.length > budget; i--) {
			if (entries[i].nameOnly) continue;
			entries[i].nameOnly = true;
			entries[i].rendered = renderSkillEntry(entries[i].skill, undefined, includeLocation);
			rendered = joinAll(entries.map((e) => e.rendered));
		}

		// If even name-only entries exceed the budget, drop trailing entries with a count comment.
		let omitted = 0;
		while (entries.length > 1 && rendered.length > budget) {
			entries.pop();
			omitted++;
			rendered = joinAll(
				entries.map((e) => e.rendered),
				omitted,
			);
		}

		return rendered;
	}

	const budgetFraction = opts.budgetFraction ?? SKILL_DEFAULT_BUDGET_FRACTION;
	const budgetChars =
		opts.contextWindowTokens && opts.contextWindowTokens > 0
			? Math.min(Math.floor(opts.contextWindowTokens * budgetFraction), SKILL_BUDGET_CAP_CHARS)
			: SKILL_BUDGET_CAP_CHARS;

	// The budget covers names and descriptions. A location is never dropped: without it the model could not
	// open the skill with a file reader.
	const sizeOf = (skill: Skill, desc: string | undefined) => renderSkillEntry(skill, desc, false).length + 1;
	const describeAll = (cap: number) => visibleSkills.map((skill) => ({ skill, desc: combinedDesc(skill, cap) }));
	const totalOf = (list: Array<{ skill: Skill; desc: string | undefined }>) =>
		header.length + footer.length + list.reduce((sum, entry) => sum + sizeOf(entry.skill, entry.desc), 0);

	let entries = describeAll(maxDescChars);
	let total = totalOf(entries);
	if (total > budgetChars) {
		entries = describeAll(Math.min(maxDescChars, SKILL_OVER_BUDGET_DESC_CHARS));
		total = totalOf(entries);
	}
	// Drop trailing descriptions so every visible skill name stays listed.
	for (const entry of entries.toReversed()) {
		if (total <= budgetChars) break;
		total -= sizeOf(entry.skill, entry.desc) - sizeOf(entry.skill, undefined);
		entry.desc = undefined;
	}
	const body = entries.map((entry) => renderSkillEntry(entry.skill, entry.desc, includeLocation)).join("\n");

	return `${header}\n${body}${footer}`;
}

function escapeXml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}
