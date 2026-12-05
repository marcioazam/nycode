import * as fs from "node:fs";
import * as path from "node:path";
import ignore from "ignore";

export interface CopyWorktreeIncludesOptions {
	repoRoot: string;
	worktreeDir: string;
	projectTrusted: boolean;
	includeFile?: string;
}

export interface WorktreeIncludeResult {
	copied: string[];
	rejected: Array<{ path: string; reason: string }>;
	refusedReason?: string;
}

const MAX_WALK_DEPTH = 32;
const MAX_COPIED_FILES = 2000;

function toPosix(relPath: string): string {
	return relPath.split(path.sep).join("/");
}

function isGitInternalPath(posixRel: string): boolean {
	return (
		posixRel === ".git" || posixRel.startsWith(".git/") || posixRel.includes("/.git/") || posixRel.endsWith("/.git")
	);
}

function parseIncludeRules(raw: string): { rules: string[]; rejected: Array<{ path: string; reason: string }> } {
	const rules: string[] = [];
	const rejected: Array<{ path: string; reason: string }> = [];
	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const normalized = line.startsWith("!") ? line.slice(1).trim() : line;
		if (normalized.split(/[\\/]/).includes("..") || path.isAbsolute(normalized)) {
			rejected.push({ path: line, reason: "path traversal or absolute pattern is forbidden in .worktreeinclude" });
			continue;
		}
		if (isGitInternalPath(normalized.replace(/^\/+/, ""))) {
			rejected.push({ path: line, reason: ".git paths are forbidden in .worktreeinclude" });
			continue;
		}
		rules.push(line);
	}
	return { rules, rejected };
}

function isStrictlyInside(candidateReal: string, rootReal: string): boolean {
	return candidateReal.startsWith(rootReal + path.sep);
}

/**
 * Copies gitignored local files matched by `<repoRoot>/.worktreeinclude` into `worktreeDir`.
 *
 * Security invariants:
 * - Refuses to run when `projectTrusted` is false.
 * - Rejects patterns with `..`, absolute paths, or `.git/**`.
 * - Rejects symlinks (file or directory) and verifies `realpathSync` containment inside `repoRoot`.
 */
export function copyWorktreeIncludes(opts: CopyWorktreeIncludesOptions): WorktreeIncludeResult {
	if (!opts.projectTrusted) {
		return { copied: [], rejected: [], refusedReason: "Project is not trusted; skipping .worktreeinclude" };
	}

	const includePath = opts.includeFile ?? path.join(opts.repoRoot, ".worktreeinclude");
	const includeStat = fs.lstatSync(includePath, { throwIfNoEntry: false });
	if (!includeStat) {
		return { copied: [], rejected: [] };
	}
	if (includeStat.isSymbolicLink() || !includeStat.isFile()) {
		return {
			copied: [],
			rejected: [{ path: ".worktreeinclude", reason: "must be a regular file, not a symlink" }],
		};
	}

	const repoReal = fs.realpathSync(opts.repoRoot);
	const worktreeReal = fs.realpathSync(opts.worktreeDir);
	if (!isStrictlyInside(fs.realpathSync(includePath), repoReal)) {
		return {
			copied: [],
			rejected: [{ path: ".worktreeinclude", reason: "resolves outside repository root" }],
		};
	}

	const raw = fs.readFileSync(includePath, "utf8");
	const { rules, rejected } = parseIncludeRules(raw);
	if (rules.length === 0) return { copied: [], rejected };

	const matcher = ignore().add(rules);
	const copied: string[] = [];

	const walk = (dir: string, relPrefix: string, depth: number): void => {
		if (depth > MAX_WALK_DEPTH || copied.length >= MAX_COPIED_FILES) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (copied.length >= MAX_COPIED_FILES) break;
			const name = entry.name;
			const rel = relPrefix ? `${relPrefix}/${name}` : name;
			const posixRel = toPosix(rel);
			if (isGitInternalPath(posixRel)) continue;

			const fullPath = path.join(dir, name);
			let st: fs.Stats;
			try {
				st = fs.lstatSync(fullPath);
			} catch {
				continue;
			}

			if (st.isSymbolicLink()) {
				if (matcher.ignores(posixRel) || matcher.ignores(`${posixRel}/`)) {
					rejected.push({ path: posixRel, reason: "symlinks are rejected by .worktreeinclude" });
				}
				continue;
			}

			if (st.isDirectory()) {
				const dirReal = fs.realpathSync(fullPath);
				if (!isStrictlyInside(dirReal, repoReal)) {
					rejected.push({ path: posixRel, reason: "directory resolves outside repository root" });
					continue;
				}
				walk(fullPath, rel, depth + 1);
				continue;
			}

			if (!st.isFile() || !matcher.ignores(posixRel)) continue;

			const fileReal = fs.realpathSync(fullPath);
			if (!isStrictlyInside(fileReal, repoReal)) {
				rejected.push({ path: posixRel, reason: "file resolves outside repository root" });
				continue;
			}

			const destPath = path.resolve(worktreeReal, rel);
			if (!isStrictlyInside(destPath, worktreeReal)) {
				rejected.push({ path: posixRel, reason: "destination escapes worktree directory" });
				continue;
			}
			const destDir = path.dirname(destPath);
			fs.mkdirSync(destDir, { recursive: true });
			const existingDest = fs.lstatSync(destPath, { throwIfNoEntry: false });
			if (existingDest) {
				if (existingDest.isSymbolicLink()) {
					rejected.push({ path: posixRel, reason: "destination is a symlink" });
				}
				continue;
			}
			fs.copyFileSync(fileReal, destPath);
			fs.chmodSync(destPath, st.mode & 0o777);
			copied.push(posixRel);
		}
	};

	walk(repoReal, "", 0);
	return { copied, rejected };
}
