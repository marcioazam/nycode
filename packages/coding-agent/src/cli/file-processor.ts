/**
 * Process @file CLI arguments into text content and image attachments
 */

import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ImageContent } from "@nycode/ai";
import chalk from "chalk";
import { resolveReadPath } from "../core/tools/path-resolution.ts";
import { detectSupportedImageMimeTypeFromFile } from "../fs/mime.ts";
import { assertSafeLocalFilePath, readFileWithFifoGuard } from "../fs/safe-file-io.ts";
import { processImage } from "../image/image-process.ts";
import { stripBom } from "../text/bom.ts";
import { escapeXmlAttr } from "../text/xml-escape.ts";

export const MAX_CLI_TEXT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_CLI_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
export const BINARY_SNIFF_BYTES = 8192;

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Trim a byte slice to a complete UTF-8 sequence boundary so boundary cuts do not trigger false fatal errors. */
function trimIncompleteTrailingUtf8(bytes: Uint8Array): Uint8Array {
	if (bytes.length === 0) return bytes;
	let i = bytes.length - 1;
	let continuationCount = 0;
	while (i >= 0 && continuationCount < 3 && ((bytes[i] ?? 0) & 0xc0) === 0x80) {
		continuationCount++;
		i--;
	}
	if (i < 0) return bytes;
	// An ASCII byte before continuation bytes is invalid UTF-8 and stays in the sample so decoding fails.
	const lead = bytes[i] ?? 0;
	if (lead < 0x80) return bytes;
	const expectedLength = (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
	if (expectedLength > 1 && 1 + continuationCount < expectedLength) {
		return bytes.subarray(0, i);
	}
	return bytes;
}

/**
 * Inspect up to `BINARY_SNIFF_BYTES` bytes for NUL (`0x00`) or invalid UTF-8 sequences so
 * non-image binary files (`.sqlite`, `.wasm`, `.zip`, compiled binaries) are rejected cleanly.
 */
export function isLikelyBinaryBuffer(buffer: Uint8Array): boolean {
	const sample = buffer.subarray(0, Math.min(buffer.length, BINARY_SNIFF_BYTES));
	if (sample.includes(0)) return true;
	const aligned = sample.length < buffer.length ? trimIncompleteTrailingUtf8(sample) : sample;
	try {
		fatalUtf8Decoder.decode(aligned);
		return false;
	} catch {
		return true;
	}
}

export interface ProcessedFiles {
	text: string;
	images: ImageContent[];
}

export interface ProcessFileOptions {
	/** Whether to auto-resize images. Default: true */
	autoResizeImages?: boolean;
	/** Timeout in milliseconds when reading a POSIX named pipe (FIFO). Default: 20000. */
	fifoTimeoutMs?: number;
	/** Maximum allowed size for text @file attachments in bytes. Default: 5 MiB */
	maxTextBytes?: number;
	/** Maximum allowed size for image @file attachments in bytes. Default: 25 MiB */
	maxImageBytes?: number;
	/** Working directory for relative @file resolution. Default: process.cwd() */
	cwd?: string;
	/** Custom error handler (defaults to stderr + process.exit(1)). */
	onError?: (message: string) => never;
}

function defaultFail(message: string): never {
	console.error(chalk.red(`Error: ${message}`));
	process.exit(1);
}

/** Process @file arguments into text content and image attachments */
export async function processFileArguments(fileArgs: string[], options?: ProcessFileOptions): Promise<ProcessedFiles> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const maxTextBytes = options?.maxTextBytes ?? MAX_CLI_TEXT_FILE_BYTES;
	const maxImageBytes = options?.maxImageBytes ?? MAX_CLI_IMAGE_FILE_BYTES;
	const baseCwd = options?.cwd ?? process.cwd();
	const fail = options?.onError ?? defaultFail;
	let text = "";
	const images: ImageContent[] = [];

	for (const fileArg of fileArgs) {
		// Expand and resolve path (handles ~ expansion and macOS screenshot Unicode spaces)
		const absolutePath = resolve(resolveReadPath(fileArg, baseCwd));
		// The model reads this envelope: `" < > &` in a path must not close the attribute or open a tag.
		const nameAttr = escapeXmlAttr(absolutePath);

		// Validate device/proc/credential safety before opening.
		try {
			assertSafeLocalFilePath(absolutePath, "read");
		} catch (error: unknown) {
			return fail(error instanceof Error ? error.message : String(error));
		}

		// Check if file exists
		try {
			await access(absolutePath);
		} catch {
			return fail(`File not found: ${absolutePath}`);
		}

		// Check if file is empty (FIFOs report size 0 before reading and must not be skipped)
		const stats = await stat(absolutePath);
		const isFifo = stats.isFIFO();
		if (stats.size === 0 && !isFifo) {
			// Skip empty files
			continue;
		}

		const mimeType = isFifo ? undefined : await detectSupportedImageMimeTypeFromFile(absolutePath);

		if (mimeType) {
			if (stats.size > maxImageBytes) {
				fail(`Image file exceeds maximum size (${stats.size} bytes > ${maxImageBytes} bytes): ${absolutePath}`);
			}
			// Handle image file
			const content = await readFile(absolutePath);
			const processed = await processImage(content, mimeType, { autoResizeImages });

			if (!processed.ok) {
				text += `<file name="${nameAttr}">${processed.message}</file>\n`;
				continue;
			}

			const attachment: ImageContent = {
				type: "image",
				mimeType: processed.mimeType,
				data: processed.data,
			};
			images.push(attachment);

			// Add text reference to image with optional processing hints
			if (processed.hints.length > 0) {
				text += `<file name="${nameAttr}">${processed.hints.join("\n")}</file>\n`;
			} else {
				text += `<file name="${nameAttr}"></file>\n`;
			}
		} else {
			if (stats.size > maxTextBytes) {
				fail(
					`File exceeds maximum text attachment size (${stats.size} bytes > ${maxTextBytes} bytes): ${absolutePath}`,
				);
			}
			// Handle text file (with binary/invalid-UTF-8 sniff before decoding)
			let rawBytes: Buffer;
			try {
				rawBytes = isFifo
					? await readFileWithFifoGuard(
							absolutePath,
							options?.fifoTimeoutMs === undefined ? {} : { fifoTimeoutMs: options.fifoTimeoutMs },
						)
					: await readFile(absolutePath);
			} catch (error: unknown) {
				const message = error instanceof Error ? error.message : String(error);
				return fail(`Could not read file ${absolutePath}: ${message}`);
			}
			if (isLikelyBinaryBuffer(rawBytes)) {
				fail(`Binary or non-UTF-8 file cannot be attached as text: ${absolutePath}`);
			}
			const content = stripBom(rawBytes.toString("utf-8"));
			text += `<file name="${nameAttr}">\n${content}\n</file>\n`;
		}
	}

	return { text, images };
}
