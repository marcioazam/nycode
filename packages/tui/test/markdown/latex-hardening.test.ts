import assert from "node:assert";
import { describe, it } from "node:test";
import { renderLatex } from "../../src/index.ts";

/** Characters that `trimEnd`, non-global `RegExp#exec` and `indexOf` look at while `run` executes. */
function scannedCharacters(run: () => void): number {
	const trimEnd = String.prototype.trimEnd;
	const exec = RegExp.prototype.exec;
	const indexOf = String.prototype.indexOf;
	let chars = 0;
	String.prototype.trimEnd = function (this: string): string {
		chars += this.length;
		return trimEnd.call(this);
	};
	RegExp.prototype.exec = function (this: RegExp, input: string): RegExpExecArray | null {
		if (!this.global) chars += input.length;
		return exec.call(this, input);
	};
	String.prototype.indexOf = function (this: string, search: string, from?: number): number {
		const result = indexOf.call(this, search, from);
		chars += (result >= 0 ? result : this.length) - (from ?? 0);
		return result;
	};
	try {
		run();
	} finally {
		String.prototype.trimEnd = trimEnd;
		RegExp.prototype.exec = exec;
		String.prototype.indexOf = indexOf;
	}
	return chars;
}

describe("renderLatex hardening", () => {
	// Commands come from untrusted text; a plain object lookup would also find Object.prototype members.
	it("treats prototype member names as unknown commands", () => {
		for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "__proto__"]) {
			for (const source of [`\\${name}`, `\\not{${name}}`, `\\hat{${name}}`, `\\mathbb{${name}}`]) {
				const rendered = renderLatex(source);
				assert.ok(!/native code|\[object/.test(rendered ?? ""), `${source} -> ${rendered}`);
			}
			// A command name is letters only: `\__proto__` is `\_` followed by text, not a command.
			if (/^[A-Za-z]+$/.test(name)) assert.strictEqual(renderLatex(`\\${name}`), undefined, name);
		}
	});

	// A source that already holds a layout marker would make renderLayout follow it back into itself.
	it("rejects sources that hold reserved marker characters", () => {
		for (const reserved of ["\u{f0000}", "\u{f0001}", "\u{f0002}", "\u{f0004}", "\u{f0005}", "\u0000"]) {
			assert.strictEqual(renderLatex(`a${reserved}b`), undefined, JSON.stringify(reserved));
			assert.strictEqual(renderLatex(`a${reserved}b`, { display: true }), undefined, JSON.stringify(reserved));
		}
		assert.doesNotThrow(() => renderLatex("\\frac{\u{f0000}0\u{f0001}}{x}", { display: true }));
		assert.strictEqual(renderLatex("\\frac{\u{f0000}0\u{f0001}}{x}", { display: true }), undefined);
	});

	it("does not throw on environments with very many rows", () => {
		for (const environment of ["matrix", "cases", "aligned"]) {
			const source = `\\begin{${environment}}${"a\\\\".repeat(200_000)}\\end{${environment}}`;
			assert.doesNotThrow(() => renderLatex(source, { display: true }), environment);
		}
	});

	describe("work is linear in the source length", () => {
		// The parser used to call trimEnd on the whole result per operator, which flattens the string each time.
		for (const [name, unit] of [
			["relation", "="],
			["superscript", "x^1"],
			["negative space", "a\\!"],
			["trailing dot", "."],
			["subscript", "a_b"],
		] as const) {
			it(name, () => {
				const source = unit.repeat(20_000);
				const scanned = scannedCharacters(() => renderLatex(source));
				assert.ok(scanned < 40 * source.length, `${scanned} characters scanned for ${source.length}`);
			});
		}

		// Each nesting level searches the rest of the source for its end marker.
		it("nested environments", () => {
			const depth = 200;
			const source = `${"\\begin{equation}".repeat(depth)}x${"\\end{equation}".repeat(depth)}`;
			const scanned = scannedCharacters(() => renderLatex(source));
			assert.ok(scanned < 1000 * source.length, `${scanned} characters scanned for ${source.length}`);
		});
	});
});
