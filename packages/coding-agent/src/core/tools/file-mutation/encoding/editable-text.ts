import { TextDecoder } from "util";

export type DecodedEditableFile = { encoding: "utf8" | "utf16le"; rawContent: string };

/**
 * Decode the bytes of a file an edit may rewrite. UTF-8 (BOM kept in the text) and UTF-16 LE with BOM are editable;
 * UTF-32, UTF-16 BE, other encodings and anything with NUL bytes are refused, because writing the edited text back
 * would change bytes the model never saw.
 */
export function decodeEditableBuffer(buffer: Buffer, path: string): DecodedEditableFile {
	if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xfe && buffer[2] === 0x00 && buffer[3] === 0x00) {
		throw new Error(`Cannot edit binary file ${path} (UTF-32 LE encoding).`);
	}
	if (buffer.length >= 4 && buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0xfe && buffer[3] === 0xff) {
		throw new Error(`Cannot edit binary file ${path} (UTF-32 BE encoding).`);
	}
	if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
		// An odd length leaves a byte that is no code unit; decoding would drop it and the write-back would lose it.
		if (buffer.length % 2 !== 0) {
			throw new Error(`Cannot edit ${path}: UTF-16 LE file with an odd number of bytes.`);
		}
		return { encoding: "utf16le", rawContent: buffer.subarray(2).toString("utf16le") };
	}
	if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
		throw new Error("File uses UTF-16 BE encoding; convert to UTF-8 before editing.");
	}
	if (buffer.includes(0x00)) {
		throw new Error(`Cannot edit binary file ${path} (contains null bytes).`);
	}
	try {
		return {
			encoding: "utf8",
			rawContent: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer),
		};
	} catch {
		throw new Error(`Cannot edit non-UTF-8 file: ${path}`);
	}
}
