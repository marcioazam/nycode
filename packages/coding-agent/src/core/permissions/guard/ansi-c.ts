// Bash ANSI-C quoting (`$'...'`): the guard must read the word the shell will build, or `rm $'-rf' /` hides the flag.
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
	a: "\u0007",
	b: "\b",
	e: "\u001b",
	E: "\u001b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
	v: "\v",
	"\\": "\\",
	"'": "'",
	'"': '"',
	"?": "?",
};

const OCTAL = /^[0-7]{1,3}/;
const HEX_BYTE = /^[0-9a-fA-F]{1,2}/;

/** `\uHHHH` and `\UHHHHHHHH`: up to `max` hex digits; an invalid code point stays literal. */
function codePoint(source: string, max: number): { text: string; used: number } | undefined {
	const digits = new RegExp(`^[0-9a-fA-F]{1,${max}}`).exec(source)?.[0];
	if (digits === undefined) return undefined;
	const value = Number.parseInt(digits, 16);
	return value <= 0x10ffff ? { text: String.fromCodePoint(value), used: digits.length } : undefined;
}

/**
 * Decodes the body of `$'...'` starting just after the opening quote. Returns the word text and the index after the
 * closing quote, or undefined for an unclosed quote. Bash cuts the word at the first NUL an escape produces (`\x00`).
 */
export function readAnsiCQuoted(text: string, start: number): { value: string; end: number } | undefined {
	let value = "";
	let nul = false;
	for (let i = start; i < text.length; i++) {
		const ch = text.charAt(i);
		if (ch === "'") return { value, end: i + 1 };
		if (ch !== "\\") {
			if (!nul) value += ch;
			continue;
		}
		i++;
		if (i >= text.length) break;
		const esc = text.charAt(i);
		let decoded: string;
		const rest = text.slice(i + 1);
		const simple = SIMPLE_ESCAPES[esc];
		if (simple !== undefined) {
			decoded = simple;
		} else if (esc === "x" && HEX_BYTE.test(rest)) {
			const digits = HEX_BYTE.exec(rest)?.[0] ?? "";
			decoded = String.fromCharCode(Number.parseInt(digits, 16));
			i += digits.length;
		} else if (esc === "u" || esc === "U") {
			const cp = codePoint(rest, esc === "u" ? 4 : 8);
			decoded = cp === undefined ? `\\${esc}` : cp.text;
			i += cp?.used ?? 0;
		} else if (esc === "c" && rest.length > 0) {
			decoded = String.fromCharCode(rest.charCodeAt(0) & 0x1f);
			i += 1;
		} else if (/[0-7]/.test(esc)) {
			const digits = OCTAL.exec(text.slice(i))?.[0] ?? "";
			decoded = String.fromCharCode(Number.parseInt(digits, 8) & 0xff);
			i += digits.length - 1;
		} else {
			decoded = `\\${esc}`;
		}
		if (decoded === "\u0000") nul = true;
		else if (!nul) value += decoded;
	}
	return undefined;
}

/**
 * Rewrites bash's `$'..'` and `$".."` words into the plain quoting the other lexers understand: `$'\x72m'` becomes
 * `'rm'` and `$"x"` becomes `"x"`. Without it a `\'` inside `$'..'` closes a quote in the scanners that do not know
 * ANSI-C quoting, so a `$(...)` or a newline after it is judged as quoted text. Quote-aware: `$'` inside `'..'` or
 * `".."` or after a backslash is left alone; an unclosed `$'` is left for the tokenizer to reject.
 */
export function expandAnsiCQuotes(cmd: string): string {
	if (!cmd.includes("$'") && !cmd.includes('$"')) return cmd;
	let out = "";
	let quote = "";
	for (let i = 0; i < cmd.length; i++) {
		const c = cmd.charAt(i);
		if (quote === "'") {
			if (c === "'") quote = "";
		} else if (c === "\\") {
			out += cmd.slice(i, i + 2);
			i++;
			continue;
		} else if (quote === '"') {
			if (c === '"') quote = "";
		} else if (c === "$" && cmd.charAt(i + 1) === "'") {
			const ansi = readAnsiCQuoted(cmd, i + 2);
			if (ansi !== undefined) {
				out += `'${ansi.value.replaceAll("'", String.raw`'\''`)}'`;
				i = ansi.end - 1;
				continue;
			}
		} else if (c === "$" && cmd.charAt(i + 1) === '"') {
			continue;
		} else if (c === "'" || c === '"') {
			quote = c;
		}
		out += c;
	}
	return out;
}
