import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/**
 * Serialize a single strict JSONL record.
 *
 * Framing is LF-only. Payload strings may contain other Unicode separators such as
 * U+2028 and U+2029. Clients must split records on `\n` only.
 */
export function serializeJsonLine(value: unknown): string {
	return `${JSON.stringify(value)}\n`;
}

export interface JsonlReaderOptions {
	/**
	 * Longest accepted line in UTF-16 code units (the line feed excluded). A longer line is dropped up to its
	 * next line feed and `onOverflow` is called once for it, so a peer cannot grow memory without bound.
	 * Default: no limit (the reader of a trusted child's output).
	 */
	maxLineChars?: number;
	onOverflow?: (maxLineChars: number) => void;
}

/**
 * Attach an LF-only JSONL reader to a stream.
 *
 * This intentionally does not use Node readline. Readline splits on additional
 * Unicode separators that are valid inside JSON strings and therefore does not
 * implement strict JSONL framing.
 */
export function attachJsonlLineReader(
	stream: Readable,
	onLine: (line: string) => void,
	options: JsonlReaderOptions = {},
): () => void {
	const maxLineChars = options.maxLineChars ?? Number.POSITIVE_INFINITY;
	const decoder = new StringDecoder("utf8");
	let pendingChunks: string[] = [];
	let pendingChars = 0;
	// Inside an oversized line: its text is dropped up to the next line feed.
	let discarding = false;

	const emitLine = (line: string) => {
		onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
	};

	const startDiscarding = () => {
		pendingChunks = [];
		pendingChars = 0;
		discarding = true;
		options.onOverflow?.(maxLineChars);
	};

	const append = (piece: string) => {
		if (discarding) return;
		if (pendingChars + piece.length > maxLineChars) {
			startDiscarding();
			return;
		}
		pendingChunks.push(piece);
		pendingChars += piece.length;
	};

	const onData = (chunk: string | Buffer) => {
		const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
		// Only the new text is scanned, so a long line arriving in many chunks is not rescanned per chunk.
		let start = 0;
		while (start < text.length) {
			const newlineIndex = text.indexOf("\n", start);
			if (newlineIndex === -1) {
				append(text.slice(start));
				return;
			}
			append(text.slice(start, newlineIndex));
			start = newlineIndex + 1;
			if (discarding) {
				discarding = false;
				continue;
			}
			const line = pendingChunks.join("");
			pendingChunks = [];
			pendingChars = 0;
			emitLine(line);
		}
	};

	const onEnd = () => {
		append(decoder.end());
		// An oversized last line without a line feed was already reported; nothing is left to emit.
		const finalLine = pendingChunks.join("");
		pendingChunks = [];
		pendingChars = 0;
		discarding = false;
		if (finalLine.length > 0) {
			emitLine(finalLine);
		}
	};

	stream.on("data", onData);
	stream.on("end", onEnd);

	return () => {
		stream.off("data", onData);
		stream.off("end", onEnd);
	};
}
