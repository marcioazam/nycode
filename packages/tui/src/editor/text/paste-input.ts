/** C0, DEL and C1 controls: render emits editor text raw, so stored text never holds one (except `\n` between lines). */
export const CONTROL_CHARACTER_REGEX = /[\u0000-\u001f\u007f-\u009f]/;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Controls other than `\n`. */
const NON_NEWLINE_CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/**
 * Normalize text for editor storage:
 * - Normalize line endings (\r\n and \r -> \n)
 * - Expand tabs to 4 spaces
 * - Remove the remaining controls (C0 except \n, DEL, C1)
 */
export function normalizeText(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.replace(/\t/g, "    ")
		.replace(NON_NEWLINE_CONTROL_CHARACTERS, "");
}

/** One stored line without any control character (a line holds no `\n`). */
export function stripControlCharacters(line: string): string {
	return line.replace(CONTROL_CHARACTERS, "");
}

/**
 * Paste text as the editor stores it. Some terminals (e.g. tmux popups with extended-keys-format=csi-u)
 * re-encode control bytes inside bracketed paste as CSI-u Ctrl+<letter> sequences (ESC [ <codepoint> ; 5 u).
 * Those are decoded back to their literal byte only when the terminal may emit CSI-u (Kitty protocol active
 * or tmux), so normalization keeps newlines instead of stripping ESC and leaking "[106;5u".
 */
export function sanitizePaste(pastedText: string, mayReencodeAsCsiU: boolean): string {
	const decodedText = mayReencodeAsCsiU
		? pastedText.replace(/\x1b\[(\d+);5u/g, (match, code: string) => {
				const cp = Number(code);
				if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
				if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
				return match;
			})
		: pastedText;
	return normalizeText(decodedText);
}
