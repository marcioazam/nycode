// Port of ponytail hooks/ponytail-instructions.js (DietrichGebert/ponytail v5.3.3, MIT, see LICENSE): the rules text
// for a level, cut from the embedded skills/ponytail/SKILL.md. The v5 comment marker is `shortcut:`; the `ponytail:`
// marker of v4 code stays readable by the debt, review and audit skills, which accept both.

import * as fs from "node:fs";
import * as path from "node:path";
import { getBuiltinResourcesRoot } from "../../core/resources/builtin-resources.ts";
import { DEFAULT_MODE, normalizeMode, normalizePersistedMode } from "./config.ts";

/** Drops the frontmatter, and the intensity-table rows and worked examples of the other levels. A bullet whose label
 * is not a level name ("No unrequested abstractions: ...") is a rule and stays. */
export function filterSkillBodyForMode(body: unknown, mode: unknown): string {
	const effectiveMode = normalizeMode(mode) ?? DEFAULT_MODE;
	return String(body ?? "")
		.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)\s*/, "") // a block between `---` lines (U02-EXT39-005)
		.split(/\r?\n/)
		.filter((line) => {
			const table = /^\|\s*\*\*(.+?)\*\*\s*\|/.exec(line);
			const tableMode = table ? normalizeMode(table[1]?.trim()) : null;
			if (tableMode) return tableMode === effectiveMode;
			// A quoted value marks a worked example (`- lite: "..."`); `- Full: text` is prose and survives.
			const example = /^-\s*([^:]+):\s*"/.exec(line);
			const exampleMode = example ? normalizeMode(example[1]?.trim()) : null;
			return exampleMode ? exampleMode === effectiveMode : true;
		})
		.join("\n");
}

/** The short rules used when the embedded SKILL.md cannot be read: the body of the skill without its level table. */
export function getFallbackInstructions(mode: string): string {
	return `PONYTAIL MODE ACTIVE — level: ${mode}

Switch level: \`/ponytail lite|full|ultra\`. Off: "stop ponytail" or "normal mode".

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

## Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

## The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: \`shortcut: <the limit>, <when to upgrade>\`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.`;
}

/** Concise single-turn coding rules for headless runs (no slash commands, no interactive choices). */
export const HEADLESS_COMPACT_INSTRUCTIONS = `PONYTAIL MODE ACTIVE — level: compact

Solve the task with the smallest complete change. No unrequested features, abstractions, wrappers, options, or boilerplate.

Before editing: read the task and the code it touches, trace every caller, test, fixture, config, and export affected, and reuse existing helpers, conventions, and installed dependencies.

When editing: fix root causes once in shared code; preserve validation at trust boundaries, error handling, and security; prefer the option that handles edge cases cleanly.

Before finishing: verify non-trivial logic with a focused test or self-check, and note any residual risk or unchecked item in one line.`;

/** The text injected into the system prompt for `mode`. */
export function getPonytailInstructions(mode: unknown, skillPath = defaultSkillPath()): string {
	const configured = normalizePersistedMode(mode) ?? DEFAULT_MODE;
	if (configured === "compact") {
		return HEADLESS_COMPACT_INSTRUCTIONS;
	}
	if (configured === "review") {
		return `PONYTAIL MODE ACTIVE — level: review. Behavior defined by /ponytail-review skill.`;
	}
	const level = normalizeMode(configured) ?? DEFAULT_MODE;
	try {
		return `PONYTAIL MODE ACTIVE — level: ${level}\n\n${filterSkillBodyForMode(fs.readFileSync(skillPath, "utf8"), level)}`;
	} catch {
		return getFallbackInstructions(level);
	}
}

const defaultSkillPath = (): string => path.join(getBuiltinResourcesRoot(), "skills", "ponytail", "SKILL.md");
