// Crash-safe file replacement: small config files (auth.json, settings.json) through `writeFileAtomicSync`, and
// tool writes (edit, write, notebook) through `atomicWriteFile` / `atomicWriteFileSync`.

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { copyFileSync, existsSync, realpathSync, statSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Write `data` to `path` through a same-directory temp file, `fsync` and `rename`, so a crash or a full disk
 * leaves either the old or the new content, never a truncated file. A symlinked `path` is resolved first so the
 * link survives and its target is replaced. An existing file keeps its mode; a new one gets `newFileMode` minus the
 * umask, as `writeFileSync` does.
 */
export function writeFileAtomicSync(path: string, data: string, newFileMode = 0o666): void {
	atomicWriteFileSync(path, data, { newFileMode });
}

function resolveTarget(path: string): string {
	try {
		return realpathSync(path);
	} catch (error) {
		// A symlink loop fails closed, as in `resolveTargetAsync`: writing the path itself would replace the link.
		if ((error as NodeJS.ErrnoException).code === "ELOOP") throw error;
		// New file or dangling link: write the path itself.
		return path;
	}
}

function existingMode(path: string): number | undefined {
	try {
		return statSync(path).mode & 0o777;
	} catch {
		return undefined;
	}
}

const backedUpCorruptPaths = new Set<string>();

/**
 * Save a one-time `.corrupt-<timestamp>` copy when a JSON store fails to parse, preserving the
 * corrupt payload for user recovery even if the store is later repaired or overwritten.
 */
export function backupCorruptFileOnceSync(filePath: string): string | undefined {
	if (backedUpCorruptPaths.has(filePath) || !existsSync(filePath)) return undefined;
	backedUpCorruptPaths.add(filePath);
	const backupPath = `${filePath}.corrupt-${Date.now()}`;
	try {
		copyFileSync(filePath, backupPath);
		return backupPath;
	} catch {
		return undefined;
	}
}

/** A symlink is followed to its target; a loop fails closed (ELOOP) instead of replacing the link. */
async function resolveTargetAsync(filePath: string): Promise<string> {
	try {
		return await fsPromises.realpath(filePath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOOP") throw error;
		return filePath;
	}
}

/**
 * On-disk identity of a file, used to detect another process changing it between a read and the commit (TOCTOU)
 * and to keep its permissions and hardlinks.
 */
export interface FileIdentity {
	readonly dev: number;
	readonly ino: number;
	readonly mtimeMs: number;
	readonly size: number;
	readonly mode: number;
	readonly nlink: number;
	readonly resolvedPath: string;
}

async function identityOf(resolvedPath: string): Promise<FileIdentity | undefined> {
	try {
		const st = await fsPromises.stat(resolvedPath);
		return {
			dev: st.dev,
			ino: st.ino,
			mtimeMs: st.mtimeMs,
			size: st.size,
			mode: st.mode & 0o7777,
			nlink: st.nlink,
			resolvedPath,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** Identity of `filePath` (symlinks followed), or `undefined` when it does not exist yet. */
export async function captureFileIdentity(filePath: string): Promise<FileIdentity | undefined> {
	return identityOf(await resolveTargetAsync(filePath));
}

/** Whether two snapshots describe the same revision of the same file. */
export function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
	return a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function assertIdentityMatches(filePath: string, expected: FileIdentity | undefined, actual: FileIdentity | undefined) {
	if (expected && (!actual || !sameFileIdentity(expected, actual))) {
		throw new Error(`File modified concurrently on disk before commit: ${filePath}. Re-read and retry.`);
	}
}

function makeTempPath(target: string): string {
	const suffix = `${process.pid}-${randomBytes(6).toString("hex")}`;
	return join(dirname(target), `.${basename(target)}.nycode-tmp-${suffix}`);
}

function isTempDenied(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "EACCES" || code === "EPERM" || code === "EROFS";
}

function isIgnorableSyncError(error: unknown): boolean {
	if (!(error instanceof Error) || !("code" in error)) return false;
	const code = (error as NodeJS.ErrnoException).code;
	return code === "EINVAL" || code === "ENOTSUP" || code === "EPERM" || code === "EROFS";
}

export interface AtomicWriteOptions {
	/** Explicit mode for the file (default: the existing file's mode). */
	readonly mode?: number;
	/** Reject the write when the file on disk no longer matches this snapshot right before the commit. */
	readonly expectedIdentity?: FileIdentity;
	/** Hook run right before the commit (deterministic concurrency tests). */
	readonly beforeRename?: (target: string) => Promise<void> | void;
}

/**
 * Atomically replace `filePath` with `data` asynchronously:
 * - Resolves existing symlinks so the symlink target is updated in place (a symlink loop is an error).
 * - Preserves existing mode bits (or applies `options.mode` when specified).
 * - Rejects the write when `options.expectedIdentity` no longer matches the file right before the commit.
 * - A file with other hardlinks (`nlink > 1`) is rewritten in place (`O_NOFOLLOW`), since a rename would detach
 *   the other links; that write is not atomic.
 * - An existing file whose directory forbids the sibling temp file (EACCES, EPERM, EROFS: a bind-mounted file in a
 *   read-only directory) is also rewritten in place; that write is not atomic either.
 * - Otherwise creates a unique sibling temp file exclusively, flushes via `datasync`, renames into place,
 *   and removes the temp file on failure.
 */
export async function atomicWriteFile(
	filePath: string,
	data: string | Uint8Array,
	options?: AtomicWriteOptions,
): Promise<void> {
	const target = await resolveTargetAsync(filePath);
	const current = await identityOf(target);
	assertIdentityMatches(filePath, options?.expectedIdentity, current);
	const writeInPlace = async (): Promise<void> => {
		await options?.beforeRename?.(target);
		assertIdentityMatches(filePath, options?.expectedIdentity, await identityOf(target));
		const handle = await fsPromises.open(
			target,
			fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
		);
		try {
			await handle.writeFile(data);
		} finally {
			await handle.close();
		}
	};
	if (current && current.nlink > 1) return writeInPlace();
	const mode = options?.mode ?? (current ? current.mode & 0o777 : undefined);
	const tmpPath = makeTempPath(target);
	const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
	let handle: fsPromises.FileHandle | undefined;
	try {
		handle = await fsPromises.open(tmpPath, flags, mode ?? 0o666);
	} catch (error) {
		if (current && isTempDenied(error)) return writeInPlace();
		throw error;
	}
	try {
		await handle.writeFile(data);
		try {
			await handle.datasync();
		} catch (syncError: unknown) {
			if (!isIgnorableSyncError(syncError)) throw syncError;
		}
		await handle.close();
		handle = undefined;
		if (mode !== undefined) {
			await fsPromises.chmod(tmpPath, mode);
		}
		await options?.beforeRename?.(target);
		assertIdentityMatches(filePath, options?.expectedIdentity, await identityOf(target));
		await fsPromises.rename(tmpPath, target);
	} catch (error) {
		if (handle !== undefined) {
			await handle.close().catch(() => {});
		}
		await fsPromises.unlink(tmpPath).catch(() => {});
		throw error;
	}
}

export interface AtomicWriteSyncOptions {
	/** Exact mode for the file, applied past the umask (default: the existing file's mode). */
	readonly mode?: number;
	/** Creation mode of a file that does not exist yet and has no explicit `mode`; the umask applies (default 0o666). */
	readonly newFileMode?: number;
}

/**
 * Synchronous counterpart to {@link atomicWriteFile}, without its identity check and hardlink handling:
 * a symlink is followed, the mode is kept, and the temp file is removed on failure.
 */
export function atomicWriteFileSync(
	filePath: string,
	data: string | Uint8Array,
	options?: AtomicWriteSyncOptions,
): void {
	const target = resolveTarget(filePath);
	const mode = options?.mode ?? existingMode(target);
	const tmpPath = makeTempPath(target);
	const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
	let fd: number | undefined;
	try {
		fd = fs.openSync(tmpPath, flags, mode ?? options?.newFileMode ?? 0o666);
		fs.writeFileSync(fd, data);
		try {
			fs.fdatasyncSync(fd);
		} catch (syncError: unknown) {
			if (!isIgnorableSyncError(syncError)) throw syncError;
		}
		fs.closeSync(fd);
		fd = undefined;
		if (mode !== undefined) {
			fs.chmodSync(tmpPath, mode);
		}
		fs.renameSync(tmpPath, target);
	} catch (error) {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// Already closed or invalid: the original write error is what matters.
			}
		}
		try {
			fs.rmSync(tmpPath, { force: true });
		} catch {
			// Best-effort removal of the temp file; the original write error is what matters.
		}
		throw error;
	}
}
