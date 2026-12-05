/**
 * Output files: files Nycode writes so the model can use output it was not shown in full, such as the
 * full text of truncated tool output, binary MCP resources, and images shown by codemode scripts.
 * Every output file is created inside a per-UID `0o700` subdirectory under `os.tmpdir()` and expired
 * files older than 30 days are swept asynchronously at CLI startup without traversing symlinks.
 */

import { randomBytes } from "node:crypto";
import { chmodSync, createWriteStream, lstatSync, mkdirSync, type WriteStream } from "node:fs";
import { lstat, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Output can carry private data, so only the user may read the files or enter the spill directory. */
const OUTPUT_DIR_MODE = 0o700;
const OUTPUT_FILE_MODE = 0o600;
export const DEFAULT_OUTPUT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Per-UID spill directory path (`<tmpdir>/nycode-out-<uid>` on POSIX, `<tmpdir>/nycode-out` on Windows). */
export function getOutputDir(baseTmpDir: string = tmpdir()): string {
	const suffix = typeof process.getuid === "function" ? `nycode-out-${process.getuid()}` : "nycode-out";
	return join(baseTmpDir, suffix);
}

/** Ensure `dir` exists as a real `0o700` directory owned by the current user (refusing symlinks). */
export function ensureOutputDirSync(dir: string = getOutputDir()): string {
	try {
		mkdirSync(dir, { mode: OUTPUT_DIR_MODE });
	} catch (err) {
		if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) {
			throw err;
		}
	}
	const st = lstatSync(dir);
	if (st.isSymbolicLink() || !st.isDirectory()) {
		throw new Error(`Refusing non-directory or symlinked output directory: ${dir}`);
	}
	if (process.platform !== "win32") {
		if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
			throw new Error(`Refusing output directory owned by uid ${st.uid}: ${dir}`);
		}
		if ((st.mode & 0o077) !== 0) {
			chmodSync(dir, OUTPUT_DIR_MODE);
		}
	}
	return dir;
}

/** A new, unused path: `<dir>/<prefix>-<random hex><extension>`. `extension` includes the dot. */
function createOutputFilePath(prefix: string, extension: string, dir?: string): string {
	const resolvedDir = ensureOutputDirSync(dir);
	return join(resolvedDir, `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
}

/** Write `data` to a new output file and return its path. */
export async function writeOutputFile(
	prefix: string,
	extension: string,
	data: string | Uint8Array,
	dir?: string,
): Promise<string> {
	const path = createOutputFilePath(prefix, extension, dir);
	// `wx` never follows a link someone else placed at the path.
	await writeFile(path, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
	return path;
}

/** Where streamed output ended up: a complete file, or why it could not be saved. */
export type OutputFileResult = { kind: "saved"; path: string } | { kind: "failed"; error: string };

/**
 * An output file written while output streams in. Open and write failures (full disk, quota, unwritable
 * temp dir) never throw: they arrive later as stream events, and an unhandled one would crash the
 * process. The first failure drops the file instead, and `close()` reports why.
 */
export interface OutputFileStream {
	/** `saved` while writing has not failed; the file is complete only once `close()` resolves. */
	readonly result: OutputFileResult;
	write(data: string | Uint8Array): void;
	/** Flush and close the file. Never rejects. */
	close(): Promise<OutputFileResult>;
}

/** Open a new output file for streamed output. */
export function createOutputFileStream(prefix: string, extension: string, dir?: string): OutputFileStream {
	const path = join(dir ?? getOutputDir(), `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
	let result: OutputFileResult = { kind: "saved", path };
	let stream: WriteStream;
	try {
		ensureOutputDirSync(dir);
		stream = createWriteStream(path, { mode: OUTPUT_FILE_MODE, flags: "wx" });
	} catch (cause) {
		// Like a failed open of the stream below, the failure arrives after this call returns.
		const failed: OutputFileResult = {
			kind: "failed",
			error: cause instanceof Error ? cause.message : String(cause),
		};
		const reported = Promise.resolve().then(() => {
			result = failed;
		});
		return {
			get result() {
				return result;
			},
			write() {},
			async close() {
				await reported;
				return result;
			},
		};
	}
	let opened = false;
	let removed: Promise<void> | undefined;
	stream.once("open", () => {
		opened = true;
	});
	stream.on("error", (cause) => {
		if (result.kind === "saved") result = { kind: "failed", error: cause.message };
		// A partial file would pass for the full output. A failed open (`wx` found a file) leaves
		// the path alone: whatever is there is not ours.
		if (opened) removed ??= rm(path, { force: true }).catch(() => {});
	});
	// `close`, not `finish`: closing the descriptor can still fail (delayed ENOSPC or EDQUOT on quota,
	// NFS or FUSE file systems), and that error comes after `finish`. It always comes before `close`.
	const closed = new Promise<void>((resolve) => stream.once("close", resolve));
	return {
		get result() {
			return result;
		},
		write(data) {
			// Not after a failure, and not after `close()`: a write after `end()` would fail the file.
			if (result.kind === "saved" && stream.writable) stream.write(data);
		},
		async close() {
			// A stream destroyed by an error is already closing; `end()` would do nothing.
			if (!stream.destroyed) stream.end();
			await closed;
			await removed;
			return result;
		},
	};
}

export interface SweepOutputFilesOptions {
	dir?: string;
	maxAgeMs?: number;
	nowMs?: number;
}

/**
 * Remove expired regular spill files older than `maxAgeMs` (default 30 days) from `dir`.
 * Uses `lstat` exclusively so symbolic links and subdirectories are never traversed.
 */
export async function sweepExpiredOutputFiles(options: SweepOutputFilesOptions = {}): Promise<number> {
	const dir = options.dir ?? getOutputDir();
	const maxAgeMs = options.maxAgeMs ?? DEFAULT_OUTPUT_TTL_MS;
	const nowMs = options.nowMs ?? Date.now();

	let dirStat: Awaited<ReturnType<typeof lstat>>;
	try {
		dirStat = await lstat(dir);
	} catch {
		return 0;
	}
	if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return 0;
	if (process.platform !== "win32" && typeof process.getuid === "function" && dirStat.uid !== process.getuid()) {
		return 0;
	}

	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return 0;
	}

	let removed = 0;
	for (const name of entries) {
		const entryPath = join(dir, name);
		try {
			const st = await lstat(entryPath);
			if (st.isSymbolicLink() || !st.isFile()) continue;
			if (nowMs - st.mtimeMs > maxAgeMs) {
				await unlink(entryPath);
				removed += 1;
			}
		} catch {
			// Ignore concurrent deletions or permission races during background sweep.
		}
	}
	return removed;
}
