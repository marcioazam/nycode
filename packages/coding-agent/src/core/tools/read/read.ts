import type { ImageContent, ModelImageResizeOptions, TextContent } from "@nycode/ai";
import { constants } from "fs";
import { access as fsAccess, open as fsOpen, readFile as fsReadFile, stat as fsStat } from "fs/promises";
import { type Static, Type } from "typebox";
import { TextDecoder } from "util";
import { detectSupportedImageMimeTypeFromFile, sniffBufferKind, sniffFileKind } from "../../../fs/mime.ts";
import { assertSafeLocalFilePath, isFifoPath, readFileWithFifoGuard } from "../../../fs/safe-file-io.ts";
import { processImage } from "../../../image/image-process.ts";
import type { ExtensionContext, ToolDefinition } from "../../extensions/types.ts";
import { readStructured, structuredReadEnabled } from "../../structured-read/index.ts";
import { resolveReadPathAsync } from "../path-resolution.ts";
import { readRenderers } from "../renderers/read.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationOptions,
	type TruncationResult,
	truncateHead,
} from "../truncate.ts";
import {
	type FileReadState,
	type FileStamp,
	hasVisibleUnchangedRead,
	readBeforeEditEnabled,
	recordRead,
} from "./file-read-state.ts";
import { readPdfFile } from "./read-pdf.ts";

const LARGE_FILE_PREFLIGHT_BYTES = 10 * 1024 * 1024; // 10 MiB
const ALLOW_LARGE_MAX_BYTES = 400 * 1024; // 400 KiB
const ALLOW_LARGE_MAX_LINES = 10_000;

const readSchema = Type.Object({
	path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
	pages: Type.Optional(
		Type.String({ description: 'Page range for PDF files (e.g. "1-5", "3", "10-20"; max 20 pages per call)' }),
	),
	allow_large: Type.Optional(
		Type.Boolean({
			description:
				"Allow reading text slices from files larger than 10 MiB when explicit offset and limit are provided, or raise truncation limits when context space allows",
		}),
	),
});

export const readToolSystemPromptContribution = {
	snippet: "Read file contents",
	guidelines: ["Use read to examine files instead of cat or sed."],
} as const;

export type ReadToolInput = Static<typeof readSchema>;

/**
 * Result for programmatic callers such as codemode scripts: the text for text files, and an image
 * block for images that codemode's `image()` accepts. `note` is the text that goes with the image,
 * such as resize hints. Property descriptions are left out so the type stays on one line in tool
 * descriptions.
 */
const readOutputSchema = Type.Union([
	Type.String(),
	Type.Object({ type: Type.Literal("image"), data: Type.String(), mimeType: Type.String(), note: Type.String() }),
]);

export type ReadToolOutput = Static<typeof readOutputSchema>;

export interface ReadToolDetails {
	truncation?: TruncationResult;
	/**
	 * Id of the model that was selected when the image was read, if it has no image input. Shown to the user only:
	 * the model gets nycode-ai's placeholder per request, so the stored result stays right after a model switch.
	 */
	imageUnsupportedByModel?: string;
	/** Lines shown (1-indexed, inclusive) of a text read; never sent to the model. Used by read-supersede. */
	range?: ReadRange;
}

/** Which lines of which file a text read returned. */
export interface ReadRange {
	absolutePath: string;
	startLine: number;
	endLine: number;
	totalLines: number;
}

/**
 * Pluggable operations for the read tool.
 * Override these to delegate file reading to remote systems (for example SSH).
 */
export interface ReadOperations {
	/** Read file contents as a Buffer */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** Check if file is readable (throw if not) */
	access: (absolutePath: string) => Promise<void>;
	/** Detect image MIME type, return null or undefined for non-images */
	detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
	/**
	 * Stream file contents in chunks. When present, text files are read through it and only the lines
	 * that will be shown are kept in memory; otherwise readFile loads the whole file. Stop reading when
	 * the signal aborts; the read tool also stops consuming the stream then.
	 */
	createReadStream?: (absolutePath: string, options: { signal?: AbortSignal }) => AsyncIterable<Uint8Array>;
	/** Modification time and size, for read dedup and read-before-edit. Without it reads are not recorded. */
	stat?: (absolutePath: string) => Promise<FileStamp>;
}

const defaultReadOperations: ReadOperations = {
	readFile: (path) => fsReadFile(path),
	createReadStream: readLocalFileChunks,
	access: (path) => fsAccess(path, constants.R_OK),
	detectImageMimeType: detectSupportedImageMimeTypeFromFile,
	stat: async (path) => {
		const stats = await fsStat(path);
		return { mtimeMs: stats.mtimeMs, size: stats.size };
	},
};

/**
 * Stream a local file the way fs.readFile reads it: a regular file up to its size when opened, so text
 * appended during the read is not counted and a growing file still ends; a file reporting size 0 (such
 * as /proc files) and other file types until EOF. Abort is left to the read tool, which stops consuming
 * the stream when its signal aborts; leaving its loop closes the stream.
 */
async function* readLocalFileChunks(path: string): AsyncIterable<Uint8Array> {
	const handle = await fsOpen(path, "r");
	try {
		const stats = await handle.stat();
		const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
		// No signal for the stream: one that aborts before the stream's iterator attaches makes the stream
		// emit an 'error' no listener handles, which crashes the process (#11956).
		yield* handle.createReadStream({ end, autoClose: false });
	} finally {
		await handle.close();
	}
}

export interface ReadToolOptions {
	/** Whether to auto-resize images. Default: true */
	autoResizeImages?: boolean;
	/** Fallback resize profile when the execution context has no model metadata. */
	resizeOptions?: ModelImageResizeOptions;
	/** Custom operations for file reading. Default: local filesystem */
	operations?: ReadOperations;
	/** Timeout in milliseconds when reading a POSIX named pipe (FIFO). Default: 20000. */
	fifoTimeoutMs?: number;
	/** Optional per-session read tracker shared with edit/write tools. */
	fileReadState?: FileReadState;
	/**
	 * Answer a repeat read of an unchanged file range with a short stub while the earlier result is still in
	 * context (ZCode audit finding 09). Default: `NYCODE_READ_DEDUP=1`, off until evaluated.
	 */
	dedupUnchanged?: boolean;
}

/**
 * Prefix each line of `text` with its 1-indexed right-aligned line number and a tab separator.
 * Returns `""` for empty input so empty files do not gain a synthetic line.
 */
export function formatNumberedLines(text: string, startLine: number): string {
	if (text === "") return "";
	const lines = text.split("\n");
	const width = String(startLine + lines.length - 1).length;
	return lines.map((line, i) => `${String(startLine + i).padStart(width, " ")}\t${line}`).join("\n");
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function decodeTextBuffer(buffer: Buffer, encoding: "utf8" | "utf16le" | "utf16be"): string {
	if (encoding === "utf16le") {
		const payload = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe ? buffer.subarray(2) : buffer;
		return payload.toString("utf16le");
	}
	if (encoding === "utf16be") {
		const payload = buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff ? buffer.subarray(2) : buffer;
		const usableLength = payload.length - (payload.length % 2);
		const copy = Buffer.from(payload.subarray(0, usableLength));
		copy.swap16();
		return copy.toString("utf16le");
	}
	return buffer.toString("utf-8");
}

const UTF16_NOTE = "\n\n[decoded from UTF-16]";

function resolveReadLimits(
	allowLarge: boolean | undefined,
	ctx: ExtensionContext | undefined,
): { maxLines: number; maxBytes: number } {
	if (!allowLarge) {
		return { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES };
	}
	const usage = ctx?.getContextUsage?.();
	if (usage && usage.contextWindow > 0) {
		const usedTokens = usage.tokens ?? 0;
		const remainingTokens = Math.max(0, usage.contextWindow - usedTokens);
		const dynamicBytes = Math.min(Math.floor(remainingTokens * 0.4 * 4), ALLOW_LARGE_MAX_BYTES);
		return {
			maxLines: ALLOW_LARGE_MAX_LINES,
			maxBytes: Math.max(DEFAULT_MAX_BYTES, dynamicBytes),
		};
	}
	return { maxLines: ALLOW_LARGE_MAX_LINES, maxBytes: ALLOW_LARGE_MAX_BYTES };
}

/** Text a repeat read of an unchanged range gets instead of the content. */
export const READ_UNCHANGED_STUB =
	"[File unchanged since your earlier read of this path and range (same mtime and size); that result is still in your context. Refer to it instead of reading again.]";

/** The image block and its note, or the text for text files and images that could not be processed. */
function toReadOutput(content: (TextContent | ImageContent)[]): ReadToolOutput {
	const text = content.find((block) => block.type === "text")?.text ?? "";
	const image = content.find((block) => block.type === "image");
	return image ? { type: "image", data: image.data, mimeType: image.mimeType, note: text } : text;
}

/** The lines a read shows, with the file's line count; line counts follow `text.split("\n")`. */
interface SelectedLines {
	totalFileLines: number;
	truncation: TruncationResult;
	/** Bytes of the first selected line, for the notice when it alone exceeds the byte limit. */
	firstLineBytes: number;
}

/**
 * Whether a range can be streamed. Other values (fractional, negative limit) keep the whole-file path,
 * whose array slicing defines what they select, for example limit -1 as all lines but the last.
 */
function isStreamableRange(offset: number | undefined, limit: number | undefined): boolean {
	return (
		(offset === undefined || Number.isInteger(offset)) &&
		(limit === undefined || (Number.isInteger(limit) && limit >= 0))
	);
}

/** Select lines from decoded text in memory. */
function selectLinesFromText(
	text: string,
	startLine: number,
	limit: number | undefined,
	truncationOptions?: TruncationOptions,
): SelectedLines {
	const allLines = text.split("\n");
	const endLine = limit === undefined ? undefined : Math.min(startLine + limit, allLines.length);
	const truncation = truncateHead(allLines.slice(startLine, endLine).join("\n"), truncationOptions);
	const firstLineBytes = truncation.firstLineExceedsLimit ? Buffer.byteLength(allLines[startLine] ?? "", "utf-8") : 0;
	return { totalFileLines: allLines.length, truncation, firstLineBytes };
}

/** Select lines from a whole file in memory: for operations without createReadStream and unusual ranges. */
function selectLinesFromBuffer(
	buffer: Buffer,
	startLine: number,
	limit: number | undefined,
	encoding: "utf8" | "utf16le" | "utf16be",
	truncationOptions?: TruncationOptions,
): SelectedLines {
	return selectLinesFromText(decodeTextBuffer(buffer, encoding), startLine, limit, truncationOptions);
}

/**
 * Select lines from a file read in chunks. Only lines truncateHead can show are stored; the rest are
 * counted, so memory does not grow with the file. Stops reading when the signal aborts.
 */
async function selectLinesFromStream(
	chunks: AsyncIterable<Uint8Array>,
	startLine: number,
	limit: number | undefined,
	signal: AbortSignal | undefined,
	limits: { maxLines: number; maxBytes: number },
	sniffFirstChunk: { path: string } | undefined,
): Promise<SelectedLines> {
	const endLine = limit === undefined ? Number.POSITIVE_INFINITY : startLine + limit;
	// Non-fatal UTF-8 that keeps a byte order mark decodes like Buffer.toString("utf-8").
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const storedLines: string[] = [];
	let storedBytes = 0;
	let storedPastCaps = false;
	let line = 0;
	let selectedLines = 0;
	let selectedBytes = 0;
	let firstLineBytes = 0;
	let lastLineEmpty = true;
	// The selected line being read: its text, while it is stored, and its size.
	let pieces: string[] | undefined = [];
	let lineBytes = 0;
	let lineHasText = false;

	const appendToLine = (text: string, start: number, end: number) => {
		lineHasText = true;
		if (!pieces) return;
		const piece = text.slice(start, end);
		// A line over the byte cap is never shown, and a first line over it is only measured: never store
		// all of a 1 GB line.
		if (lineBytes <= limits.maxBytes) pieces.push(piece);
		lineBytes += Buffer.byteLength(piece, "utf-8");
	};
	const finishLine = () => {
		if (pieces) {
			if (selectedLines === 0) firstLineBytes = lineBytes;
			// Storing continues one line past the caps: truncateHead ignores a trailing empty line, so the
			// line after the cap must be there for it to decide truncation as for the full text.
			if (storedLines.length > limits.maxLines || storedBytes > limits.maxBytes) storedPastCaps = true;
			const text = pieces.join("");
			storedBytes += Buffer.byteLength(text, "utf-8") + (storedLines.length > 0 ? 1 : 0);
			storedLines.push(text);
		}
		selectedLines++;
		lastLineEmpty = !lineHasText;
		pieces = storedPastCaps ? undefined : [];
		lineBytes = 0;
		lineHasText = false;
	};
	const select = (text: string) => {
		let position = 0;
		// Start of the selected text in this piece, measured as a whole: the joined lines' size.
		let selectionStart = -1;
		while (true) {
			const selected = line >= startLine && line < endLine;
			if (selected && selectionStart === -1) selectionStart = position;
			const newline = text.indexOf("\n", position);
			const end = newline === -1 ? text.length : newline;
			if (selected && end > position) appendToLine(text, position, end);
			if (newline === -1) break;
			if (selected) {
				finishLine();
				if (line + 1 === endLine) {
					selectedBytes += Buffer.byteLength(text.slice(selectionStart, newline), "utf-8");
					selectionStart = -1;
				}
			}
			line++;
			position = newline + 1;
		}
		if (selectionStart !== -1) selectedBytes += Buffer.byteLength(text.slice(selectionStart), "utf-8");
	};

	let pendingSniff = sniffFirstChunk;
	for await (const chunk of chunks) {
		// Leaving the loop closes the stream.
		if (signal?.aborted) throw new Error("Operation aborted");
		if (pendingSniff && chunk.length > 0) {
			const { path } = pendingSniff;
			pendingSniff = undefined;
			if (chunk.length >= 4 || chunk.includes(0)) {
				const kind = sniffBufferKind(chunk.subarray(0, 8192));
				if (kind.kind === "binary") {
					throw new Error(
						`Cannot read binary file "${path}" (${kind.reason}). Use a dedicated tool or bash to inspect it.`,
					);
				}
				if (kind.kind === "pdf") {
					throw new Error(`Cannot read PDF file "${path}" through streaming operations.`);
				}
			}
		}
		select(decoder.decode(chunk, { stream: true }));
	}
	select(decoder.decode());
	if (line >= startLine && line < endLine) finishLine();
	const truncation: TruncationResult = {
		...truncateHead(storedLines.join("\n"), limits),
		// truncateHead's counts for the joined selected lines, which drop a trailing empty line.
		totalLines: selectedBytes === 0 ? 0 : selectedLines - (lastLineEmpty ? 1 : 0),
		totalBytes: selectedBytes,
	};
	return { totalFileLines: line + 1, truncation, firstLineBytes };
}

export function createReadToolDefinition(
	cwd: string,
	options?: ReadToolOptions,
): ToolDefinition<typeof readSchema, ReadToolDetails | undefined> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const fallbackResizeOptions = options?.resizeOptions;
	const useLocalGuards = options?.operations === undefined;
	const fifoTimeoutMs = options?.fifoTimeoutMs;
	const fileReadState = options?.fileReadState;
	const ops = options?.operations ?? defaultReadOperations;
	const dedup = options?.dedupUnchanged ?? process.env.NYCODE_READ_DEDUP === "1";
	return {
		name: "read",
		label: "read",
		description: `Read the contents of a file. Supports text files (returned with 1-indexed line numbers for reference; line numbers are not part of the file), images (jpg, png, gif, webp, bmp), and PDF files (use pages e.g. "1-5", max 20 pages per call). For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files, or allow_large: true when more context is needed.`,
		promptSnippet: readToolSystemPromptContribution.snippet,
		promptGuidelines: [...readToolSystemPromptContribution.guidelines],
		parameters: readSchema,
		outputSchema: readOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			toolCallId,
			{ path, offset, limit, pages, allow_large }: ReadToolInput,
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			return new Promise<{
				content: (TextContent | ImageContent)[];
				details: ReadToolDetails | undefined;
				structuredContent: ReadToolOutput;
			}>((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}
				let aborted = false;
				const onAbort = () => {
					aborted = true;
					reject(new Error("Operation aborted"));
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				void (async () => {
					try {
						// db.sqlite:table, data.json?q=.path, pkg.zip:member (audit finding 23, opt-in).
						const structured = structuredReadEnabled()
							? await readStructured(path, (file) => resolveReadPathAsync(file, ctx?.cwd || cwd), {
									...(offset === undefined ? {} : { offset }),
									...(limit === undefined ? {} : { limit }),
								})
							: undefined;
						if (structured !== undefined) {
							if (aborted) return;
							signal?.removeEventListener("abort", onAbort);
							resolve({
								content: [{ type: "text", text: structured }],
								details: undefined,
								structuredContent: structured,
							});
							return;
						}
						const absolutePath = await resolveReadPathAsync(path, ctx?.cwd || cwd);
						if (aborted) return;
						let isFifo = false;
						if (useLocalGuards) {
							assertSafeLocalFilePath(absolutePath, "read");
							isFifo = await isFifoPath(absolutePath);
							if (aborted) return;
						}
						// Check if file exists and is readable.
						await ops.access(absolutePath);
						if (aborted) return;

						let localStat: { size: number; mtimeMs: number } | undefined;
						let detectedImageMime: string | null | undefined;
						let detectedPdf = false;
						let detectedTextEncoding: "utf8" | "utf16le" | "utf16be" = "utf8";

						if (useLocalGuards && !isFifo) {
							const sniffed = await sniffFileKind(absolutePath);
							if (aborted) return;
							const st = await fsStat(absolutePath);
							localStat = { size: st.size, mtimeMs: st.mtimeMs };
							switch (sniffed.kind) {
								case "image":
									detectedImageMime = sniffed.mime;
									break;
								case "pdf":
									detectedPdf = true;
									break;
								case "binary":
									throw new Error(
										`Cannot read binary file "${path}" (${sniffed.reason}, ${formatSize(st.size)}). Use a dedicated tool or bash (e.g. file, xxd, strings, sqlite3) to inspect it.`,
									);
								case "text":
									detectedTextEncoding = sniffed.encoding;
									break;
							}
						} else if (!isFifo && ops.detectImageMimeType) {
							detectedImageMime = await ops.detectImageMimeType(absolutePath);
						}

						const sessionManager = ctx?.sessionManager;
						const stamp: FileStamp | undefined =
							sessionManager && ops.stat && !isFifo && (dedup || readBeforeEditEnabled())
								? await ops.stat(absolutePath)
								: undefined;
						if (aborted) return;
						// A nested call (id `<calling id>/<n>`, see ExtensionToolContext.executeTool) returns to a
						// script, not to the model, so it neither gets the stub nor leaves a result to point back to.
						const dedupView = dedup && !detectedImageMime && !detectedPdf && !toolCallId.includes("/");
						if (
							dedupView &&
							stamp &&
							sessionManager &&
							hasVisibleUnchangedRead(sessionManager, absolutePath, offset, limit, stamp)
						) {
							signal?.removeEventListener("abort", onAbort);
							resolve({
								content: [{ type: "text", text: READ_UNCHANGED_STUB }],
								details: undefined,
								structuredContent: READ_UNCHANGED_STUB,
							});
							return;
						}

						const resizeOptions = ctx?.model?.inputLimits?.images?.resize ?? fallbackResizeOptions;
						const resizeOption = resizeOptions === undefined ? {} : { resizeOptions };
						let content: (TextContent | ImageContent)[];
						let details: ReadToolDetails | undefined;
						let structuredContent: ReadToolOutput;

						if (detectedImageMime) {
							// Read image as binary.
							const buffer = await ops.readFile(absolutePath);
							const processed = await processImage(buffer, detectedImageMime, {
								autoResizeImages,
								...resizeOption,
							});
							if (!processed.ok) {
								const textNote = `Read image file [${detectedImageMime}]\n${processed.message}`;
								content = [{ type: "text", text: textNote }];
							} else {
								let textNote = `Read image file [${processed.mimeType}]`;
								if (processed.hints.length > 0) textNote += `\n${processed.hints.join("\n")}`;
								content = [
									{ type: "text", text: textNote },
									{ type: "image", data: processed.data, mimeType: processed.mimeType },
								];
								if (ctx?.model && !ctx.model.input.includes("image")) {
									details = { imageUnsupportedByModel: ctx.model.id };
								}
							}
							structuredContent = toReadOutput(content);
						} else if (detectedPdf) {
							const pdfResult = await readPdfFile(absolutePath, path, {
								...(pages === undefined ? {} : { pages }),
								...(signal === undefined ? {} : { signal }),
								autoResizeImages,
								...resizeOption,
								modelSupportsImages: ctx?.model ? ctx.model.input.includes("image") : true,
							});
							content = pdfResult.content;
							structuredContent = pdfResult.structuredText;
						} else {
							// 10 MiB large-file preflight for local text files when no explicit slice or allow_large is set.
							if (
								localStat &&
								localStat.size > LARGE_FILE_PREFLIGHT_BYTES &&
								!allow_large &&
								(offset === undefined || limit === undefined)
							) {
								throw new Error(
									`File "${path}" is ${formatSize(localStat.size)} (exceeds ${formatSize(LARGE_FILE_PREFLIGHT_BYTES)} limit). Use grep to search it, or call read with explicit offset, limit, and allow_large: true.`,
								);
							}

							const limits = resolveReadLimits(allow_large, ctx);
							// Read text content. Convert offset from 1-indexed input to 0-indexed line access.
							const startLine = offset ? Math.max(0, offset - 1) : 0;
							const startLineDisplay = startLine + 1;
							let selected: SelectedLines;
							let decodedEncoding = detectedTextEncoding;

							if (isFifo) {
								const buffer = await readFileWithFifoGuard(absolutePath, {
									...(signal === undefined ? {} : { signal }),
									...(fifoTimeoutMs === undefined ? {} : { fifoTimeoutMs }),
								});
								const fifoKind = sniffBufferKind(buffer.subarray(0, 8192));
								if (fifoKind.kind === "binary") {
									throw new Error(
										`Cannot read binary data from "${path}" (${fifoKind.reason}). Use a dedicated tool or bash to inspect it.`,
									);
								}
								const fifoEncoding = fifoKind.kind === "text" ? fifoKind.encoding : "utf8";
								decodedEncoding = fifoEncoding;
								selected = selectLinesFromBuffer(buffer, startLine, limit, fifoEncoding, limits);
							} else if (
								detectedTextEncoding === "utf8" &&
								ops.createReadStream &&
								isStreamableRange(offset, limit)
							) {
								selected = await selectLinesFromStream(
									ops.createReadStream(absolutePath, signal === undefined ? {} : { signal }),
									startLine,
									limit,
									signal,
									limits,
									useLocalGuards ? undefined : { path },
								);
							} else {
								const buffer = await ops.readFile(absolutePath);
								let bufferEncoding = detectedTextEncoding;
								if (!useLocalGuards) {
									const bufKind = sniffBufferKind(buffer.subarray(0, 8192));
									if (bufKind.kind === "binary") {
										throw new Error(
											`Cannot read binary file "${path}" (${bufKind.reason}). Use a dedicated tool or bash to inspect it.`,
										);
									}
									if (bufKind.kind === "text") {
										bufferEncoding = bufKind.encoding;
									}
								}
								decodedEncoding = bufferEncoding;
								selected = selectLinesFromBuffer(buffer, startLine, limit, bufferEncoding, limits);
							}

							if (aborted) return;
							const { totalFileLines, truncation, firstLineBytes } = selected;
							// Check if offset is out of bounds.
							if (startLine >= totalFileLines) {
								throw new Error(`Offset ${offset} is beyond end of file (${totalFileLines} lines total)`);
							}
							// A user-specified limit is honored before truncation.
							const userLimitedLines =
								limit === undefined ? undefined : Math.min(startLine + limit, totalFileLines) - startLine;
							const useLineNumbers = process.env.NYCODE_READ_LINE_NUMBERS !== "0";
							const numberedBody = useLineNumbers
								? formatNumberedLines(truncation.content, startLineDisplay)
								: truncation.content;
							let displayOutputText: string;
							let rawOutputText: string;
							if (truncation.firstLineExceedsLimit) {
								// First line alone exceeds the byte limit. Point the model at a bash fallback.
								const firstLineSize = formatSize(firstLineBytes);
								const notice = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(limits.maxBytes)} limit. Use bash: sed -n '${startLineDisplay}p' ${shellQuote(path)} | head -c ${limits.maxBytes}]`;
								displayOutputText = notice;
								rawOutputText = notice;
								details = { truncation };
							} else if (truncation.truncated) {
								// Truncation occurred. Build an actionable continuation notice.
								const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
								const nextOffset = endLineDisplay + 1;
								const notice =
									truncation.truncatedBy === "lines"
										? `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`
										: `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(limits.maxBytes)} limit). Use offset=${nextOffset} to continue.]`;
								displayOutputText = numberedBody + notice;
								rawOutputText = truncation.content + notice;
								details = { truncation };
							} else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
								// User-specified limit stopped early, but the file still has more content.
								const remaining = totalFileLines - (startLine + userLimitedLines);
								const nextOffset = startLine + userLimitedLines + 1;
								const notice = `\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
								displayOutputText = numberedBody + notice;
								rawOutputText = truncation.content + notice;
							} else {
								// No truncation and no remaining user-limited content.
								displayOutputText = numberedBody;
								rawOutputText = truncation.content;
							}

							if (decodedEncoding !== "utf8") {
								// nycode: K01 tell the model the text was re-encoded, so it does not edit with UTF-8 bytes in mind
								displayOutputText += UTF16_NOTE;
							}

							if (!truncation.firstLineExceedsLimit) {
								const range: ReadRange = {
									absolutePath,
									startLine: startLineDisplay,
									endLine: startLineDisplay + truncation.outputLines - 1,
									totalLines: totalFileLines,
								};
								details = { ...details, range };
							}

							if (fileReadState && localStat) {
								const isFullRead =
									startLine === 0 &&
									!truncation.truncated &&
									(userLimitedLines === undefined || startLine + userLimitedLines >= totalFileLines);
								fileReadState.recordRead(absolutePath, localStat.mtimeMs, isFullRead);
							}

							content = [{ type: "text", text: displayOutputText }];
							structuredContent = rawOutputText;
						}

						if (aborted) return;
						if (stamp && sessionManager) {
							recordRead(
								sessionManager,
								absolutePath,
								stamp,
								dedupView ? { offset, limit, toolCallId } : undefined,
							);
						}
						signal?.removeEventListener("abort", onAbort);
						resolve({ content, details, structuredContent });
					} catch (error: unknown) {
						signal?.removeEventListener("abort", onAbort);
						if (!aborted) reject(error);
					}
				})();
			});
		},
		...readRenderers,
	};
}

export function createReadTool(cwd: string, options?: ReadToolOptions): TypeBoxAgentTool<typeof readSchema> {
	return wrapToolDefinition(createReadToolDefinition(cwd, options));
}
