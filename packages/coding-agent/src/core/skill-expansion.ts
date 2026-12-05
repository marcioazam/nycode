import { readFileSync } from "node:fs";
import { stripFrontmatter } from "../text/frontmatter.ts";
import type { Skill } from "./prompts/skills.ts";

/** A `/skill:<name>` token at the start of the text or after whitespace; the boundary is part of the match. */
const SKILL_TOKEN = /(^|\s)\/skill:(\S+)/g;

/**
 * Expand every valid, user-invocable `/skill:<name>` token (any position, in order, each skill once) into its
 * `<skill>` block. The blocks come first, then the remaining text with the expanded tokens removed. Unknown or
 * non-invocable names and unreadable skills stay as typed (an unreadable one is reported through `onError`).
 */
export function expandSkillTokens(
	text: string,
	skills: readonly Skill[],
	onError: (skillPath: string, message: string) => void,
): string {
	const blocks = new Map<string, string>();
	const remaining = text.replace(SKILL_TOKEN, (token, _boundary: string, name: string) => {
		if (blocks.has(name)) return "";
		const skill = skills.find((s) => s.name === name);
		if (!skill || skill.userInvocable === false) return token;
		try {
			const body = stripFrontmatter(readFileSync(skill.filePath, "utf-8")).trim();
			blocks.set(
				name,
				`<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`,
			);
			return "";
		} catch (err) {
			onError(skill.filePath, err instanceof Error ? err.message : String(err));
			return token;
		}
	});
	if (blocks.size === 0) return text;
	const rest = remaining.trim();
	return rest ? `${[...blocks.values()].join("\n\n")}\n\n${rest}` : [...blocks.values()].join("\n\n");
}
