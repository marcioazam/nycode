// File access of `NodeExecutionEnv`: paths resolved against its cwd, file info and errors from Node's, and the
// text line, binary and directory readers it hands out.

import type { Dir, Stats } from "node:fs";
import { type FileHandle, lstat, type open as openFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@nycode/chord/context";
import { StreamDecoder } from "./decode.ts";
import {
	type BinaryReader,
	type DirReader,
	err,
	FileError,
	type FileInfo,
	type FileKind,
	type LineScan,
	ok,
	type Result,
	type TextLine,
	type TextLineReader,
	toError,
} from "./index.ts";
import { LineScanner } from "./line-scan.ts";

/** Largest single read of a `BinaryReader`, so a huge `length` allocates only as much as the file yields. */
const BINARY_READ_CHUNK = 1024 * 1024;

export function resolvePath(cwd: string, path: string): string {
	let normalized = path;
	if (normalized === "~") {
		normalized = homedir();
	} else if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
		normalized = join(homedir(), normalized.slice(2));
	} else if (normalized.startsWith("file://")) {
		try {
			normalized = fileURLToPath(normalized);
		} catch {
			// Keep malformed URLs as ordinary paths so filesystem methods preserve their non-throwing contract.
		}
	}
	return isAbsolute(normalized) ? resolve(normalized) : resolve(cwd, normalized);
}

function fileKindFromStats(stats: {
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}): FileKind | undefined {
	if (stats.isFile()) return "file";
	if (stats.isDirectory()) return "directory";
	if (stats.isSymbolicLink()) return "symlink";
	return undefined;
}

export function fileInfoFromStats(
	path: string,
	stats: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number },
): Result<FileInfo, FileError> {
	const kind = fileKindFromStats(stats);
	if (!kind) return err(new FileError("invalid", "Unsupported file type", path));
	return ok({
		name: basename(path),
		path,
		kind,
		size: stats.size,
		mtimeMs: stats.mtimeMs,
	});
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

export function toFileError(error: unknown, fallbackPath?: string): FileError {
	if (error instanceof FileError) return error;
	const cause = toError(error);
	const nodeError = isNodeError(error) ? error : undefined;
	const path = typeof nodeError?.path === "string" ? nodeError.path : fallbackPath;
	if (nodeError) {
		const message = nodeError.message;
		switch (nodeError.code) {
			case "ABORT_ERR":
				return new FileError("aborted", message, path, cause);
			case "ENOENT":
				return new FileError("not_found", message, path, cause);
			case "EACCES":
			case "EPERM":
				return new FileError("permission_denied", message, path, cause);
			case "ENOTDIR":
				return new FileError("not_directory", message, path, cause);
			case "EISDIR":
				return new FileError("is_directory", message, path, cause);
			case "EINVAL":
				return new FileError("invalid", message, path, cause);
		}
	}
	return new FileError("unknown", cause.message, path, cause);
}

export function abortResult<TValue>(
	signal: AbortSignal | undefined,
	path?: string,
): Result<TValue, FileError> | undefined {
	return signal?.aborted ? err(new FileError("aborted", "aborted", path)) : undefined;
}

/** Strict LF reader; Node readline does not report whether its final line was newline-terminated. */
export class NodeTextLineReader implements TextLineReader {
	private readonly file: Awaited<ReturnType<typeof openFile>>;
	private readonly path: string;
	private readonly decoder = new StreamDecoder();
	private readonly chunk = new Uint8Array(64 * 1024);
	private byteOffset = 0;
	private buffered = "";
	private ended = false;
	private closed = false;

	constructor(file: Awaited<ReturnType<typeof openFile>>, path: string) {
		this.file = file;
		this.path = path;
	}

	async readLine(context: Context): Promise<Result<TextLine | undefined, FileError>> {
		const aborted = abortResult<TextLine | undefined>(context.abortSignal, this.path);
		if (aborted) return aborted;
		if (this.closed) return err(new FileError("invalid", "Text line reader is closed", this.path));

		try {
			let newline = this.buffered.indexOf("\n");
			while (newline === -1 && !this.ended) {
				// Explicit positions allow an aborted read to be retried without skipping bytes.
				const { bytesRead } = await this.file.read(this.chunk, 0, this.chunk.length, this.byteOffset);
				const afterReadAbort = abortResult<TextLine | undefined>(context.abortSignal, this.path);
				if (afterReadAbort) return afterReadAbort;
				this.byteOffset += bytesRead;
				this.ended = bytesRead === 0;
				const text = this.ended ? this.decoder.decode() : this.decoder.decode(this.chunk.subarray(0, bytesRead));
				// Only the new text is scanned, so a line longer than one read is not rescanned per read.
				const found = text.indexOf("\n");
				if (found !== -1) newline = this.buffered.length + found;
				this.buffered += text;
			}
			if (newline !== -1) {
				const text = this.buffered.slice(0, newline);
				this.buffered = this.buffered.slice(newline + 1);
				return ok({ text, terminated: true });
			}
			if (this.buffered.length === 0) return ok(undefined);
			const text = this.buffered;
			this.buffered = "";
			return ok({ text, terminated: false });
		} catch (error) {
			return err(toFileError(error, this.path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.buffered = "";
		try {
			await this.file.close();
		} catch {
			// Closing is best-effort, including after cancellation or an earlier I/O failure.
		}
	}
}

function closedResult<TValue>(what: string, path: string): Result<TValue, FileError> {
	return err(new FileError("invalid", `${what} is closed`, path));
}

export class NodeBinaryReader implements BinaryReader {
	private readonly file: FileHandle;
	private readonly path: string;
	private closed = false;

	constructor(file: FileHandle, path: string) {
		this.file = file;
		this.path = path;
	}

	async info(context: Context): Promise<Result<FileInfo, FileError>> {
		const aborted = abortResult<FileInfo>(context.abortSignal, this.path);
		if (aborted) return aborted;
		if (this.closed) return closedResult("Binary reader", this.path);
		try {
			return fileInfoFromStats(this.path, await this.file.stat());
		} catch (error) {
			return err(toFileError(error, this.path));
		}
	}

	async read(offset: number, length: number, context: Context): Promise<Result<Uint8Array, FileError>> {
		const aborted = abortResult<Uint8Array>(context.abortSignal, this.path);
		if (aborted) return aborted;
		if (this.closed) return closedResult("Binary reader", this.path);
		if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
			return err(new FileError("invalid", "Offset and length must be non-negative safe integers", this.path));
		}
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (total < length) {
				const chunk = new Uint8Array(Math.min(length - total, BINARY_READ_CHUNK));
				const { bytesRead } = await this.file.read(chunk, 0, chunk.length, offset + total);
				const afterReadAbort = abortResult<Uint8Array>(context.abortSignal, this.path);
				if (afterReadAbort) return afterReadAbort;
				if (bytesRead === 0) break;
				chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
				total += bytesRead;
			}
		} catch (error) {
			return err(toFileError(error, this.path));
		}
		if (chunks.length === 1) return ok(chunks[0]!);
		const bytes = new Uint8Array(total);
		let position = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, position);
			position += chunk.length;
		}
		return ok(bytes);
	}

	async scanLines(
		options: { startLine: number; endLine?: number },
		context: Context,
	): Promise<Result<LineScan, FileError>> {
		const aborted = abortResult<LineScan>(context.abortSignal, this.path);
		if (aborted) return aborted;
		if (this.closed) return closedResult("Binary reader", this.path);
		let scanner: LineScanner;
		try {
			scanner = new LineScanner(options.startLine, options.endLine);
		} catch {
			return err(new FileError("invalid", "Invalid line range", this.path));
		}
		const chunk = new Uint8Array(64 * 1024);
		try {
			for (let position = 0; ; ) {
				const { bytesRead } = await this.file.read(chunk, 0, chunk.length, position);
				const afterReadAbort = abortResult<LineScan>(context.abortSignal, this.path);
				if (afterReadAbort) return afterReadAbort;
				if (bytesRead === 0) return ok(scanner.finish());
				scanner.push(chunk.subarray(0, bytesRead));
				position += bytesRead;
			}
		} catch (error) {
			return err(toFileError(error, this.path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.file.close().catch(() => undefined);
	}
}

export class NodeDirReader implements DirReader {
	private readonly dir: Dir;
	private readonly path: string;
	private done = false;
	private closed = false;

	constructor(dir: Dir, path: string) {
		this.dir = dir;
		this.path = path;
	}

	async next(
		maxEntries: number,
		context: Context,
	): Promise<Result<{ entries: FileInfo[]; done: boolean }, FileError>> {
		const aborted = abortResult<{ entries: FileInfo[]; done: boolean }>(context.abortSignal, this.path);
		if (aborted) return aborted;
		if (this.closed) return closedResult("Directory reader", this.path);
		if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
			return err(new FileError("invalid", "maxEntries must be a positive safe integer", this.path));
		}
		const entries: FileInfo[] = [];
		try {
			while (!this.done && entries.length < maxEntries) {
				const entry = await this.dir.read();
				if (entry === null) {
					this.done = true;
					break;
				}
				const loopAbort = abortResult<{ entries: FileInfo[]; done: boolean }>(context.abortSignal, this.path);
				if (loopAbort) return loopAbort;
				const entryPath = resolve(this.path, entry.name);
				let stats: Stats;
				try {
					stats = await lstat(entryPath);
				} catch (error) {
					// Removed between enumeration and lstat: not part of the listing any more.
					if (isNodeError(error) && error.code === "ENOENT") continue;
					return err(toFileError(error, entryPath));
				}
				const info = fileInfoFromStats(entryPath, stats);
				if (info.ok) entries.push(info.value);
			}
			return ok({ entries, done: this.done });
		} catch (error) {
			return err(toFileError(error, this.path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.dir.close().catch(() => undefined);
	}
}

export function symlinkRefused(path: string, cause?: Error): FileError {
	return new FileError("invalid", "Refusing to follow a symbolic link", path, cause);
}
