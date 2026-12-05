import { open } from "node:fs/promises";
import { extname } from "node:path";

const IMAGE_TYPE_SNIFF_BYTES = 4100;
const FILE_KIND_SNIFF_BYTES = 8192;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The media type without parameters, lowercased: `Image/PNG; charset=x` -> `image/png`. */
export function baseMimeType(mimeType: string): string {
	return mimeType.split(";")[0]?.trim().toLowerCase() ?? mimeType.toLowerCase();
}

export type SniffedFileKind =
	| { kind: "image"; mime: string }
	| { kind: "pdf" }
	| { kind: "binary"; reason: string }
	| { kind: "text"; encoding: "utf8" | "utf16le" | "utf16be" };

const BINARY_MAGIC_SIGNATURES: ReadonlyArray<{ bytes: readonly number[]; reason: string }> = [
	{ bytes: [0x7f, 0x45, 0x4c, 0x46], reason: "ELF binary" },
	{ bytes: [0xfe, 0xed, 0xfa, 0xce], reason: "Mach-O binary" },
	{ bytes: [0xfe, 0xed, 0xfa, 0xcf], reason: "Mach-O binary" },
	{ bytes: [0xce, 0xfa, 0xed, 0xfe], reason: "Mach-O binary" },
	{ bytes: [0xcf, 0xfa, 0xed, 0xfe], reason: "Mach-O binary" },
	{ bytes: [0xca, 0xfe, 0xba, 0xbe], reason: "Mach-O/Java binary" },
	{ bytes: [0xbe, 0xba, 0xfe, 0xca], reason: "Mach-O binary" },
	{ bytes: [0x50, 0x4b, 0x03, 0x04], reason: "ZIP archive" },
	{ bytes: [0x50, 0x4b, 0x05, 0x06], reason: "ZIP archive" },
	{ bytes: [0x50, 0x4b, 0x07, 0x08], reason: "ZIP archive" },
	{ bytes: [0x1f, 0x8b], reason: "gzip archive" },
	{ bytes: [0x42, 0x5a, 0x68], reason: "bzip2 archive" },
	{ bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], reason: "xz archive" },
	{ bytes: [0x28, 0xb5, 0x2f, 0xfd], reason: "zstd archive" },
	{ bytes: [0x00, 0x61, 0x73, 0x6d], reason: "WebAssembly binary" },
	{ bytes: [0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31], reason: "macOS DS_Store" },
];

const PE_EXTENSIONS = new Set([".exe", ".dll", ".sys", ".ocx"]);

function isPeExecutable(head: Uint8Array, ext?: string): boolean {
	if (!startsWithAscii(head, 0, "MZ")) return false;
	if (ext && PE_EXTENSIONS.has(ext.toLowerCase())) return true;
	if (head.length < 0x40) return false;
	const peOffset = readUint32LE(head, 0x3c);
	return (
		peOffset >= 0x40 && peOffset + 4 <= head.length && startsWith(head.subarray(peOffset), [0x50, 0x45, 0x00, 0x00])
	);
}

export function sniffBufferKind(head: Uint8Array, ext?: string): SniffedFileKind {
	// 1. Image magic bytes
	const imageMime = detectSupportedImageMimeType(head);
	if (imageMime) {
		return { kind: "image", mime: imageMime };
	}

	// 2. PDF header
	if (startsWithAscii(head, 0, "%PDF-")) {
		return { kind: "pdf" };
	}

	// 3. Known binary magic signatures
	if (startsWithAscii(head, 0, "SQLite format 3\0")) {
		return { kind: "binary", reason: "SQLite database" };
	}
	for (const sig of BINARY_MAGIC_SIGNATURES) {
		if (startsWith(head, sig.bytes)) {
			return { kind: "binary", reason: sig.reason };
		}
	}
	if (isPeExecutable(head, ext)) {
		return { kind: "binary", reason: "PE executable" };
	}
	if (startsWithAscii(head, 0, "ARROW1")) {
		return { kind: "binary", reason: "Apache Arrow" };
	}
	if (ext?.toLowerCase() === ".parquet" && startsWithAscii(head, 0, "PAR1")) {
		return { kind: "binary", reason: "Apache Parquet" };
	}

	// 4. UTF-32 / UTF-16 BOM at offset 0 BEFORE null-byte check
	if (head.length >= 4 && head[0] === 0xff && head[1] === 0xfe && head[2] === 0x00 && head[3] === 0x00) {
		return { kind: "binary", reason: "UTF-32 LE" };
	}
	if (head.length >= 4 && head[0] === 0x00 && head[1] === 0x00 && head[2] === 0xfe && head[3] === 0xff) {
		return { kind: "binary", reason: "UTF-32 BE" };
	}
	if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
		return { kind: "text", encoding: "utf16le" };
	}
	if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) {
		return { kind: "text", encoding: "utf16be" };
	}

	// 5. Null byte or > 30% ASCII control bytes (< 0x20 excluding \t \n \f \r \x1b).
	// Never count bytes >= 0x80 as control bytes (UTF-8 multi-byte / invalid UTF-8 sequences).
	if (head.length > 0) {
		let controlBytes = 0;
		for (const byte of head) {
			if (byte === 0x00) {
				return { kind: "binary", reason: "null-bytes" };
			}
			if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x1b) {
				controlBytes++;
			}
		}
		if (controlBytes / head.length > 0.3) {
			return { kind: "binary", reason: "control-bytes" };
		}
	}

	return { kind: "text", encoding: "utf8" };
}

export async function sniffFileKind(filePath: string): Promise<SniffedFileKind> {
	const fileHandle = await open(filePath, "r");
	try {
		const buffer = Buffer.alloc(FILE_KIND_SNIFF_BYTES);
		const { bytesRead } = await fileHandle.read(buffer, 0, FILE_KIND_SNIFF_BYTES, 0);
		return sniffBufferKind(buffer.subarray(0, bytesRead), extname(filePath));
	} finally {
		await fileHandle.close();
	}
}

export function detectSupportedImageMimeType(buffer: Uint8Array): string | null {
	if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
		return buffer[3] === 0xf7 ? null : "image/jpeg";
	}
	if (startsWith(buffer, PNG_SIGNATURE)) {
		return isPng(buffer) && !isAnimatedPng(buffer) ? "image/png" : null;
	}
	if (startsWithAscii(buffer, 0, "GIF87a") || startsWithAscii(buffer, 0, "GIF89a")) {
		return "image/gif";
	}
	if (startsWithAscii(buffer, 0, "RIFF") && startsWithAscii(buffer, 8, "WEBP")) {
		return "image/webp";
	}
	if (startsWithAscii(buffer, 0, "BM") && isBmp(buffer)) {
		return "image/bmp";
	}
	return null;
}

export async function detectSupportedImageMimeTypeFromFile(filePath: string): Promise<string | null> {
	const fileHandle = await open(filePath, "r");
	try {
		const buffer = Buffer.alloc(IMAGE_TYPE_SNIFF_BYTES);
		const { bytesRead } = await fileHandle.read(buffer, 0, IMAGE_TYPE_SNIFF_BYTES, 0);
		return detectSupportedImageMimeType(buffer.subarray(0, bytesRead));
	} finally {
		await fileHandle.close();
	}
}

function isPng(buffer: Uint8Array): boolean {
	return (
		buffer.length >= 16 && readUint32BE(buffer, PNG_SIGNATURE.length) === 13 && startsWithAscii(buffer, 12, "IHDR")
	);
}

function isAnimatedPng(buffer: Uint8Array): boolean {
	let offset = PNG_SIGNATURE.length;
	while (offset + 8 <= buffer.length) {
		const chunkLength = readUint32BE(buffer, offset);
		const chunkTypeOffset = offset + 4;
		if (startsWithAscii(buffer, chunkTypeOffset, "acTL")) return true;
		if (startsWithAscii(buffer, chunkTypeOffset, "IDAT")) return false;

		const nextOffset = offset + 8 + chunkLength + 4;
		if (nextOffset <= offset || nextOffset > buffer.length) return false;
		offset = nextOffset;
	}
	return false;
}

function isBmp(buffer: Uint8Array): boolean {
	if (buffer.length < 26) return false;

	const declaredFileSize = readUint32LE(buffer, 2);
	const pixelDataOffset = readUint32LE(buffer, 10);
	const dibHeaderSize = readUint32LE(buffer, 14);
	if (declaredFileSize !== 0 && declaredFileSize < 26) return false;
	if (pixelDataOffset < 14 + dibHeaderSize) return false;
	if (declaredFileSize !== 0 && pixelDataOffset >= declaredFileSize) return false;

	let colorPlanes: number;
	let bitsPerPixel: number;
	if (dibHeaderSize === 12) {
		colorPlanes = readUint16LE(buffer, 22);
		bitsPerPixel = readUint16LE(buffer, 24);
	} else if (dibHeaderSize >= 40 && dibHeaderSize <= 124) {
		if (buffer.length < 30) return false;
		colorPlanes = readUint16LE(buffer, 26);
		bitsPerPixel = readUint16LE(buffer, 28);
	} else {
		return false;
	}

	return colorPlanes === 1 && [1, 4, 8, 16, 24, 32].includes(bitsPerPixel);
}

function readUint16LE(buffer: Uint8Array, offset: number): number {
	return (buffer[offset] ?? 0) + ((buffer[offset + 1] ?? 0) << 8);
}

function readUint32BE(buffer: Uint8Array, offset: number): number {
	return (
		(buffer[offset] ?? 0) * 0x1000000 +
		((buffer[offset + 1] ?? 0) << 16) +
		((buffer[offset + 2] ?? 0) << 8) +
		(buffer[offset + 3] ?? 0)
	);
}

function readUint32LE(buffer: Uint8Array, offset: number): number {
	return (
		(buffer[offset] ?? 0) +
		((buffer[offset + 1] ?? 0) << 8) +
		((buffer[offset + 2] ?? 0) << 16) +
		(buffer[offset + 3] ?? 0) * 0x1000000
	);
}

function startsWith(buffer: Uint8Array, bytes: readonly number[]): boolean {
	if (buffer.length < bytes.length) return false;
	return bytes.every((byte, index) => buffer[index] === byte);
}

function startsWithAscii(buffer: Uint8Array, offset: number, text: string): boolean {
	if (buffer.length < offset + text.length) return false;
	for (let index = 0; index < text.length; index++) {
		if (buffer[offset + index] !== text.charCodeAt(index)) return false;
	}
	return true;
}
