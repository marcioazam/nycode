import type { ImageContent } from "@nycode/ai";
import type { Args } from "./args/args.ts";

export interface InitialMessageInput {
	parsed: Args;
	// Widened for exactOptionalPropertyTypes (ADR-0037): the function destructures these and reads undefined as absent.
	fileText?: string | undefined;
	fileImages?: ImageContent[] | undefined;
	stdinContent?: string | undefined;
}

export interface InitialMessageResult {
	initialMessage?: string;
	initialImages?: ImageContent[];
}

/** `current` and `part` joined by a newline unless one is empty or `current` already ends with one. */
function appendPart(current: string | undefined, part: string): string {
	if (current === undefined) return part;
	if (current.length > 0 && part.length > 0 && !current.endsWith("\n")) return `${current}\n${part}`;
	return current + part;
}

/**
 * Combine stdin content, @file text, and the first CLI message into a single
 * initial prompt for non-interactive mode.
 */
export function buildInitialMessage({
	parsed,
	fileText,
	fileImages,
	stdinContent,
}: InitialMessageInput): InitialMessageResult {
	const images = fileImages && fileImages.length > 0 ? { initialImages: fileImages } : {};

	// NYCODE_STDIN_FRAMING=1: the prompt first, then the piped data as clearly delimited input (Codex's exec framing).
	if (stdinContent !== undefined && parsed.messages.length > 0 && process.env.NYCODE_STDIN_FRAMING === "1") {
		const prompt = parsed.messages.shift() ?? "";
		return {
			initialMessage: `${fileText ?? ""}${prompt}\n\n<stdin>\n${stdinContent.replace(/\n$/, "")}\n</stdin>`,
			...images,
		};
	}
	let initialMessage: string | undefined;
	if (stdinContent !== undefined) {
		initialMessage = appendPart(initialMessage, stdinContent);
	}
	if (fileText) {
		initialMessage = appendPart(initialMessage, fileText);
	}
	const firstMessage = parsed.messages.shift();
	if (firstMessage !== undefined) {
		initialMessage = appendPart(initialMessage, firstMessage);
	}

	return { ...(initialMessage === undefined ? {} : { initialMessage }), ...images };
}

/** Text of piped stdin, decoded by its byte order mark (UTF-8, UTF-16LE, UTF-16BE); UTF-8 without one. */
export function decodeStdinBytes(bytes: Buffer): string {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		// swap16 throws on an odd length, e.g. input cut in the middle of a code unit: drop the dangling byte, as the LE decoder does.
		const units = bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2));
		return Buffer.from(units).swap16().toString("utf16le");
	}
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
	return bytes.toString("utf8");
}
