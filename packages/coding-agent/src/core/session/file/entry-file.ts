import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "fs";
import { join } from "path";
import { StringDecoder } from "string_decoder";
import { normalizePath, pathsEqual, resolvePath } from "../../../fs/paths.ts";
import { parseSessionEntryLine } from "../entries/entry-parsing.ts";
import type { EntryByteLocation, FileEntry, LoadedSessionFile, SessionHeader } from "../entries/entry-types.ts";

const SESSION_READ_BUFFER_SIZE = 1024 * 1024;
const SESSION_HEADER_READ_BUFFER_SIZE = 4096;
/** Bound synchronous header discovery while allowing large cwd and custom metadata fields. */
export const MAX_SESSION_HEADER_SCAN_BYTES = 1024 * 1024;

export class SessionHeaderScanLimitError extends Error {
	constructor(filePath: string) {
		super(`Session header exceeds ${MAX_SESSION_HEADER_SCAN_BYTES}-byte scan limit: ${filePath}`);
		this.name = "SessionHeaderScanLimitError";
	}
}

function emptyLoad(fileByteSize: number): LoadedSessionFile {
	return { entries: [], locations: new Map(), fileByteSize, missingFinalNewline: false };
}

/** Read-only: this never writes, so it is safe on a file another process holds or the caller may not modify. */
export function loadEntriesFromFileWithLocations(filePath: string): LoadedSessionFile {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) return emptyLoad(0);

	const entries: FileEntry[] = [];
	const locations = new Map<string, EntryByteLocation>();
	const pendingChunks: Buffer[] = [];
	let fileOffset = 0;
	let lineStartOffset = 0;
	let missingFinalNewline = false;
	const addLine = (lineBytes: Buffer) => {
		const entry = parseSessionEntryLine(lineBytes.toString("utf8"));
		if (!entry) return;
		entries.push(entry);
		// v1 entries have no id until migrated; they are located only after a rewrite.
		if (entry.type !== "session" && typeof entry.id === "string") {
			locations.set(entry.id, { byteOffset: lineStartOffset, byteLength: lineBytes.length });
		}
	};
	const fd = openSync(resolvedFilePath, "r");
	try {
		const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);

		while (true) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;

			const chunk = buffer.subarray(0, bytesRead);
			let pos = 0;
			while (pos < bytesRead) {
				const nlIdx = chunk.indexOf(0x0a, pos);
				if (nlIdx === -1) {
					pendingChunks.push(Buffer.from(chunk.subarray(pos, bytesRead)));
					break;
				}
				addLine(
					pendingChunks.length > 0
						? Buffer.concat([...pendingChunks, chunk.subarray(pos, nlIdx)])
						: chunk.subarray(pos, nlIdx),
				);
				pendingChunks.length = 0;
				pos = nlIdx + 1;
				lineStartOffset = fileOffset + pos;
			}
			fileOffset += bytesRead;
		}

		if (pendingChunks.length > 0) {
			missingFinalNewline = true;
			addLine(Buffer.concat(pendingChunks));
		}
	} finally {
		closeSync(fd);
	}

	const header = entries[0];
	if (!header || header.type !== "session" || typeof header.id !== "string") return emptyLoad(fileOffset);
	return { entries, locations, fileByteSize: fileOffset, missingFinalNewline };
}

/** Exported for testing */
export function loadEntriesFromFile(filePath: string): FileEntry[] {
	return loadEntriesFromFileWithLocations(filePath).entries;
}

/**
 * Inspect a physical line while searching for the first parsed session entry.
 * Blank and malformed lines are skipped to match loadEntriesFromFile().
 * Returns undefined to keep scanning, null for a parsed non-header entry, or the header.
 */
function parseSessionHeaderCandidate(line: string): SessionHeader | null | undefined {
	if (!line.trim()) return undefined;
	const entry = parseSessionEntryLine(line);
	if (!entry) return undefined;
	if (entry.type !== "session" || typeof entry.id !== "string") return null;
	return entry;
}

export function readSessionHeader(filePath: string): SessionHeader | null {
	const fd = openSync(filePath, "r");
	try {
		const decoder = new StringDecoder("utf8");
		const buffer = Buffer.allocUnsafe(SESSION_HEADER_READ_BUFFER_SIZE);
		const lineChunks: string[] = [];
		let scannedBytes = 0;

		while (scannedBytes < MAX_SESSION_HEADER_SCAN_BYTES) {
			const readLength = Math.min(buffer.length, MAX_SESSION_HEADER_SCAN_BYTES - scannedBytes);
			const bytesRead = readSync(fd, buffer, 0, readLength, null);
			if (bytesRead === 0) {
				lineChunks.push(decoder.end());
				return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
			}
			scannedBytes += bytesRead;

			const chunk = decoder.write(buffer.subarray(0, bytesRead));
			let lineStart = 0;
			let newlineIndex = chunk.indexOf("\n", lineStart);
			while (newlineIndex !== -1) {
				lineChunks.push(chunk.slice(lineStart, newlineIndex));
				const header = parseSessionHeaderCandidate(lineChunks.join(""));
				if (header !== undefined) return header;
				lineChunks.length = 0;
				lineStart = newlineIndex + 1;
				newlineIndex = chunk.indexOf("\n", lineStart);
			}
			lineChunks.push(chunk.slice(lineStart));
		}

		// Probe for EOF so a final header without a newline is allowed when it ends
		// exactly at the scan limit. Any additional byte exceeds the bounded scan.
		const probe = Buffer.allocUnsafe(1);
		if (readSync(fd, probe, 0, probe.length, null) === 0) {
			lineChunks.push(decoder.end());
			return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
		}
		throw new SessionHeaderScanLimitError(filePath);
	} finally {
		closeSync(fd);
	}
}

export function readSessionHeaderForDiscovery(filePath: string): SessionHeader | null {
	try {
		return readSessionHeader(filePath);
	} catch {
		// Discovery is best-effort: unreadable or oversized files are not sessions,
		// and one corrupt file must not prevent other sessions from being found.
		return null;
	}
}

export function getSessionHeaderCwd(header: SessionHeader): string | undefined {
	const cwd: unknown = header.cwd; // legacy headers have no cwd despite the type
	return typeof cwd === "string" ? cwd : undefined;
}

export function sessionCwdMatches(cwd: string | undefined, resolvedCwd: string): boolean {
	return cwd !== undefined && cwd !== "" && pathsEqual(resolvePath(cwd), resolvedCwd);
}

/** Exported for testing */
export function findMostRecentSession(sessionDir: string, cwd?: string): string | null {
	const resolvedSessionDir = normalizePath(sessionDir);
	const resolvedCwd = cwd ? resolvePath(cwd) : undefined;
	try {
		const files = readdirSync(resolvedSessionDir)
			.filter((file) => file.endsWith(".jsonl"))
			.map((file) => join(resolvedSessionDir, file))
			.map((path) => ({ path, mtime: statSync(path).mtimeMs }))
			.sort((a, b) => b.mtime - a.mtime);

		for (const { path } of files) {
			const header = readSessionHeaderForDiscovery(path);
			if (header && (!resolvedCwd || sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd))) return path;
		}
		return null;
	} catch {
		// Directory access and stat races make recent-session discovery unavailable.
		return null;
	}
}
