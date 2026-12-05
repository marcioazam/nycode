// PowerShell syntax for the native guard: a linear-time tokenizer that keeps balanced groups and hands their inner code to
// the rules, so every rule sees the command the shell runs (backtick escapes, quotes, here-strings, the call operator,
// `name(...)`, attached assignments), plus the word and parameter helpers the rules share.

export type PsWord = { kind: "word"; value: string; raw: string; quoted: boolean; quote: "" | "'" | '"' };
export type PsToken = { kind: "sep"; value: ";" | "|" | "&&" | "||" } | PsWord;
export type PsParam = { name: string; attached: string | undefined };

/** A set of the space-separated words of `text`. */
export const words = (text: string): Set<string> => new Set(text.split(" "));

const BACKTICK_ESCAPES: Record<string, string> = {
	"0": "\0",
	a: "\x07",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
	v: "\v",
};

/** `$name=`, `${name}=` and `$name+=` at the start of a statement: the variable and the operator are separate words. */
const ASSIGN_HEAD_RE = /(\$\{[^}\n]*\}|\$[A-Za-z0-9_:]+)(\+?=)/y;
/** A command name as written (`Get-Content`, `Microsoft.PowerShell.Management\Remove-Item`): no quote, `$` or `[`. */
const GENERIC_COMMAND_RE = /^[A-Za-z_][\w.\\/-]*$/;
const HERE_OPEN_RE = /[ \t]*\r?\n/y;
export const ASSIGN_VAR_RE = /^(?:\$[a-z0-9_:]+|\$\{[^}]*\})$/i;

export const isAssignOp = (word: PsWord): boolean => !word.quoted && (word.value === "=" || word.value === "+=");
/** `&` and `.` run the next word as a command. */
export const isCallOperator = (word: PsWord): boolean => !word.quoted && (word.value === "&" || word.value === ".");

const bareWord = (value: string): PsWord => ({ kind: "word", value, raw: value, quoted: false, quote: "" });

export function scanBalanced(cmd: string, start: number, open: string, close: string): [number, string] {
	let depth = 1;
	let i = start + 1;
	let quote: "" | "'" | '"' = "";
	while (i < cmd.length && depth > 0) {
		const c = cmd.charAt(i);
		if (quote === "'") {
			if (c === "'" && cmd[i + 1] === "'") {
				i += 2;
				continue;
			}
			if (c === "'") quote = "";
		} else if (quote === '"') {
			if (c === "`" && i + 1 < cmd.length) {
				i += 2;
				continue;
			}
			if (c === '"') quote = "";
		} else {
			if (c === "`" && i + 1 < cmd.length) {
				i += 2;
				continue;
			}
			if (c === "'" || c === '"') quote = c;
			else if (c === open) depth++;
			else if (c === close) depth--;
		}
		i++;
	}
	return [i, cmd.slice(start + 1, depth === 0 ? i - 1 : cmd.length)];
}

/**
 * `@'...'@` or `@"..."@`: the body runs from the line after the opener to a line that starts with the closing quote and `@`.
 * Without that newline after the opener, it is not a here-string.
 */
function readHereString(cmd: string, at: number): { end: number; body: string; quote: "'" | '"' } | undefined {
	const next = cmd.charAt(at + 1);
	if (next !== "'" && next !== '"') return undefined;
	HERE_OPEN_RE.lastIndex = at + 2;
	const open = HERE_OPEN_RE.exec(cmd);
	if (open === null) return undefined;
	const bodyStart = at + 2 + open[0].length;
	// The newline that ends the opener line is also the newline of an empty body, hence `bodyStart - 1`.
	const close = cmd.indexOf(`\n${next}@`, bodyStart - 1);
	const bodyEnd = close < 0 ? cmd.length : close;
	return {
		end: close < 0 ? cmd.length : close + 3,
		body: cmd.slice(bodyStart, bodyEnd).replace(/\r$/, ""),
		quote: next,
	};
}

/** The `$( ... )` subexpressions of an expandable string: they run, so they are code. */
function collectSubexpressions(text: string, inners: string[]): void {
	let from = 0;
	for (;;) {
		const at = text.indexOf("$(", from);
		if (at < 0) return;
		if (at > 0 && text.charAt(at - 1) === "`") {
			from = at + 2;
			continue;
		}
		const [next, inner] = scanBalanced(text, at + 1, "(", ")");
		inners.push(inner);
		from = next;
	}
}

/** Linear-time PowerShell tokenizer preserving balanced groups and extracting inner blocks/subexpressions. */
export function tokenizePs(cmd: string): { tokens: PsToken[]; inners: string[] } {
	const tokens: PsToken[] = [];
	const inners: string[] = [];
	let val = "";
	let raw = "";
	let active = false;
	let parts = 0;
	let quoteKind: "" | "'" | '"' = "";

	const flush = (): void => {
		if (!active) return;
		const quoted = parts === 1 && quoteKind !== "";
		tokens.push({ kind: "word", value: val, raw, quoted, quote: quoted ? quoteKind : "" });
		val = "";
		raw = "";
		active = false;
		parts = 0;
		quoteKind = "";
	};

	const consumeGroup = (start: number, openIdx: number, open: string, close: string): number => {
		const [nextIdx, inner] = scanBalanced(cmd, openIdx, open, close);
		inners.push(inner);
		const slice = cmd.slice(start, nextIdx);
		val += slice;
		raw += slice;
		return nextIdx;
	};

	let i = 0;
	while (i < cmd.length) {
		const c = cmd.charAt(i);
		const atStatementStart = tokens.at(-1)?.kind !== "word";
		const here = c === "@" && !active ? readHereString(cmd, i) : undefined;
		let assign: RegExpExecArray | null = null;
		if (c === "$" && !active && atStatementStart) {
			ASSIGN_HEAD_RE.lastIndex = i;
			assign = ASSIGN_HEAD_RE.exec(cmd);
		}
		if (c === " " || c === "\t" || c === "\r") {
			flush();
			i++;
		} else if (c === "\n") {
			flush();
			tokens.push({ kind: "sep", value: ";" });
			i++;
		} else if (c === "<" && cmd[i + 1] === "#") {
			flush();
			const end = cmd.indexOf("#>", i + 2);
			i = end < 0 ? cmd.length : end + 2;
		} else if (c === "#" && !active) {
			const end = cmd.indexOf("\n", i + 1);
			i = end < 0 ? cmd.length : end;
		} else if (c === "`" && (cmd[i + 1] === "\n" || (cmd[i + 1] === "\r" && cmd[i + 2] === "\n"))) {
			i += cmd[i + 1] === "\r" ? 3 : 2;
		} else if ((c === "&" && cmd[i + 1] === "&") || (c === "|" && cmd[i + 1] === "|")) {
			flush();
			tokens.push({ kind: "sep", value: c === "&" ? "&&" : "||" });
			i += 2;
		} else if (!active && (c === "&" || (c === "." && /['"$(]/.test(cmd.charAt(i + 1))))) {
			// `&'Remove-Item'` and `.'x'`: the operator ends where the name starts, whatever follows it.
			tokens.push(bareWord(c));
			i++;
		} else if (c === ";" || c === "|") {
			flush();
			tokens.push({ kind: "sep", value: c });
			i++;
		} else if (here !== undefined) {
			active = true;
			parts++;
			quoteKind = here.quote;
			val += here.body;
			raw += cmd.slice(i, here.end);
			if (here.quote === '"') collectSubexpressions(here.body, inners);
			i = here.end;
		} else if (c === "'") {
			active = true;
			parts++;
			quoteKind = "'";
			raw += "'";
			i++;
			while (i < cmd.length) {
				if (cmd[i] === "'" && cmd[i + 1] === "'") {
					val += "'";
					raw += "''";
					i += 2;
				} else if (cmd[i] === "'") {
					raw += "'";
					i++;
					break;
				} else {
					val += cmd.charAt(i);
					raw += cmd.charAt(i);
					i++;
				}
			}
		} else if (c === '"') {
			active = true;
			parts++;
			quoteKind = '"';
			raw += '"';
			i++;
			while (i < cmd.length) {
				const ch = cmd.charAt(i);
				if (ch === "`" && i + 1 < cmd.length) {
					const next = cmd.charAt(i + 1);
					val += BACKTICK_ESCAPES[next] ?? next;
					raw += `\`${next}`;
					i += 2;
				} else if (ch === "$" && cmd[i + 1] === "(") {
					i = consumeGroup(i, i + 1, "(", ")");
				} else if (ch === '"' && cmd[i + 1] === '"') {
					val += '"';
					raw += '""';
					i += 2;
				} else if (ch === '"') {
					raw += '"';
					i++;
					break;
				} else {
					val += ch;
					raw += ch;
					i++;
				}
			}
		} else if (c === "$" && cmd[i + 1] === "(") {
			active = true;
			parts++;
			quoteKind = "";
			i = consumeGroup(i, i + 1, "(", ")");
		} else if (assign !== null) {
			// `$s=irm $url`: the variable, the operator and the command are three words, as with spaces.
			tokens.push(bareWord(assign[1] ?? ""), bareWord(assign[2] ?? ""));
			i += assign[0].length;
		} else if (c === "(" || c === "{") {
			// `Remove-Item("/")`: at the start of a statement the group is an argument, not part of the command name.
			if (active && quoteKind === "" && atStatementStart && GENERIC_COMMAND_RE.test(val)) flush();
			active = true;
			parts++;
			quoteKind = "";
			i = consumeGroup(i, i, c, c === "(" ? ")" : "}");
		} else if (c === "`" && i + 1 < cmd.length) {
			active = true;
			parts++;
			quoteKind = "";
			val += cmd.charAt(i + 1);
			raw += cmd.slice(i, i + 2);
			i += 2;
		} else {
			active = true;
			if (parts === 0 || quoteKind !== "") {
				parts++;
				quoteKind = "";
			}
			val += c;
			raw += c;
			i++;
		}
	}
	flush();
	return { tokens, inners };
}

export function splitPsSegments(tokens: PsToken[]): Array<[PsWord[], boolean]> {
	const out: Array<[PsWord[], boolean]> = [];
	let cur: PsWord[] = [];
	let piped = false;
	for (const tok of tokens) {
		if (tok.kind === "sep") {
			if (cur.length > 0) out.push([cur, piped]);
			cur = [];
			piped = tok.value === "|";
		} else cur.push(tok);
	}
	if (cur.length > 0) out.push([cur, piped]);
	return out;
}

/** The lowercase command name without a module or directory prefix and without `.exe` (`curl.exe` is `curl`). */
export function cmdletName(raw: string): string {
	const normalized = raw.replaceAll("\\", "/").toLowerCase();
	const base = normalized.slice(normalized.lastIndexOf("/") + 1);
	return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

export function parseParam(word: PsWord): PsParam | undefined {
	if (word.quoted || !word.value.startsWith("-") || word.value.length < 2) return undefined;
	const colon = word.value.indexOf(":");
	return colon >= 0
		? { name: word.value.slice(0, colon).toLowerCase(), attached: word.value.slice(colon + 1) }
		: { name: word.value.toLowerCase(), attached: undefined };
}

export const isParamPrefix = (name: string, full: string, minLen: number): boolean =>
	name.length >= minLen && full.startsWith(name);

export const isSwitchEnabled = (attached: string | undefined): boolean => {
	if (attached === undefined) return true;
	const v = attached.trim().toLowerCase();
	return v !== "$false" && v !== "false" && v !== "0";
};

export function stripQuotes(text: string): string {
	let trimmed = text.trim();
	while (trimmed.length >= 2 && trimmed.startsWith("(") && trimmed.endsWith(")")) {
		trimmed = trimmed.slice(1, -1).trim();
	}
	if (
		trimmed.length >= 2 &&
		((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')))
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}
