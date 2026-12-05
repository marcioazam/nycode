import { stripVTControlCharacters } from "node:util";

/** How much remote text an error message shows: short, because a tool error can reach the model. */
export const REMOTE_TEXT_TAIL_CHARS = 2000;
const REMOTE_TEXT_TAIL_LINES = 20;

/**
 * The last lines of text another machine wrote, safe to show: terminal escapes and control characters are removed,
 * trailing whitespace and empty lines dropped. Empty when nothing printable is left.
 */
export function remoteTextTail(text: string): string {
	let printable = "";
	for (const char of stripVTControlCharacters(text.replace(/\r\n?/g, "\n"))) {
		const code = char.charCodeAt(0);
		if (char === "\n" || char === "\t" || (code >= 0x20 && (code < 0x7f || code > 0x9f))) printable += char;
	}
	return printable
		.split("\n")
		.map((line) => line.trimEnd())
		.filter((line) => line !== "")
		.slice(-REMOTE_TEXT_TAIL_LINES)
		.join("\n");
}
