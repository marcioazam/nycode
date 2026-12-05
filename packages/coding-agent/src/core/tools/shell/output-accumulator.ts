import { open } from "node:fs/promises";
import { createOutputFileStream, type OutputFileResult, type OutputFileStream } from "../../../fs/output-files.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type TruncationResult, truncateTail } from "../truncate.ts";

/** Default disk spill ceiling per command (64 MiB) so runaway loops cannot exhaust disk space. */
export const DEFAULT_MAX_SPILL_BYTES = 64 * 1024 * 1024;

export interface OutputAccumulatorOptions {
	maxLines?: number;
	maxBytes?: number;
	maxSpillBytes?: number;
	tempFilePrefix?: string;
	tempFileDir?: string;
}

export interface OutputSnapshot {
	content: string;
	truncation: TruncationResult;
	/** Set once the full output goes to a file. While output streams in, `saved` means the file is being written. */
	fullOutputFile?: OutputFileResult;
}

export interface FullOutput {
	content: string;
	/** Whether `content` omits part of the output. */
	truncated: boolean;
}

function byteLength(text: string): number {
	return Buffer.byteLength(text, "utf-8");
}

/** Allocate an independent V8 string so `slice()` never pins a multi-megabyte parent buffer. */
function detachString(text: string): string {
	return text.length === 0 ? "" : Buffer.from(text, "utf-8").toString("utf-8");
}

/**
 * Incrementally tracks streaming output with bounded memory and bounded disk spill.
 *
 * Appends decode chunks with a streaming UTF-8 decoder, keeps only a decoded
 * tail for display snapshots, and opens a temp file when the full output needs
 * to be preserved. WriteStream errors (`ENOSPC`, `EIO`, `ENOENT`) are contained
 * cleanly without crashing the host process.
 */
export class OutputAccumulator {
	private readonly maxLines: number;
	private readonly maxBytes: number;
	private readonly maxRollingBytes: number;
	private readonly maxSpillBytes: number;
	private readonly tempFilePrefix: string;
	private readonly tempFileDir: string | undefined;
	private readonly decoder = new TextDecoder();

	private rawChunks: Buffer[] = [];
	private tailText = "";
	private tailBytes = 0;
	private tailStartsAtLineBoundary = true;
	private totalRawBytes = 0;
	private totalDecodedBytes = 0;
	private completedLines = 0;
	private totalLines = 0;
	private currentLineBytes = 0;
	private hasOpenLine = false;
	private finished = false;

	private tempFile: OutputFileStream | undefined;
	private spilledBytes = 0;
	private spillCapped = false;

	constructor(options: OutputAccumulatorOptions = {}) {
		this.maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
		this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
		this.maxRollingBytes = Math.max(this.maxBytes * 2, 1);
		this.maxSpillBytes = Math.max(1024, options.maxSpillBytes ?? DEFAULT_MAX_SPILL_BYTES);
		this.tempFilePrefix = options.tempFilePrefix ?? "nycode-output";
		this.tempFileDir = options.tempFileDir;
	}

	append(data: Buffer): void {
		if (this.finished) {
			throw new Error("Cannot append to a finished output accumulator");
		}

		this.totalRawBytes += data.length;
		this.appendDecodedText(this.decoder.decode(data, { stream: true }));

		if (this.tempFile || this.shouldUseTempFile()) {
			this.ensureTempFile();
			this.writeToSpill(data);
		} else if (data.length > 0) {
			this.rawChunks.push(Buffer.from(data));
		}
	}

	finish(): void {
		if (this.finished) {
			return;
		}
		this.finished = true;
		this.appendDecodedText(this.decoder.decode());
		if (this.shouldUseTempFile()) {
			this.ensureTempFile();
		}
	}

	snapshot(options: { persistIfTruncated?: boolean } = {}): OutputSnapshot {
		const tailTruncation = truncateTail(this.getRetainedText(), {
			maxLines: this.maxLines,
			maxBytes: this.maxBytes,
		});
		const truncated = this.totalLines > this.maxLines || this.totalDecodedBytes > this.maxBytes;
		const truncatedBy = truncated
			? (tailTruncation.truncatedBy ?? (this.totalDecodedBytes > this.maxBytes ? "bytes" : "lines"))
			: null;
		const truncation: TruncationResult = {
			...tailTruncation,
			content: detachString(tailTruncation.content),
			truncated,
			truncatedBy,
			totalLines: this.totalLines,
			totalBytes: this.totalDecodedBytes,
			maxLines: this.maxLines,
			maxBytes: this.maxBytes,
		};

		if (options.persistIfTruncated && truncation.truncated) {
			this.ensureTempFile();
		}

		const fullOutputFile = this.tempFile?.result;
		return {
			content: truncation.content,
			truncation,
			...(fullOutputFile === undefined ? {} : { fullOutputFile }),
		};
	}

	/** Flush and close the temp file. Never rejects: a failed file shows up as `failed` in later snapshots. */
	async closeTempFile(): Promise<void> {
		await this.tempFile?.close();
	}

	/**
	 * The complete output, for callers that can take more than the display snapshot. Call after
	 * `finish()` and `closeTempFile()`. Output longer than `maxBytes` raw bytes keeps its first and
	 * last `maxBytes / 2` bytes around an omission marker. When the temp file could not be saved, only
	 * the retained tail is left: up to its last `maxBytes` bytes, behind the same marker when output is
	 * missing.
	 */
	async readFullOutput(maxBytes: number): Promise<FullOutput> {
		const fullOutputFile = this.tempFile?.result;
		if (!fullOutputFile) {
			return { content: detachString(new TextDecoder().decode(Buffer.concat(this.rawChunks))), truncated: false };
		}
		if (fullOutputFile.kind === "failed") {
			return this.readRetainedOutput(maxBytes);
		}
		let file: Awaited<ReturnType<typeof open>>;
		try {
			file = await open(fullOutputFile.path, "r");
		} catch {
			return this.readRetainedOutput(maxBytes);
		}
		try {
			const size = (await file.stat()).size;
			if (size <= maxBytes && !this.spillCapped) {
				return { content: detachString(new TextDecoder().decode(await file.readFile())), truncated: false };
			}
			if (size <= maxBytes) {
				return { content: detachString(new TextDecoder().decode(await file.readFile())), truncated: true };
			}
			const headBytes = Math.floor(maxBytes / 2);
			const tailBytes = maxBytes - headBytes;
			const head = Buffer.alloc(headBytes);
			const tail = Buffer.alloc(tailBytes);
			await file.read(head, 0, headBytes, 0);
			await file.read(tail, 0, tailBytes, size - tailBytes);
			// Cut at character boundaries: streaming decode holds back an incomplete trailing sequence,
			// and the tail skips leading continuation bytes.
			const headText = new TextDecoder().decode(head, { stream: true });
			let tailStart = 0;
			while (tailStart < tail.length && ((tail[tailStart] ?? 0) & 0xc0) === 0x80) tailStart++;
			const tailText = new TextDecoder().decode(tail.subarray(tailStart));
			const omitted = Math.max(this.totalRawBytes, size) - headBytes - tailBytes;
			return {
				content: detachString(`${headText}\n\n[... ${omitted} bytes omitted ...]\n\n${tailText}`),
				truncated: true,
			};
		} finally {
			await file.close();
		}
	}

	getLastLineBytes(): number {
		return this.currentLineBytes;
	}

	private appendDecodedText(text: string): void {
		if (text.length === 0) {
			return;
		}

		const bytes = byteLength(text);
		this.totalDecodedBytes += bytes;
		this.tailText += text;
		this.tailBytes += bytes;
		if (this.tailBytes > this.maxRollingBytes * 2) {
			this.trimTail();
		}

		let newlines = 0;
		let lastNewline = -1;
		for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
			newlines++;
			lastNewline = i;
		}
		if (newlines === 0) {
			this.currentLineBytes += bytes;
			this.hasOpenLine = true;
		} else {
			this.completedLines += newlines;
			const tail = detachString(text.slice(lastNewline + 1));
			this.currentLineBytes = byteLength(tail);
			this.hasOpenLine = tail.length > 0;
		}
		this.totalLines = this.completedLines + (this.hasOpenLine ? 1 : 0);
	}

	private trimTail(): void {
		const buffer = Buffer.from(this.tailText, "utf-8");
		if (buffer.length <= this.maxRollingBytes) {
			this.tailBytes = buffer.length;
			return;
		}

		let start = buffer.length - this.maxRollingBytes;
		while (start < buffer.length && ((buffer[start] ?? 0) & 0xc0) === 0x80) {
			start++;
		}

		this.tailStartsAtLineBoundary = start === 0 ? this.tailStartsAtLineBoundary : buffer[start - 1] === 0x0a;
		this.tailText = Buffer.from(buffer.subarray(start)).toString("utf-8");
		this.tailBytes = byteLength(this.tailText);
	}

	/**
	 * The retained tail, for display and as the fallback of `readFullOutput()`. Clipping drops the partial
	 * first line of the tail. When the tail is only the end of one over-long line (plus blank lines),
	 * nothing is left, so it keeps the end of that line instead.
	 */
	private getRetainedText(): string {
		const clippedText = this.getSnapshotText();
		return clippedText.trim().length === 0 ? this.tailText : clippedText;
	}

	/** The retained tail within `maxBytes`, marked as truncated only when output is missing. */
	private readRetainedOutput(maxBytes: number): FullOutput {
		let bytes = Buffer.from(this.getRetainedText(), "utf-8");
		if (bytes.length > maxBytes) {
			let start = bytes.length - maxBytes;
			while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
			bytes = bytes.subarray(start);
		}
		const tail = bytes.toString("utf-8");
		const omitted = this.totalDecodedBytes - bytes.length;
		if (omitted === 0) {
			return { content: tail, truncated: false };
		}
		return { content: `[... ${omitted} bytes omitted ...]\n\n${tail}`, truncated: true };
	}

	private getSnapshotText(): string {
		if (this.tailStartsAtLineBoundary) {
			return this.tailText;
		}

		const firstNewline = this.tailText.indexOf("\n");
		return firstNewline === -1 ? this.tailText : detachString(this.tailText.slice(firstNewline + 1));
	}

	private shouldUseTempFile(): boolean {
		return (
			this.totalRawBytes > this.maxBytes || this.totalDecodedBytes > this.maxBytes || this.totalLines > this.maxLines
		);
	}

	private writeToSpill(chunk: Buffer): void {
		if (!this.tempFile || this.tempFile.result.kind !== "saved" || this.spillCapped || chunk.length === 0) {
			return;
		}
		const remaining = this.maxSpillBytes - this.spilledBytes;
		if (remaining <= 0) {
			this.spillCapped = true;
			return;
		}
		if (chunk.length <= remaining) {
			this.spilledBytes += chunk.length;
			this.tempFile.write(chunk);
			return;
		}
		const slice = chunk.subarray(0, remaining);
		this.spilledBytes += slice.length;
		this.spillCapped = true;
		this.tempFile.write(slice);
		this.tempFile.write(`\n[nycode: disk spill truncated at ${this.maxSpillBytes} bytes]\n`);
	}

	private ensureTempFile(): OutputFileStream {
		if (this.tempFile) {
			return this.tempFile;
		}
		let tempFile: OutputFileStream;
		try {
			tempFile = createOutputFileStream(this.tempFilePrefix, ".log", this.tempFileDir);
		} catch (cause) {
			const failed: OutputFileResult = {
				kind: "failed",
				error: cause instanceof Error ? cause.message : String(cause),
			};
			tempFile = {
				result: failed,
				write() {},
				async close() {
					return failed;
				},
			};
		}
		this.tempFile = tempFile;
		for (const chunk of this.rawChunks) {
			this.writeToSpill(chunk);
		}
		this.rawChunks = [];
		return tempFile;
	}
}
