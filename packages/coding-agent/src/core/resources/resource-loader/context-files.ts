import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import chalk from "chalk";
import { canonicalizePath, isPathWithin, pathsEqual, resolvePath } from "../../../fs/paths.ts";
import { stripBom } from "../../../text/bom.ts";
import { findGitPaths } from "../../footer-data-provider.ts";
import { dedupeContainedContextFiles } from "../../prompts/system-prompt.ts";

// Codex's project_doc_max_bytes default: one context file never takes more of the prompt than this.
const CONTEXT_FILE_MAX_BYTES = 32 * 1024;
/** Maximum size of a single startup context file (matches Claude Code / context-imports 4 MiB guard). */
const MAX_CONTEXT_FILE_BYTES = 4 * 1024 * 1024;
/** Soft combined size ceiling for always-loaded context files before emitting a non-destructive warning. */
const CONTEXT_FILES_WARN_BYTES = 32 * 1024;

/** A context file's text, cut to 32 KiB (on a character boundary) under NYCODE_CONTEXT_BUDGET=1; off by default. */
export function capContextFile(content: string, filePath: string): string {
	if (process.env.NYCODE_CONTEXT_BUDGET !== "1" || Buffer.byteLength(content) <= CONTEXT_FILE_MAX_BYTES)
		return content;
	const kept = new TextDecoder().decode(Buffer.from(content).subarray(0, CONTEXT_FILE_MAX_BYTES), { stream: true });
	console.error(chalk.yellow(`Warning: ${filePath} is over ${CONTEXT_FILE_MAX_BYTES} bytes; the rest is not loaded.`));
	return `${kept}\n\n[truncated: ${filePath} is over ${CONTEXT_FILE_MAX_BYTES} bytes]`;
}

function loadContextFileFromDir(dir: string): { path: string; content: string } | null {
	const candidates = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
	for (const filename of candidates) {
		const filePath = join(dir, filename);
		if (existsSync(filePath)) {
			try {
				const stat = statSync(filePath);
				if (!stat.isFile()) {
					continue;
				}
				if (stat.size > MAX_CONTEXT_FILE_BYTES) {
					console.error(
						chalk.yellow(
							`Warning: Skipping oversized context file ${filePath} (${stat.size} bytes > ${MAX_CONTEXT_FILE_BYTES} bytes limit)`,
						),
					);
					continue;
				}
				const content = stripBom(readFileSync(filePath, "utf-8"));
				if (content.trim().length === 0) {
					continue;
				}
				return {
					path: filePath,
					content: capContextFile(content, filePath),
				};
			} catch (error) {
				console.error(chalk.yellow(`Warning: Could not read ${filePath}: ${error}`));
			}
		}
	}
	return null;
}

/**
 * The main repo's context file that a nested linked worktree's own copy shadows: both
 * occupy the same logical repository scope, so loading both applies that context twice. Returns
 * undefined when nothing is shadowed, leaving normal ancestor inheritance alone.
 *
 * Returned canonicalized (realpath), because `git worktree add` writes the `.git`
 * file's `gitdir:` target in realpath form while cwd may still be symlinked
 * (macOS `/tmp` -> `/private/tmp`).
 */
function findShadowedContextFile(cwd: string): string | undefined {
	const gitPaths = findGitPaths(cwd);
	if (!gitPaths) return undefined;
	const commonGitDir = canonicalizePath(gitPaths.commonGitDir);
	const worktreeRoot = canonicalizePath(gitPaths.repoDir);
	const mainRepoRoot = dirname(commonGitDir);
	// False for an ordinary repo, where the two are the same dir, and for a sibling
	// worktree (`git worktree add ../feat`), whose main repo is not an ancestor.
	if (!isPathWithin(mainRepoRoot, worktreeRoot) || pathsEqual(worktreeRoot, mainRepoRoot)) return undefined;
	// dirname of the common git dir is the main worktree root only when that dir is
	// itself checked out from the same repo. In a bare layout (`proj/.bare` +
	// `proj/main`) it is just the directory holding `.bare`, which tracks nothing; a
	// submodule's gitdir has no `commondir`, so it lands under `.git/modules`.
	if (!pathsEqual(canonicalizePath(join(mainRepoRoot, ".git")), commonGitDir)) return undefined;
	const worktreeContextFile = loadContextFileFromDir(worktreeRoot);
	return worktreeContextFile ? join(mainRepoRoot, basename(worktreeContextFile.path)) : undefined;
}

/**
 * Drop context files whose trimmed content repeats an earlier one (a global AGENTS.md copied into the
 * project, or a CLAUDE.md that mirrors a parent AGENTS.md): the same text twice costs prompt tokens twice.
 */
export function dedupeContextFiles(
	files: Array<{ path: string; content: string }>,
): Array<{ path: string; content: string }> {
	const seen = new Set<string>();
	return files.filter((file) => {
		const digest = createHash("sha1").update(file.content.trim()).digest("hex");
		if (seen.has(digest)) return false;
		seen.add(digest);
		return true;
	});
}

export const CONTEXT_DISCOVERY_DEADLINE_MS = 5_000;

export function loadProjectContextFiles(options: {
	cwd: string;
	agentDir: string;
	deadlineMs?: number;
	now?: () => number;
}): Array<{ path: string; content: string }> {
	const resolvedCwd = resolvePath(options.cwd);
	const resolvedAgentDir = resolvePath(options.agentDir);
	const deadlineMs = options.deadlineMs ?? CONTEXT_DISCOVERY_DEADLINE_MS;
	const now = options.now ?? (() => performance.now());
	const startedAt = now();

	const contextFiles: Array<{ path: string; content: string }> = [];
	const seenPaths = new Set<string>();

	const globalContext = loadContextFileFromDir(resolvedAgentDir);
	if (globalContext) {
		contextFiles.push(globalContext);
		seenPaths.add(globalContext.path);
	}

	const ancestorContextFiles: Array<{ path: string; content: string }> = [];

	const shadowedContextFile = findShadowedContextFile(resolvedCwd);
	let currentDir = resolvedCwd;

	while (true) {
		if (deadlineMs > 0 && now() - startedAt > deadlineMs) {
			console.error(
				chalk.yellow(
					`Warning: Context file discovery exceeded ${deadlineMs}ms at ${currentDir}; skipping remaining ancestor directories.`,
				),
			);
			break;
		}
		const contextFile = loadContextFileFromDir(currentDir);
		// Compare the directory's real path, not the file's: a worktree AGENTS.md that
		// symlinks to the main repo's file resolves to the shadowed path itself.
		const isShadowed =
			shadowedContextFile !== undefined &&
			contextFile !== null &&
			pathsEqual(join(canonicalizePath(currentDir), basename(contextFile.path)), shadowedContextFile);
		if (contextFile && !isShadowed && !seenPaths.has(contextFile.path)) {
			ancestorContextFiles.unshift(contextFile);
			seenPaths.add(contextFile.path);
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) break;
		currentDir = parentDir;
	}

	contextFiles.push(...ancestorContextFiles);

	const deduped = dedupeContainedContextFiles(contextFiles);
	const totalBytes = deduped.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf-8"), 0);
	if (totalBytes > CONTEXT_FILES_WARN_BYTES) {
		console.error(
			chalk.yellow(
				`Warning: Loaded ${deduped.length} context files totaling ${totalBytes} bytes (> ${CONTEXT_FILES_WARN_BYTES} bytes); move situational instructions to skills or path-scoped rules to avoid per-turn token bloat.`,
			),
		);
	}

	return deduped;
}
