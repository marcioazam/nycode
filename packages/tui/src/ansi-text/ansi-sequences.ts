// Recognize, extract and remove ANSI, OSC and APC sequences and control characters.

/**
 * Remove ANSI, OSC, and APC control sequences while preserving visible text. An ESC that starts no complete
 * sequence is dropped too: kept, it could join the text after a removed sequence into a new one.
 */
export function stripTerminalSequences(str: string): string {
	if (!str.includes("\x1b")) return str;
	let result = "";
	let i = 0;
	while (i < str.length) {
		const length = ansiCodeLength(str, i);
		if (length > 0) {
			i += length;
			continue;
		}
		if (str[i] !== "\x1b") result += str[i];
		i++;
	}
	return result;
}

export function extractAnsiCodes(str: string): string {
	let result = "";
	let i = str.indexOf("\x1b");
	while (i !== -1) {
		const length = ansiCodeLength(str, i);
		if (length > 0) {
			result += str.substring(i, i + length);
			i += length;
		} else {
			i++;
		}
		i = str.indexOf("\x1b", i);
	}
	return result;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]+/g;

/** Replace each run of C0 and C1 control characters (ESC, BEL, newlines, ...) with one space. */
export function replaceControlCharacters(str: string): string {
	return str.replace(CONTROL_CHARACTERS, " ");
}

/**
 * Normalize text for terminal output without changing logical editor content.
 * Some terminals render precomposed Thai/Lao AM vowels inconsistently during
 * differential repaint. Their compatibility decompositions have the same cell
 * width but avoid stale-cell artifacts in terminal renderers. Visible tabs are
 * expanded to the fixed width used by layout so terminal tab stops cannot wrap
 * a logical line, while tabs inside terminal string sequences stay untouched.
 */
const THAI_LAO_AM_REGEX = /[\u0e33\u0eb3]/;

const THAI_LAO_AM_GLOBAL_REGEX = /[\u0e33\u0eb3]/g;

export function normalizeTerminalOutput(str: string): string {
	let normalized = str;
	if (THAI_LAO_AM_REGEX.test(normalized)) {
		normalized = normalized.replace(THAI_LAO_AM_GLOBAL_REGEX, (char) =>
			char === "\u0e33" ? "\u0e4d\u0e32" : "\u0ecd\u0eb2",
		);
	}
	if (!normalized.includes("\t")) return normalized;

	let result = "";
	let i = 0;
	while (i < normalized.length) {
		const ansi = extractAnsiCode(normalized, i);
		if (ansi) {
			result += ansi.code;
			i += ansi.length;
			continue;
		}
		result += normalized[i] === "\t" ? "   " : normalized[i];
		i++;
	}
	return result;
}

/**
 * Extract ANSI escape sequences from a string at the given position.
 */
export function extractAnsiCode(str: string, pos: number): { code: string; length: number } | null {
	const length = ansiCodeLength(str, pos);
	return length > 0 ? { code: str.substring(pos, pos + length), length } : null;
}

/** Length of the ANSI/OSC/APC escape sequence starting at `pos`, or 0 if there is none. */
export function ansiCodeLength(str: string, pos: number): number {
	if (pos >= str.length || str.charCodeAt(pos) !== 0x1b) return 0;

	const next = str[pos + 1];

	// CSI sequence: ESC [ <params 0x30-0x3f>* <intermediates 0x20-0x2f>* <final 0x40-0x7e>
	if (next === "[") {
		let j = pos + 2;
		while (j < str.length) {
			const c = str.charCodeAt(j);
			if (c >= 0x30 && c <= 0x3f) j++;
			else break;
		}
		while (j < str.length) {
			const c = str.charCodeAt(j);
			if (c >= 0x20 && c <= 0x2f) j++;
			else break;
		}
		if (j < str.length) {
			const c = str.charCodeAt(j);
			if (c >= 0x40 && c <= 0x7e) return j + 1 - pos;
		}
		return 0;
	}

	// OSC sequence: ESC ] ... BEL or ESC ] ... ST (ESC \)
	// Used for hyperlinks (OSC 8), window titles, etc.
	// APC sequence: ESC _ ... BEL or ESC _ ... ST (ESC \)
	// Used for cursor marker and application-specific commands
	if (next === "]" || next === "_") {
		for (let j = pos + 2; j < str.length; j++) {
			const c = str.charCodeAt(j);
			if (c === 0x07) return j + 1 - pos;
			// Any other ESC cancels the string in a terminal, so the bytes after it are never part of this sequence.
			if (c === 0x1b) return str[j + 1] === "\\" ? j + 2 - pos : 0;
		}
		return 0;
	}

	return 0;
}
