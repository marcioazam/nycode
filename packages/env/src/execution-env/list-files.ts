import type { Context } from "@nycode/chord/context";
import {
	err,
	FileError,
	type FileKind,
	type FileListEntry,
	type FileListing,
	type ListFilesOptions,
	ok,
	type Result,
} from "@nycode/durable/env";
import type { Connection } from "../connection/connection.ts";
import { abortResult, toFileError } from "./file-errors.ts";

/** Kind bytes of `listFiles` records: `f`, `d`, `l`. */
const KINDS: Record<number, FileKind> = { 102: "file", 100: "directory", 108: "symlink" };

/**
 * The entries of a `listFiles` payload: records of a kind byte, the UTF-8 path, and a NUL. Records of an unknown kind
 * and a tail without its NUL are left out.
 */
export function parseFileListing(payload: Uint8Array): FileListEntry[] {
	const entries: FileListEntry[] = [];
	const bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.length);
	for (let start = 0; start < bytes.length; ) {
		const end = bytes.indexOf(0, start);
		if (end === -1) break;
		const kind = KINDS[bytes.readUInt8(start)];
		if (kind !== undefined) entries.push({ path: bytes.toString("utf8", start + 1, end), kind });
		start = end + 1;
	}
	return entries;
}

/**
 * `listFiles` of an absolute path through the daemon: fails with `not_supported` if the daemon does not list files
 * (a release before `listFiles`), so callers fall back to their own walk.
 */
export async function listFilesOver(
	connection: Connection,
	path: string,
	options: ListFilesOptions | undefined,
	context: Context,
): Promise<Result<FileListing, FileError>> {
	for (const key of ["maxEntries", "maxBytes", "timeoutMs"] as const) {
		const value = options?.[key];
		if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
			return err(new FileError("invalid", `${key} must be a non-negative safe integer`, path));
		}
	}
	const aborted = abortResult<FileListing>(context.abortSignal, path);
	if (aborted) return aborted;
	try {
		if (!(await connection.info(context.abortSignal)).features?.includes("listFiles")) {
			return err(new FileError("not_supported", "The nycode-env daemon does not list files; update it", path));
		}
		const { json, payload } = await connection.request(
			"listFiles",
			// Fields left undefined are not sent; the daemon applies the defaults.
			{
				path,
				hidden: options?.hidden,
				gitignore: options?.gitignore,
				exclude: options?.exclude,
				maxEntries: options?.maxEntries,
				maxBytes: options?.maxBytes,
				timeoutMs: options?.timeoutMs,
			},
			context.abortSignal ? { signal: context.abortSignal } : {},
		);
		const afterAbort = abortResult<FileListing>(context.abortSignal, path);
		if (afterAbort) return afterAbort;
		return ok({ entries: parseFileListing(payload), truncated: json.truncated === true });
	} catch (error) {
		return err(toFileError(error, path));
	}
}
