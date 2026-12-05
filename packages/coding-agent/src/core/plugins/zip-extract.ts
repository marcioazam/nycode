/**
 * Clean-room ZIP extractor and SHA-256 verifier built strictly on Node built-ins
 * (`node:zlib`, `node:crypto`, `node:fs`, `node:path`).
 *
 * Security invariants:
 * - Rejects zip-slip (`..`, absolute paths, drive prefixes, NUL bytes, symlink escapes).
 * - Rejects symlink entries (Unix mode `0o120000`).
 * - Rejects zip bombs (file count cap, uncompressed byte cap, compression ratio cap).
 * - Verifies CRC-32 and uncompressed sizes on every entry.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const UNIX_IFMT = 0o170000;
const UNIX_IFLNK = 0o120000;

export interface ZipExtractOptions {
	maxFiles?: number;
	maxTotalBytes?: number;
	maxCompressionRatio?: number;
}

export interface ZipExtractResult {
	extractedFiles: string[];
	totalBytes: number;
}

const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_RATIO = 100;

/** Precomputed IEEE 802.3 CRC-32 table. */
const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

export function crc32(data: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of data) {
		const entry = CRC32_TABLE[(crc ^ byte) & 0xff];
		if (entry === undefined) continue;
		crc = entry ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

export function computeSha256(data: Buffer): string {
	return crypto.createHash("sha256").update(data).digest("hex");
}

export function verifySha256(data: Buffer, expectedHex: string): void {
	const normalized = expectedHex.trim().toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(normalized)) {
		throw new Error(`Invalid SHA-256 digest format: "${expectedHex}"`);
	}
	const actual = computeSha256(data);
	const a = Buffer.from(actual, "hex");
	const b = Buffer.from(normalized, "hex");
	if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
		throw new Error(`SHA-256 mismatch: expected ${normalized}, got ${actual}`);
	}
}

function findEocdOffset(buf: Buffer): number {
	const minOffset = Math.max(0, buf.length - 65_557);
	for (let offset = buf.length - 22; offset >= minOffset; offset--) {
		if (buf.readUInt32LE(offset) === SIG_EOCD) {
			const commentLength = buf.readUInt16LE(offset + 20);
			if (offset + 22 + commentLength === buf.length) {
				return offset;
			}
		}
	}
	throw new Error("Invalid ZIP archive: End of Central Directory record not found");
}

function assertSafeEntryPath(rawName: string, destRoot: string): string {
	if (rawName.includes("\0")) {
		throw new Error(`Unsafe ZIP entry containing NUL byte: "${rawName}"`);
	}
	const normalized = rawName.replaceAll("\\", "/");
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
		throw new Error(`Unsafe absolute ZIP entry path: "${rawName}"`);
	}
	const segments = normalized.split("/").filter((s) => s.length > 0);
	for (const segment of segments) {
		if (segment === "..") {
			throw new Error(`Zip-slip path traversal rejected: "${rawName}"`);
		}
	}
	const target = path.resolve(destRoot, ...segments);
	const rel = path.relative(destRoot, target);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new Error(`Zip-slip path escape rejected: "${rawName}"`);
	}
	return target;
}

function assertNoSymlinkAncestors(destRoot: string, targetPath: string): void {
	let current = targetPath;
	while (current !== destRoot && current.length > destRoot.length) {
		const stat = fs.lstatSync(current, { throwIfNoEntry: false });
		if (stat?.isSymbolicLink()) {
			throw new Error(`Refusing to extract through symlink: "${current}"`);
		}
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}
}

export function extractZipSafe(zipBuffer: Buffer, destDir: string, options: ZipExtractOptions = {}): ZipExtractResult {
	const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
	const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
	const maxRatio = options.maxCompressionRatio ?? DEFAULT_MAX_RATIO;

	const destRoot = path.resolve(destDir);
	fs.mkdirSync(destRoot, { recursive: true, mode: 0o700 });

	const eocdOffset = findEocdOffset(zipBuffer);
	const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
	const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
	const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

	if (totalEntries > maxFiles) {
		throw new Error(`ZIP bomb rejected: ${totalEntries} entries exceeds limit ${maxFiles}`);
	}
	if (cdOffset + cdSize > zipBuffer.length) {
		throw new Error("Invalid ZIP archive: central directory extends past end of file");
	}

	const extractedFiles: string[] = [];
	const cdEnd = cdOffset + cdSize;
	let totalBytes = 0;
	let cursor = cdOffset;

	for (let i = 0; i < totalEntries; i++) {
		if (cursor + 46 > cdEnd || zipBuffer.readUInt32LE(cursor) !== SIG_CENTRAL) {
			throw new Error("Invalid ZIP archive: corrupt central directory header");
		}
		const method = zipBuffer.readUInt16LE(cursor + 10);
		const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
		const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
		const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
		const nameLength = zipBuffer.readUInt16LE(cursor + 28);
		const extraLength = zipBuffer.readUInt16LE(cursor + 30);
		const commentLength = zipBuffer.readUInt16LE(cursor + 32);
		const externalAttr = zipBuffer.readUInt32LE(cursor + 38);
		const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

		const entryEnd = cursor + 46 + nameLength + extraLength + commentLength;
		if (entryEnd > cdEnd) {
			throw new Error("Invalid ZIP archive: central directory entry extends past central directory");
		}
		const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf-8");
		cursor = entryEnd;

		// Reject symlink entries
		const unixMode = (externalAttr >>> 16) & UNIX_IFMT;
		if (unixMode === UNIX_IFLNK) {
			throw new Error(`Symlink entry rejected in ZIP archive: "${rawName}"`);
		}

		// Zip bomb checks
		if (totalBytes + uncompressedSize > maxTotalBytes) {
			throw new Error(`ZIP bomb rejected: uncompressed size exceeds ${maxTotalBytes} bytes`);
		}
		if (compressedSize > 0 && uncompressedSize > 1024 * 1024 && uncompressedSize / compressedSize > maxRatio) {
			throw new Error(`ZIP bomb rejected: compression ratio exceeds ${maxRatio}x for "${rawName}"`);
		}

		const targetPath = assertSafeEntryPath(rawName, destRoot);
		if (rawName.endsWith("/") || rawName.endsWith("\\")) {
			assertNoSymlinkAncestors(destRoot, targetPath);
			fs.mkdirSync(targetPath, { recursive: true });
			continue;
		}
		if (targetPath === destRoot) {
			throw new Error(`Unsafe ZIP entry resolves to archive root: "${rawName}"`);
		}

		if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== SIG_LOCAL) {
			throw new Error(`Invalid ZIP local header for "${rawName}"`);
		}
		const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
		const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
		const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
		const dataEnd = dataStart + compressedSize;
		if (dataEnd > zipBuffer.length) {
			throw new Error(`Truncated ZIP entry data for "${rawName}"`);
		}

		const compressed = zipBuffer.subarray(dataStart, dataEnd);
		let content: Buffer;
		if (method === 0) {
			content = compressed;
		} else if (method === 8) {
			content = zlib.inflateRawSync(compressed, { maxOutputLength: maxTotalBytes - totalBytes });
		} else {
			throw new Error(`Unsupported ZIP compression method ${method} for "${rawName}"`);
		}

		if (content.length !== uncompressedSize) {
			throw new Error(`ZIP entry size mismatch for "${rawName}"`);
		}
		if (crc32(content) !== expectedCrc) {
			throw new Error(`ZIP entry CRC-32 mismatch for "${rawName}"`);
		}

		totalBytes += content.length;
		if (totalBytes > maxTotalBytes) {
			throw new Error(`ZIP bomb rejected: extracted size exceeds ${maxTotalBytes} bytes`);
		}

		const parentDir = path.dirname(targetPath);
		assertNoSymlinkAncestors(destRoot, parentDir);
		fs.mkdirSync(parentDir, { recursive: true });
		assertNoSymlinkAncestors(destRoot, targetPath);
		fs.writeFileSync(targetPath, content);
		extractedFiles.push(path.relative(destRoot, targetPath));
	}

	return { extractedFiles, totalBytes };
}

export interface ZipBuildEntry {
	path: string;
	data: Buffer | string;
	/** Optional Unix mode bits (e.g. `0o100644` regular file, `0o120777` symlink). */
	unixMode?: number;
	compress?: boolean;
}

/** Build a valid ZIP archive buffer in memory (used for packaging and test fixtures). */
export function createZipBuffer(entries: readonly ZipBuildEntry[]): Buffer {
	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.path, "utf-8");
		const rawData = typeof entry.data === "string" ? Buffer.from(entry.data, "utf-8") : entry.data;
		const useDeflate = entry.compress !== false && rawData.length > 0;
		const payload = useDeflate ? zlib.deflateRawSync(rawData) : rawData;
		const method = useDeflate ? 8 : 0;
		const checksum = crc32(rawData);
		const externalAttr = (((entry.unixMode ?? 0o100644) & 0xffff) << 16) >>> 0;

		const local = Buffer.alloc(30 + nameBuf.length);
		local.writeUInt32LE(SIG_LOCAL, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(rawData.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		local.writeUInt16LE(0, 28);
		nameBuf.copy(local, 30);

		const central = Buffer.alloc(46 + nameBuf.length);
		central.writeUInt32LE(SIG_CENTRAL, 0);
		central.writeUInt16LE(0x0314, 4); // Unix creator
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(checksum, 16);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(rawData.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt16LE(0, 30);
		central.writeUInt16LE(0, 32);
		central.writeUInt16LE(0, 34);
		central.writeUInt16LE(0, 36);
		central.writeUInt32LE(externalAttr, 38);
		central.writeUInt32LE(offset, 42);
		nameBuf.copy(central, 46);

		localParts.push(local, payload);
		centralParts.push(central);
		offset += local.length + payload.length;
	}

	const centralDir = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(SIG_EOCD, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, centralDir, eocd]);
}
