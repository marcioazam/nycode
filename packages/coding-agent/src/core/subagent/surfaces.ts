// Declared write scope of a delegated task and what the harness saw it change (experimental.subagentV2). A brief with a
// `## Allowed edit surfaces` section (one glob per `-` line) confines the child's edit/write calls to those paths; a
// call outside is refused with the list. After the run, the harness reports the files git shows changed: "verified",
// next to the child's own report ("attested"), so a parallel writer straying into a shared file is visible.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { Minimatch } from "minimatch";
import { readOnlyGitEnv } from "../../git/hardened-git.ts";
import { gitCommand } from "../../management-http/tools-manager.ts";

export const EDIT_SURFACES_ENV = "NYCODE_SUBAGENT_EDIT_SURFACES";
const EDIT_TOOLS = new Set(["edit", "write", "edit_lines"]);

/** The globs under `## Allowed edit surfaces` in a brief, or undefined when it declares none. */
export function parseEditSurfaces(task: string): string[] | undefined {
	const at = /^#{2,3}\s+Allowed edit surfaces\s*$/im.exec(task);
	if (!at) return undefined;
	const rest = task.slice(at.index + at[0].length).split("\n");
	const globs: string[] = [];
	for (const line of rest) {
		if (/^#{1,6}\s/.test(line)) break;
		const item = /^\s*[-*]\s+`?([^`\s]+)`?/.exec(line)?.[1];
		if (item) globs.push(item);
	}
	return globs.length > 0 ? globs : undefined;
}

/** The env entry carrying the surfaces to the child. */
export function surfacesEnv(globs: readonly string[] | undefined): Record<string, string> {
	return globs ? { [EDIT_SURFACES_ENV]: JSON.stringify(globs) } : {};
}

/** The surfaces a spawn runs under: a process already confined passes its own down (a brief never widens them). */
export function childSurfaces(
	brief: string,
	env: Record<string, string | undefined> = process.env,
): string[] | undefined {
	return editSurfaces(env) ?? parseEditSurfaces(brief);
}

/** The surfaces this child runs under (env is the parent's choice: checked, not trusted), or undefined. */
export function editSurfaces(env: Record<string, string | undefined> = process.env): string[] | undefined {
	const raw = env[EDIT_SURFACES_ENV];
	if (!raw) return undefined;
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((g): g is string => typeof g === "string") : undefined;
	} catch {
		return undefined;
	}
}

/** The refusal for an edit/write outside the surfaces, or undefined when the call may run. */
export function surfaceRefusal(
	toolName: string,
	inputPath: unknown,
	cwd: string,
	globs: readonly string[] | undefined,
): string | undefined {
	if (!globs || !EDIT_TOOLS.has(toolName) || typeof inputPath !== "string") return undefined;
	const rel = path.relative(cwd, path.resolve(cwd, inputPath)).split(path.sep).join("/");
	if (matchesSurface(rel, globs)) return undefined;
	return `${rel} is outside this task's allowed edit surfaces (${globs.join(", ")}). Report the needed change to the parent instead of making it.`;
}

/** Files git reports changed under `cwd` (empty outside a repository): the before/after snapshot of a run. */
export function changedFiles(cwd: string): Set<string> {
	try {
		const out = execFileSync(gitCommand(), ["status", "--porcelain", "-z", "--untracked-files=all"], {
			cwd,
			env: readOnlyGitEnv(process.env),
			encoding: "utf8",
			timeout: 5000,
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		});
		const records = out.split("\0");
		const files = new Set<string>();
		for (let i = 0; i < records.length; i++) {
			const record = records[i];
			if (!record || record.length <= 3) continue;
			const x = record[0];
			const y = record[1];
			files.add(record.slice(3));
			// Rename/copy porcelain-z entries are followed by a second NUL record containing the original path.
			if (x === "R" || y === "R" || x === "C" || y === "C") {
				i += 1;
			}
		}
		return files;
	} catch {
		return new Set();
	}
}

/** The "verified" note for files changed during the run, naming those outside the declared surfaces. */
export function verifiedChangesLine(
	before: ReadonlySet<string>,
	after: ReadonlySet<string>,
	globs?: readonly string[],
): string | undefined {
	const changed = [...after].filter((f) => !before.has(f)).sort();
	if (changed.length === 0) return undefined;
	const outside = globs ? changed.filter((f) => !matchesSurface(f, globs)) : [];
	return `[harness verified] files changed during this run (git status; parallel lanes in the same tree may overlap): ${changed.join(", ")}${outside.length ? `\n[harness verified] outside the allowed edit surfaces: ${outside.join(", ")}` : ""}`;
}

const matchesSurface = (rel: string, globs: readonly string[]): boolean => {
	if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return false;
	return globs.some((g) => new Minimatch(g, { dot: true, matchBase: !g.includes("/") }).match(rel));
};
