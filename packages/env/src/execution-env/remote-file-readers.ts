import { type PlatformPath, posix, win32 } from "node:path";
import type { Context } from "@nycode/chord/context";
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
	StreamDecoder,
	type TextLine,
	type TextLineReader,
} from "@nycode/durable/env";
import type { Connection } from "../connection/connection.ts";
import { RemoteError } from "../connection/remote-error.ts";
import { nodePlatform } from "../connection/remote-info.ts";
import type { Json } from "../connection/wire-frame.ts";
import { abortResult, toFileError } from "./file-errors.ts";

/** Bytes per `pread` request of a binary reader; several are in flight at once. */
const READ_CHUNK = 256 * 1024;
/** How many `pread` requests of one read are in flight at once. */
export const READ_DEPTH = 8;
/** `NodeTextLineReader`'s read size. */
const LINE_CHUNK = 64 * 1024;

/** An info record from the daemon. */
export type RemoteFileInfo = {
	name: string;
	kind: FileKind | "other";
	size: number;
	mtimeSec: number;
	mtimeNsec: number;
};
/** A `readdir` entry as the daemon sends it: `info`, or `error` when its lstat failed. */
export type RemoteDirEntry = { name: string; raw?: number[]; info?: RemoteFileInfo; error?: Json };

/** Node's path rules of the remote system. */
export async function remotePath(connection: Connection): Promise<PlatformPath> {
	return nodePlatform(await connection.info()).platform === "win32" ? win32 : posix;
}

export function toInfo(path: string, remote: RemoteFileInfo, paths: PlatformPath): Result<FileInfo, FileError> {
	if (remote.kind === "other") return err(new FileError("invalid", "Unsupported file type", path));
	return ok({
		name: paths.basename(path),
		path,
		kind: remote.kind,
		size: remote.size,
		mtimeMs: remote.mtimeSec * 1000 + remote.mtimeNsec / 1e6,
	});
}

/**
 * The listing's info of one `readdir` entry; `undefined` for an entry that is not part of the listing: removed between
 * enumeration and lstat (also how Node sees a name that is not UTF-8), or of an unsupported kind. Any other entry
 * error is thrown as a `FileError`.
 */
export function listedEntry(directory: string, entry: RemoteDirEntry, paths: PlatformPath): FileInfo | undefined {
	const entryPath = paths.resolve(directory, entry.name);
	if (entry.error !== undefined) {
		if (entry.error.code === "ENOENT") return undefined;
		throw toFileError(new RemoteError(entry.error), entryPath);
	}
	if (entry.info === undefined) {
		throw new FileError("unknown", "The daemon sent a directory entry without info", entryPath);
	}
	const info = toInfo(entryPath, entry.info, paths);
	return info.ok ? info.value : undefined;
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
	const first = chunks[0];
	if (chunks.length === 1 && first !== undefined) return first;
	const bytes = new Uint8Array(total);
	let position = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, position);
		position += chunk.length;
	}
	return bytes;
}

/**
 * Read `length` bytes from `offset` as consecutive reads of at most `chunk` bytes, several in flight. Ends early at
 * the end of the file. A short read continues from where it ended, as sequential reads would. `aborted` is checked
 * after each read; `undefined` means aborted.
 */
export async function readRange(
	read: (offset: number, length: number) => Promise<Uint8Array>,
	offset: number,
	length: number,
	chunk: number,
	aborted: () => boolean,
): Promise<{ chunks: Uint8Array[]; total: number } | undefined> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	let next = offset;
	const inFlight: { length: number; bytes: Promise<Uint8Array> }[] = [];
	while (total < length) {
		while (inFlight.length < READ_DEPTH && next < offset + length) {
			const size = Math.min(offset + length - next, chunk);
			const bytes = read(next, size);
			// Awaited in order below; this keeps a failure of a read that is never awaited from being unhandled.
			bytes.catch(() => {});
			inFlight.push({ length: size, bytes });
			next += size;
		}
		const head = inFlight.shift();
		if (head === undefined) break;
		const bytes = await head.bytes;
		if (aborted()) return undefined;
		if (bytes.length === 0) break;
		chunks.push(bytes);
		total += bytes.length;
		if (bytes.length < head.length) {
			// Reads already in flight assumed a full read; continue right after this one.
			inFlight.length = 0;
			next = offset + total;
		}
	}
	return { chunks, total };
}

/** A daemon handle: valid only in the session that opened it. */
export class Handle {
	readonly connection: Connection;
	readonly id: number;
	readonly session: number;
	readonly path: string;

	constructor(connection: Connection, id: number, session: number, path: string) {
		this.connection = connection;
		this.id = id;
		this.session = session;
		this.path = path;
	}

	request(op: string, json: Json = {}, options: { signal?: AbortSignal; payload?: Uint8Array } = {}) {
		return this.connection.request(op, { ...json, handle: this.id }, { ...options, session: this.session });
	}

	async pread(offset: number | undefined, length: number): Promise<Uint8Array> {
		return (await this.request("pread", { ...(offset === undefined ? {} : { offset }), length })).payload;
	}

	async close(): Promise<void> {
		// Best effort: the daemon drops the handles of a lost session itself.
		await this.request("close").catch(() => undefined);
	}
}

export class RemoteBinaryReader implements BinaryReader {
	readonly #handle: Handle;
	#closed = false;

	constructor(handle: Handle) {
		this.#handle = handle;
	}

	get #path(): string {
		return this.#handle.path;
	}

	#closedResult<T>(): Result<T, FileError> | undefined {
		return this.#closed ? err(new FileError("invalid", "Binary reader is closed", this.#path)) : undefined;
	}

	async info(context: Context): Promise<Result<FileInfo, FileError>> {
		const early = abortResult<FileInfo>(context.abortSignal, this.#path) ?? this.#closedResult<FileInfo>();
		if (early) return early;
		try {
			const { json } = await this.#handle.request("fstat");
			return toInfo(this.#path, json as unknown as RemoteFileInfo, await remotePath(this.#handle.connection));
		} catch (error) {
			return err(toFileError(error, this.#path));
		}
	}

	async read(offset: number, length: number, context: Context): Promise<Result<Uint8Array, FileError>> {
		const early = abortResult<Uint8Array>(context.abortSignal, this.#path) ?? this.#closedResult<Uint8Array>();
		if (early) return early;
		if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
			return err(new FileError("invalid", "Offset and length must be non-negative safe integers", this.#path));
		}
		try {
			const read = await readRange(
				(at, size) => this.#handle.pread(at, size),
				offset,
				length,
				READ_CHUNK,
				() => context.abortSignal?.aborted === true,
			);
			if (read === undefined) return err(new FileError("aborted", "aborted", this.#path));
			return ok(concat(read.chunks, read.total));
		} catch (error) {
			return err(toFileError(error, this.#path));
		}
	}

	async scanLines(
		options: { startLine: number; endLine?: number },
		context: Context,
	): Promise<Result<LineScan, FileError>> {
		const early = abortResult<LineScan>(context.abortSignal, this.#path) ?? this.#closedResult<LineScan>();
		if (early) return early;
		const { startLine, endLine } = options;
		if (
			!Number.isSafeInteger(startLine) ||
			startLine < 0 ||
			(endLine !== undefined && (!Number.isSafeInteger(endLine) || endLine <= startLine))
		) {
			return err(new FileError("invalid", "Invalid line range", this.#path));
		}
		try {
			const { json } = await this.#handle.request(
				"scanLines",
				{ startLine, ...(endLine === undefined ? {} : { endLine }) },
				context.abortSignal ? { signal: context.abortSignal } : {},
			);
			return ok(json as unknown as LineScan);
		} catch (error) {
			return err(toFileError(error, this.#path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		await this.#handle.close();
	}
}

export class RemoteDirReader implements DirReader {
	readonly #handle: Handle;
	#done = false;
	#closed = false;

	constructor(handle: Handle) {
		this.#handle = handle;
	}

	async next(
		maxEntries: number,
		context: Context,
	): Promise<Result<{ entries: FileInfo[]; done: boolean }, FileError>> {
		const path = this.#handle.path;
		const aborted = abortResult<{ entries: FileInfo[]; done: boolean }>(context.abortSignal, path);
		if (aborted) return aborted;
		if (this.#closed) return err(new FileError("invalid", "Directory reader is closed", path));
		if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
			return err(new FileError("invalid", "maxEntries must be a positive safe integer", path));
		}
		const entries: FileInfo[] = [];
		try {
			const paths = await remotePath(this.#handle.connection);
			// Like `NodeDirReader`, count only entries that are part of the listing.
			while (!this.#done && entries.length < maxEntries) {
				const { json } = await this.#handle.request("readdir", { max: maxEntries - entries.length });
				const loopAbort = abortResult<{ entries: FileInfo[]; done: boolean }>(context.abortSignal, path);
				if (loopAbort) return loopAbort;
				for (const entry of json.entries as RemoteDirEntry[]) {
					const info = listedEntry(path, entry, paths);
					if (info) entries.push(info);
				}
				this.#done = json.done === true;
			}
			return ok({ entries, done: this.#done });
		} catch (error) {
			return err(toFileError(error, path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		await this.#handle.close();
	}
}

/** `NodeTextLineReader`: positional reads of a file opened like `open(path, "r")`. */
export class RemoteTextLineReader implements TextLineReader {
	readonly #handle: Handle;
	readonly #decoder = new StreamDecoder();
	#offset = 0;
	#buffered = "";
	#ended = false;
	#closed = false;

	constructor(handle: Handle) {
		this.#handle = handle;
	}

	async readLine(context: Context): Promise<Result<TextLine | undefined, FileError>> {
		const path = this.#handle.path;
		const aborted = abortResult<TextLine | undefined>(context.abortSignal, path);
		if (aborted) return aborted;
		if (this.#closed) return err(new FileError("invalid", "Text line reader is closed", path));
		try {
			let newline = this.#buffered.indexOf("\n");
			while (newline === -1 && !this.#ended) {
				const bytes = await this.#handle.pread(this.#offset, LINE_CHUNK);
				const afterReadAbort = abortResult<TextLine | undefined>(context.abortSignal, path);
				if (afterReadAbort) return afterReadAbort;
				this.#offset += bytes.length;
				this.#ended = bytes.length === 0;
				const text = this.#ended ? this.#decoder.decode() : this.#decoder.decode(bytes);
				// Only the new text is scanned, so a line longer than one read is not rescanned per read.
				const found = text.indexOf("\n");
				if (found !== -1) newline = this.#buffered.length + found;
				this.#buffered += text;
			}
			if (newline !== -1) {
				const text = this.#buffered.slice(0, newline);
				this.#buffered = this.#buffered.slice(newline + 1);
				return ok({ text, terminated: true });
			}
			if (this.#buffered.length === 0) return ok(undefined);
			const text = this.#buffered;
			this.#buffered = "";
			return ok({ text, terminated: false });
		} catch (error) {
			return err(toFileError(error, path));
		}
	}

	async close(_context: Context): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#buffered = "";
		await this.#handle.close();
	}
}
