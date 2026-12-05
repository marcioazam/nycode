import { randomUUID } from "crypto";
import {
	appendFileSync,
	closeSync,
	copyFileSync,
	existsSync,
	fsyncSync,
	openSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "fs";
import type { EntryByteLocation, FileEntry, SessionHeader } from "../entries/entry-types.ts";

/** Session transcripts are owner-only, whichever write path creates the file. */
const SESSION_FILE_MODE = 0o600;

interface WrittenEntries {
	/** Byte location of each non-header entry (line without its newline). */
	locations: Map<string, EntryByteLocation>;
	/** Total bytes written, header included. */
	size: number;
}

/** Write every entry as one JSONL line through `fd`, tracking where each landed. */
function writeEntriesToFd(fd: number, entries: readonly FileEntry[]): WrittenEntries {
	const locations = new Map<string, EntryByteLocation>();
	let offset = 0;
	for (const entry of entries) {
		const buf = Buffer.from(`${JSON.stringify(entry)}\n`, "utf8");
		writeFileSync(fd, buf);
		if (entry.type !== "session") {
			locations.set(entry.id, { byteOffset: offset, byteLength: buf.length - 1 });
		}
		offset += buf.length;
	}
	return { locations, size: offset };
}

/** Create a new session file holding `entries`; fails if the file exists (`wx`). */
export function createEntriesFile(path: string, entries: readonly FileEntry[]): WrittenEntries {
	const fd = openSync(path, "wx", SESSION_FILE_MODE);
	try {
		return writeEntriesToFd(fd, entries);
	} finally {
		closeSync(fd);
	}
}

/**
 * Replace the session file with `entries` through a synced temp file and an atomic rename. With
 * `backupFromVersion`, the previous file is first copied to `<file>.v<N>.bak` unless a backup exists.
 */
export function rewriteEntriesFile(
	path: string,
	entries: readonly FileEntry[],
	backupFromVersion?: number,
): WrittenEntries {
	const tmpPath = `${path}.nycode-tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
	let fd: number | undefined;
	try {
		fd = openSync(tmpPath, "wx", SESSION_FILE_MODE);
		const written = writeEntriesToFd(fd, entries);
		fsyncSync(fd);
		closeSync(fd);
		fd = undefined;
		if (backupFromVersion !== undefined && existsSync(path)) {
			const bakPath = `${path}.v${backupFromVersion}.bak`;
			if (!existsSync(bakPath)) {
				copyFileSync(path, bakPath);
			}
		}
		renameSync(tmpPath, path);
		return written;
	} catch (err) {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// Ignore close error on failed temp rewrite
			}
		}
		try {
			rmSync(tmpPath, { force: true });
		} catch {
			// Best-effort temp cleanup
		}
		throw err;
	}
}

/** Append one entry line; returns its location. `fallbackOffset` is the size to assume when the file is gone. */
export function appendEntryLine(
	path: string,
	entry: FileEntry,
	fallbackOffset: number,
): EntryByteLocation & { size: number } {
	const buf = Buffer.from(`${JSON.stringify(entry)}\n`, "utf8");
	const byteOffset = existsSync(path) ? statSync(path).size : fallbackOffset;
	appendFileSync(path, buf, { mode: SESSION_FILE_MODE });
	return { byteOffset, byteLength: buf.length - 1, size: byteOffset + buf.length };
}

/** Append the newline an interrupted writer left off, so the next line does not join a torn one. */
export function terminateLastLine(path: string): void {
	appendFileSync(path, "\n");
}

/** fsync the file, through a read-only descriptor when it cannot be opened for writing. */
export function syncFileToDisk(path: string): void {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r+");
	} catch {
		try {
			fd = openSync(path, "r");
		} catch {
			return;
		}
	}
	try {
		fsyncSync(fd);
	} catch {
		// Some virtual filesystems do not support fsync on read descriptors
	} finally {
		closeSync(fd);
	}
}

/** Read exactly the bytes of one entry line; undefined when the file is shorter than the location says. */
export function readEntrySlice(path: string, location: EntryByteLocation): string | undefined {
	const buf = Buffer.allocUnsafe(location.byteLength);
	const fd = openSync(path, "r");
	try {
		let totalRead = 0;
		while (totalRead < location.byteLength) {
			const bytesRead = readSync(
				fd,
				buf,
				totalRead,
				location.byteLength - totalRead,
				location.byteOffset + totalRead,
			);
			if (bytesRead === 0) break;
			totalRead += bytesRead;
		}
		return totalRead === location.byteLength ? buf.toString("utf8") : undefined;
	} finally {
		closeSync(fd);
	}
}

/**
 * Write a forked session file: `header` then every non-header entry of `source`, through one fd (reopening per entry
 * is slow where open/close is expensive, e.g. filesystem security monitors).
 */
export function writeForkedSessionFile(path: string, header: SessionHeader, source: readonly FileEntry[]): void {
	createEntriesFile(path, [header, ...source.filter((entry) => entry.type !== "session")]);
}
