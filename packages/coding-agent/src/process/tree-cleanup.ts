import { lstatSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TREE_DIR_PREFIX = "nycode-subagent-tree-";
export const DEFAULT_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const TREE_DIR_RE = /^nycode-subagent-tree-(\d+)-[\w-]+$/;

/** True when `pid` is alive (or exists under another user: `EPERM`). */
export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

function isRootSession(env: Record<string, string | undefined>): boolean {
	if (env.NYCODE_SUBAGENT_DEPTH !== undefined) {
		const depth = Number(env.NYCODE_SUBAGENT_DEPTH);
		return Number.isInteger(depth) && depth === 0;
	}
	return !env.NYCODE_SUBAGENT;
}

export interface CleanupOwnTreeOptions {
	readonly pid?: number;
	readonly hasLiveBackgroundRuns?: boolean;
}

/**
 * Remove `nycode-subagent-tree-<pid>-*` directories owned by the current root process
 * during `session_shutdown` when no live background runs remain attached to the tree.
 */
export function cleanupOwnTreeDir(
	env: Record<string, string | undefined> = process.env,
	root: string = tmpdir(),
	options: CleanupOwnTreeOptions = {},
): number {
	if (!isRootSession(env) || options.hasLiveBackgroundRuns) return 0;
	const ownPid = options.pid ?? process.pid;
	let removed = 0;
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return 0;
	}
	for (const name of entries) {
		const match = TREE_DIR_RE.exec(name);
		if (!match) continue;
		const dirPid = Number(match[1]);
		if (dirPid !== ownPid) continue;
		const fullPath = join(root, name);
		try {
			const stat = lstatSync(fullPath);
			if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
			rmSync(fullPath, { recursive: true, force: true });
			removed += 1;
		} catch {
			// Removed concurrently or not removable now: a later sweep retries.
		}
	}
	return removed;
}

export interface PruneOrphanTreeOptions {
	readonly isAlive?: (pid: number) => boolean;
}

/**
 * Prune orphaned `nycode-subagent-tree-<pid>-*` directories left behind by dead processes
 * whose mtime exceeds `maxAgeMs` (default 24 hours). Never removes directories of live PIDs
 * or symlinks.
 */
export function pruneOrphanTreeDirs(
	root: string = tmpdir(),
	now: number = Date.now(),
	maxAgeMs: number = DEFAULT_ORPHAN_MAX_AGE_MS,
	options: PruneOrphanTreeOptions = {},
): number {
	const checkAlive = options.isAlive ?? isPidAlive;
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return 0;
	}
	let removed = 0;
	for (const name of entries) {
		const match = TREE_DIR_RE.exec(name);
		if (!match) continue;
		const dirPid = Number(match[1]);
		const fullPath = join(root, name);
		try {
			const stat = lstatSync(fullPath);
			if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
			if (now - stat.mtimeMs <= maxAgeMs) continue;
			if (checkAlive(dirPid)) continue;
			rmSync(fullPath, { recursive: true, force: true });
			removed += 1;
		} catch {
			// Removed concurrently or not removable now: a later sweep retries.
		}
	}
	return removed;
}
