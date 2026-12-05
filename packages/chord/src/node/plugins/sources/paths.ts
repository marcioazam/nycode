// The file-system facts the watcher reads of paths: what is ignored, what is a directory, the source files of a
// tree, a file's hash and a directory's identity, each answer safe to get from a watch callback (never throwing).

import {
	closeSync,
	constants,
	type Dirent,
	fstatSync,
	lstatSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { identityOf } from "../content-reads.ts";
import { contentHash } from "../scripts/base-inputs.ts";

/** Directories never watched, and changes under them never marked. */
export const IGNORED = new Set(["node_modules", ".git"]);

/** The files of a base directory that are code: one added there is named in `base` (a swap file or a note is not). */
export const SOURCE_EXTENSIONS = new Set([
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".json",
	".css",
]);

/**
 * What a comparison records for something at a base path whose bytes cannot be what ran (a pipe, a socket, a device, a
 * directory, no access): a hash no bytes have, so it differs, and it is there (a new one in a base directory counts).
 */
export const NOT_A_FILE = "not a readable regular file";

/**
 * The ignored directories as parts of an absolute path: inside one (`/node_modules/`), or one itself (`/node_modules` at
 * the end).
 */
const IGNORED_INSIDE = [...IGNORED].map((name) => `${sep}${name}${sep}`);
const IGNORED_AT_END = [...IGNORED].map((name) => `${sep}${name}`);

/**
 * Whether `path` (absolute) is or lies under a directory never watched (`node_modules`, `.git`). Searched as text, not
 * split into parts: it runs for every file a build read, and a split allocates an array of parts each time.
 */
export function ignored(path: string): boolean {
	return IGNORED_INSIDE.some((part) => path.includes(part)) || IGNORED_AT_END.some((part) => path.endsWith(part));
}

/**
 * Whether `path` is a directory, never following a link (as the scan of a tree does not); one that cannot be read (gone,
 * a link loop, no access) is none: a watch callback must not throw.
 */
export function isDirectory(path: string): boolean {
	try {
		return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
	} catch {
		return false;
	}
}

/** The source files at `path`: itself when it is one, every one under it (ignored directories skipped) when a directory. */
export function sourceFiles(path: string): string[] {
	if (!isDirectory(path)) return SOURCE_EXTENSIONS.has(extname(path)) ? [path] : [];
	let entries: Dirent[];
	try {
		entries = readdirSync(path, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries.flatMap((entry) => (IGNORED.has(entry.name) ? [] : sourceFiles(join(path, entry.name))));
}

/**
 * The hash of the bytes of the regular file at `path` now (synchronously), `undefined` when there is none: opened
 * without blocking (a pipe put there does not wait for a writer) and checked to be a regular file on that descriptor.
 */
export function hashNow(path: string): string | undefined {
	let fd: number | undefined;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
		return fstatSync(fd).isFile() ? contentHash(readFileSync(fd)) : undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * The identity of the directory at `path`: its inode and birth time (an inode is reused at once by a directory made
 * again; its birth time is new), not following a link; `undefined` when there is none.
 */
export function identityAt(path: string): string | undefined {
	try {
		return identityOf(lstatSync(path, { bigint: true }));
	} catch {
		return undefined;
	}
}

/** `dir` absolute and by its real path; as given (absolute) when it does not exist. */
export function real(dir: string): string {
	try {
		return realpathSync(dir);
	} catch {
		return resolve(dir);
	}
}
