// Port of Python's `shlex.shlex(text, posix=True, punctuation_chars=...)` with `whitespace_split` on and no comment
// characters, which is how the former Python guard tokenized (`tokenize`) and how `shlex.split` reads a pgrep line. Same state machine,
// with two deliberate differences: a quoted or escaped word made only of punctuation is marked (QUOTED_PUNCT), and
// bash's `$'..'` / `$".."` quoting is read as bash builds the word (Python would keep the `$`).

import { readAnsiCQuoted } from "./ansi-c.ts";

const PUNCTUATION = "();<>|&";
const WHITESPACE = " \t\r\n";

/**
 * Prefix of a quoted or escaped word made only of punctuation (`';'`, `"|"`, `\;`). Python returns the bare `;`, so the
 * guard read a literal argument as an operator: `find / ';' -delete` was cut into `find /` and `-delete` and escaped
 * the root-delete deny. NUL cannot occur in a shell word, so no real word starts with it.
 */
export const QUOTED_PUNCT = "\u0000";

/** An unclosed quote or a trailing escape: Python raises ValueError there. */
export class ShlexError extends Error {}

/** Splits `text` like POSIX shell words; with `punctuation` `();<>|&` runs become tokens of their own. */
export function shlexSplit(text: string, punctuation: boolean): string[] {
	const punct = punctuation ? PUNCTUATION : "";
	const pushback: string[] = [];
	let pos = 0;
	// ' ' between tokens, 'a' in a word, 'c' in a punctuation run, a quote or '\\' inside them, null after the end.
	let state: string | null = " ";
	let token = "";

	// `$'..'` (ANSI-C quoting) is decoded and `$".."` loses its `$`, as bash builds the word; `ch` is the `$` just read.
	const dollarQuote = (ch: string): "ansi-c" | "double" | undefined => {
		if (ch !== "$") return undefined;
		if (text[pos] === '"') return "double";
		if (text[pos] !== "'") return undefined;
		const ansi = readAnsiCQuoted(text, pos + 1);
		if (ansi === undefined) throw new ShlexError("No closing quotation");
		token += ansi.value;
		pos = ansi.end;
		return "ansi-c";
	};

	const readToken = (): string | null => {
		let quoted = false;
		// Quoted or escaped somewhere in the word: what makes a punctuation-only word literal (QUOTED_PUNCT).
		let literal = false;
		let escapedState = " ";
		for (;;) {
			const ch = pushback.length > 0 ? (pushback.pop() as string) : pos < text.length ? text[pos++] : "";
			if (state === null) {
				token = "";
				break;
			}
			if (state === " ") {
				if (ch === "") {
					state = null;
					break;
				}
				const dollar = WHITESPACE.includes(ch) ? undefined : dollarQuote(ch);
				if (dollar === "ansi-c") {
					quoted = true;
					literal = true;
					state = "a";
				} else if (dollar === "double") {
					// The `$` is dropped; the quote that follows is read next.
				} else if (WHITESPACE.includes(ch)) {
					if (token !== "" || quoted) break;
				} else if (ch === "\\") {
					escapedState = "a";
					state = ch;
					literal = true;
				} else if (punct.includes(ch)) {
					token = ch;
					state = "c";
				} else if (ch === "'" || ch === '"') {
					state = ch;
					literal = true;
				} else {
					token = ch;
					state = "a";
				}
			} else if (state === "'" || state === '"') {
				quoted = true;
				if (ch === "") throw new ShlexError("No closing quotation");
				if (ch === state) {
					state = "a";
				} else if (ch === "\\" && state === '"') {
					escapedState = state;
					state = ch;
				} else {
					token += ch;
				}
			} else if (state === "\\") {
				if (ch === "") throw new ShlexError("No escaped character");
				// In POSIX shells only the quote itself or the escape character may be escaped inside quotes.
				if ((escapedState === "'" || escapedState === '"') && ch !== state && ch !== escapedState) token += state;
				token += ch;
				state = escapedState;
			} else {
				if (ch === "") {
					state = null;
					break;
				}
				if (WHITESPACE.includes(ch)) {
					state = " ";
					if (token !== "" || quoted) break;
				} else if (state === "c") {
					if (punct.includes(ch)) {
						token += ch;
					} else {
						if (!WHITESPACE.includes(ch)) pushback.push(ch);
						state = " ";
						break;
					}
				} else if (ch === "$" && text[pos] === '"') {
					// `$"..."` is a double-quoted word: drop the `$`.
				} else if (ch === "$" && dollarQuote(ch) === "ansi-c") {
					quoted = true;
					literal = true;
				} else if (ch === "'" || ch === '"') {
					state = ch;
					literal = true;
				} else if (ch === "\\") {
					escapedState = "a";
					state = ch;
					literal = true;
				} else if (!punct.includes(ch)) {
					token += ch;
				} else {
					pushback.push(ch);
					state = " ";
					if (token !== "" || quoted) break;
				}
			}
		}
		const result = token;
		token = "";
		if (!quoted && result === "") return null;
		return literal && result !== "" && [...result].every((c) => punct.includes(c)) ? QUOTED_PUNCT + result : result;
	};

	const tokens: string[] = [];
	for (let next = readToken(); next !== null; next = readToken()) tokens.push(next);
	return tokens;
}
