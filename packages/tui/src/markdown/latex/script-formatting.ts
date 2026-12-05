import { lookup, SUBSCRIPTS, SUPERSCRIPTS } from "./symbol-tables.ts";

function replaceCharacters(value: string, replacements: Readonly<Record<string, string>>): string | undefined {
	let result = "";
	for (const character of value) {
		const replacement = lookup(replacements, character);
		if (replacement === undefined) {
			return undefined;
		}
		result += replacement;
	}
	return result;
}

function normalizeScriptValue(value: string): string {
	// `\s*([=+-])\s*` backtracks on a long run of spaces. Drop the spaces around `=`, `+` and `-` in one pass.
	const trimmed = value.trim();
	let result = "";
	let index = 0;
	while (index < trimmed.length) {
		const character = trimmed.charAt(index);
		if (isScriptSpace(character)) {
			let next = index;
			while (next < trimmed.length && isScriptSpace(trimmed.charAt(next))) next++;
			if (next < trimmed.length && isScriptOperator(trimmed.charAt(next))) {
				result += trimmed.charAt(next);
				index = next + 1;
				while (index < trimmed.length && isScriptSpace(trimmed.charAt(index))) index++;
				continue;
			}
			result += trimmed.slice(index, next);
			index = next;
			continue;
		}
		result += character;
		index++;
		if (isScriptOperator(character)) {
			while (index < trimmed.length && isScriptSpace(trimmed.charAt(index))) index++;
		}
	}
	return result;
}

function isScriptOperator(character: string): boolean {
	return character === "=" || character === "+" || character === "-";
}

function isScriptSpace(character: string): boolean {
	return (
		character === " " ||
		character === "\t" ||
		character === "\n" ||
		character === "\r" ||
		character === "\f" ||
		character === "\v"
	);
}

export function formatUnicodeScript(value: string, kind: "sub" | "sup"): string | undefined {
	return replaceCharacters(normalizeScriptValue(value), kind === "sub" ? SUBSCRIPTS : SUPERSCRIPTS);
}

export function formatScript(value: string, kind: "sub" | "sup"): string {
	value = normalizeScriptValue(value);
	const unicode = formatUnicodeScript(value, kind);
	if (unicode !== undefined) {
		return unicode;
	}

	const prefix = kind === "sub" ? "_" : "^";
	if (Array.from(value).length === 1 || (kind === "sub" && /^[A-Za-z]+$/.test(value))) {
		return `${prefix}${value}`;
	}
	return `${prefix}(${value})`;
}

export function formatFraction(numerator: string, denominator: string): string {
	numerator = numerator.trim();
	denominator = denominator.trim();
	const simpleNumerator = /^[\p{L}\p{N}.]+$/u.test(numerator);
	const simpleDenominator = /^[\p{N}.]+$/u.test(denominator) || Array.from(denominator).length === 1;
	return `${simpleNumerator ? numerator : `(${numerator})`}/${simpleDenominator ? denominator : `(${denominator})`}`;
}

export function formatRoot(value: string, symbol = "√"): string {
	value = value.trim();
	return /^[\p{L}\p{N}.]+$/u.test(value) ? `${symbol}${value}` : `${symbol}(${value})`;
}

/**
 * Output of a parse, kept as parts. Operators trim or inspect the end of the output, and on one long string every
 * such call would flatten the whole string again; here they only touch the last parts.
 */
export class OutputBuffer {
	private readonly parts: string[] = [];

	push(text: string): void {
		if (text) this.parts.push(text);
	}

	/** Remove trailing whitespace, as `trimEnd` does on the joined text. */
	trimEnd(): void {
		while (this.parts.length > 0) {
			const trimmed = (this.parts.pop() ?? "").trimEnd();
			if (trimmed) {
				this.parts.push(trimmed);
				return;
			}
		}
	}

	/** Remove `suffix` (one marker, always inside the last part) when the output ends with it. */
	removeSuffix(suffix: string): boolean {
		const last = this.parts.at(-1);
		if (last === undefined || !last.endsWith(suffix)) return false;
		this.parts.pop();
		this.push(last.slice(0, -suffix.length));
		return true;
	}

	/** Match `pattern` against the last part; layout markers are always pushed whole, so none spans two parts. */
	matchEnd(pattern: RegExp): RegExpExecArray | null {
		const last = this.parts.at(-1);
		return last === undefined ? null : pattern.exec(last);
	}

	toString(): string {
		return this.parts.join("");
	}
}
