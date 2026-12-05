import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { AGENTS_FILE_NAMES } from "../_shared/project/context-files.ts";
import { managedSettingsPath } from "../_shared/settings/managed-settings.ts";
import { claudeSettingsChain, readSettingsChain } from "../_shared/settings/settings-chain.ts";
import { stripBlockComments } from "../_shared/shell/strip-comments.ts";
import { isRecord } from "../_shared/util/values.ts";
import { expandHome, realRoots } from "./imports.ts";

/** Policy governing which repository/user instruction files (CLAUDE.md / AGENTS.md) load. */
export type InstructionFilesMode = "claude-md-or-agents-md" | "claude-md-and-agents-md" | "claude-md" | "managed-only";

export const INSTRUCTION_FILES_ENV = "NYCODE_INSTRUCTION_FILES";

const INSTRUCTION_FILES_MODES = new Set<InstructionFilesMode>([
	"claude-md-or-agents-md",
	"claude-md-and-agents-md",
	"claude-md",
	"managed-only",
]);

/** Tolerant parser for InstructionFilesMode values from env or settings. */
export function parseInstructionFilesMode(raw: unknown): InstructionFilesMode | undefined {
	if (typeof raw !== "string") return undefined;
	const normalized = raw.trim().toLowerCase() as InstructionFilesMode;
	return INSTRUCTION_FILES_MODES.has(normalized) ? normalized : undefined;
}

function readModeFromObject(obj: unknown): InstructionFilesMode | undefined {
	if (!isRecord(obj)) return undefined;
	const direct = parseInstructionFilesMode(obj.instructionFiles);
	if (direct) return direct;
	if (isRecord(obj.harness)) return parseInstructionFilesMode(obj.harness.instructionFiles);
	return undefined;
}

/** Resolve instructionFiles mode with precedence: managed-only > managed settings > env > settings chain > default. */
export function resolveInstructionFilesMode(options: {
	cwd: string;
	home: string;
	trusted: boolean;
	managed?: Record<string, unknown>;
	env?: Record<string, string | undefined>;
	flagManagedOnly?: boolean;
	nycodeSettings?: unknown;
}): InstructionFilesMode {
	if (options.flagManagedOnly) return "managed-only";
	const managedMode = readModeFromObject(options.managed);
	if (managedMode === "managed-only") return "managed-only";
	const envMode = parseInstructionFilesMode((options.env ?? process.env)[INSTRUCTION_FILES_ENV]);
	if (managedMode) return managedMode;
	if (envMode) return envMode;
	const nycodeMode = readModeFromObject(options.nycodeSettings);
	if (nycodeMode) return nycodeMode;
	let chainMode: InstructionFilesMode | undefined;
	for (const settings of readSettingsChain(claudeSettingsChain(options.cwd, options.home, options.trusted))) {
		const m = readModeFromObject(settings);
		if (m) chainMode = m;
	}
	return chainMode ?? "claude-md-or-agents-md";
}

/** SHA-256 hash of normalized instruction file body for duplicate-content suppression. */
export function contentSha256(text: string): string {
	return createHash("sha256").update(text.trim()).digest("hex");
}

/** Claude loads a context file (CLAUDE.md and friends) of up to 4 MiB in full and
 * skips a larger one. */
const CONTEXT_FILE_MAX_BYTES = 4 * 1024 * 1024;

/** One context file's content, or undefined when it is absent, unreadable, or over
 * the 4 MiB limit Claude documents. */
export function readContextFile(filePath: string): string | undefined {
	try {
		if (fs.statSync(filePath).size > CONTEXT_FILE_MAX_BYTES) return undefined;
		return fs.readFileSync(filePath, "utf-8");
	} catch {
		return undefined;
	}
}

/** Claude's env gate for loading memory files from --add-dir directories. */
const ADDITIONAL_DIRS_ENV = "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD";

/** Whether the env gate is on. Claude documents `=1`; any value that is not
 * empty/0/false/no counts, so `=true` behaves as a user would expect. */
export function additionalDirsClaudeMdEnabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = env[ADDITIONAL_DIRS_ENV]?.trim().toLowerCase();
	return value !== undefined && value !== "" && value !== "0" && value !== "false" && value !== "no";
}

/** Additional directories from the `add-dir` flag value. Nycode's getFlag is
 * single-value, so a repeated `--add-dir a --add-dir b` cannot be expressed;
 * a comma-separated value (`--add-dir a,b`) carries multiple dirs instead.
 * `~` expands to home and relative paths resolve against cwd. */
export function parseAdditionalDirs(flagValue: unknown, home: string, cwd: string): string[] {
	if (typeof flagValue !== "string") return [];
	return flagValue
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => path.resolve(cwd, expandHome(entry, home)));
}

/** The memory files loaded from one --add-dir directory when the env gate
 * is set: first non-empty AGENTS.override.md/AGENTS.md/AGENTS.MD, CLAUDE.md,
 * .claude/CLAUDE.md, .claude/rules/*.md and CLAUDE.local.md.
 * The local file is approval-gated like the session's own CLAUDE.local.md, so
 * `includeLocal` reflects that decision. Missing or unreadable files are skipped. */
export function additionalDirContextFiles(
	dir: string,
	includeLocal: boolean,
): Array<{ path: string; content: string }> {
	const files: Array<{ path: string; content: string }> = [];
	const seen = new Set<string>();
	const record = (candidate: string, content: string): void => {
		const key = realRoots([candidate])[0] ?? candidate;
		if (seen.has(key)) return;
		seen.add(key);
		files.push({ path: candidate, content });
	};
	for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD"]) {
		const candidate = path.join(dir, name);
		const content = readContextFile(candidate);
		if (content !== undefined && stripBlockComments(content).trim().length > 0) {
			record(candidate, content);
			break;
		}
	}
	const candidates = [path.join(dir, "CLAUDE.md"), path.join(dir, ".claude", "CLAUDE.md")];
	const rulesDir = path.join(dir, ".claude", "rules");
	try {
		const names = fs
			.readdirSync(rulesDir)
			.filter((name) => name.endsWith(".md"))
			// Pinned locale: the default collator follows the host locale, which
			// reorders names like ch/ci/h and makes prompt content machine-dependent.
			.sort((a, b) => a.localeCompare(b, "en"));
		candidates.push(...names.map((name) => path.join(rulesDir, name)));
	} catch {
		// no rules directory in this additional dir
	}
	if (includeLocal) candidates.push(path.join(dir, "CLAUDE.local.md"));
	for (const candidate of candidates) {
		const content = readContextFile(candidate);
		if (content !== undefined) record(candidate, content);
	}
	return files;
}

/** Path label given to the managed claudeMd settings-key block; not a file Nycode loaded. */
export const MANAGED_CLAUDE_MD_PATH = "managed-settings.json (claudeMd)";

let managedClaudeMdPathOverride: string | undefined;

/** Test seam mirroring setManagedSettingsPath: point the managed CLAUDE.md file
 * readers consult at a writable directory. */
export function setManagedClaudeMdPath(file?: string): void {
	managedClaudeMdPathOverride = file;
}

/** The managed CLAUDE.md file path: alongside managed-settings.json, in the same OS
 * directory IT deploys the enterprise policy to (managed-settings.ts owns that
 * directory per platform). Organizations ship a CLAUDE.md there to load before user
 * and project context. Overridable for tests. */
export function managedClaudeMdPath(): string {
	return managedClaudeMdPathOverride ?? path.join(path.dirname(managedSettingsPath()), "CLAUDE.md");
}

/** The managed CLAUDE.md file body, or '' when absent or unreadable. */
export function readManagedClaudeMdFile(): string {
	try {
		return fs.readFileSync(managedClaudeMdPath(), "utf-8");
	} catch {
		return "";
	}
}

/** Claude's --add-dir memory files, minus any Nycode already loaded natively (added to
 * `seenSet` here so an @import cannot pull one in twice) and any the excludes drop
 * or that strip to nothing. Each survivor is comment-stripped and tagged with its
 * additional dir, so its relative imports can resolve from there. */
export function additionalDirExtras(
	addDirs: string[],
	seenSet: Set<string>,
	excluded: (absPath: string) => boolean,
	includeLocal: boolean,
): Array<{ path: string; content: string; dir: string }> {
	const extras: Array<{ path: string; content: string; dir: string }> = [];
	for (const dir of addDirs) {
		for (const file of additionalDirContextFiles(dir, includeLocal)) {
			const [real] = realRoots([file.path]);
			const key = real ?? file.path;
			if (seenSet.has(key)) continue; // Nycode already loaded it natively
			seenSet.add(key);
			if (excluded(file.path)) continue;
			const stripped = stripBlockComments(file.content);
			if (stripped.trim().length === 0) continue;
			extras.push({ path: file.path, content: stripped, dir });
		}
	}
	return extras;
}

/** The sibling CLAUDE.md files alongside AGENTS.md / AGENTS.override.md files Nycode loaded natively.
 *
 * When a repository carries both AGENTS.md (loaded natively by Nycode) and a sibling CLAUDE.md
 * with Claude-specific instructions (often opening with `@AGENTS.md`), loading the sibling keeps
 * those additional instructions visible. The `@AGENTS.md` import costs nothing because Nycode's own
 * file paths and SHA-256 content hashes already seed the deduplication sets. */
export function siblingClaudeMdFiles(
	native: Array<{ path: string; content: string }>,
): Array<{ path: string; content: string }> {
	const loaded = new Set(realRoots(native.map((file) => file.path)));
	const found: Array<{ path: string; content: string }> = [];
	for (const file of native) {
		if (!AGENTS_FILE_NAMES.has(path.basename(file.path))) continue;
		// CLAUDE.md only: Nycode also answers to CLAUDE.MD, but Claude Code reads the one
		// spelling, and on a case-insensitive filesystem looking for both finds the same
		// file twice under two names.
		const candidate = path.join(path.dirname(file.path), "CLAUDE.md");
		const [real] = realRoots([candidate]);
		if (real !== undefined && loaded.has(real)) continue;
		const content = readContextFile(candidate);
		if (content === undefined) continue;
		found.push({ path: candidate, content });
	}
	return found;
}

/** An approved project's CLAUDE.local.md files and ./.claude/CLAUDE.md, read into the
 * session memory. A file that cannot be read is skipped. */
export function readProjectMemory(
	memory: {
		localContexts: Array<{ path: string; content: string }>;
		projectDotClaude?: { path: string; content: string };
	},
	candidates: string[],
	dotClaudeMd: string | null,
): void {
	for (const candidate of candidates) {
		const content = readContextFile(candidate);
		if (content !== undefined) memory.localContexts.push({ path: candidate, content });
	}
	if (dotClaudeMd !== null) {
		const content = readContextFile(dotClaudeMd);
		if (content !== undefined) memory.projectDotClaude = { path: dotClaudeMd, content };
	}
}

/** The file as a list of zero or one entries, for spreading into the expansion set. */
export function presentFile(
	file: { path: string; content: string } | undefined,
): Array<{ path: string; content: string }> {
	return file !== undefined ? [file] : [];
}

/** A memory file that survives claudeMdExcludes, block comments stripped. */
export function keptMemoryFile(
	file: { path: string; content: string } | undefined,
	excluded: (absPath: string) => boolean,
): { path: string; content: string } | undefined {
	return file !== undefined && !excluded(file.path)
		? { path: file.path, content: stripBlockComments(file.content) }
		: undefined;
}

/** ./.claude/CLAUDE.md, deduped against Nycode's native context so that if Nycode ever loads it
 * too there is no double block, then exclude-checked and comment-stripped like the rest. */
export function keptDotClaudeMd(
	projectDotClaude: { path: string; content: string } | undefined,
	native: Array<{ path: string; content: string }>,
	keptSiblings: Array<{ path: string; content: string }>,
	excluded: (absPath: string) => boolean,
): { path: string; content: string } | undefined {
	const nativeReal = new Set(realRoots(native.map((file) => file.path)));
	const [dotReal] = projectDotClaude !== undefined ? realRoots([projectDotClaude.path]) : [];
	const siblingReal = new Set(realRoots(keptSiblings.map((sibling) => sibling.path)));
	return projectDotClaude !== undefined &&
		!(dotReal !== undefined && (nativeReal.has(dotReal) || siblingReal.has(dotReal))) &&
		!excluded(projectDotClaude.path)
		? { path: projectDotClaude.path, content: stripBlockComments(projectDotClaude.content) }
		: undefined;
}
