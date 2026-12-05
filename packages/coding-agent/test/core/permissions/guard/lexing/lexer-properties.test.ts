// Property tests of the guard's word builders: they must never throw anything but their documented error, and a
// text without the construct they handle comes back unchanged.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { expandAnsiCQuotes } from "../../../../../src/core/permissions/guard/ansi-c.ts";
import { expandBraces } from "../../../../../src/core/permissions/guard/lex/braces.ts";
import { tokenize } from "../../../../../src/core/permissions/guard/lex/tokens.ts";
import { ShlexError, shlexSplit } from "../../../../../src/core/permissions/guard/shlex.ts";

const shellish = fc.string({ unit: fc.constantFrom(..."ab ,{}$'\"\\;|&()<>\n\tx0".split("")), maxLength: 60 });

describe("guard lexer properties", () => {
	it("shlexSplit throws only ShlexError", () => {
		fc.assert(
			fc.property(shellish, (text) => {
				try {
					shlexSplit(text, true);
				} catch (error) {
					expect(error).toBeInstanceOf(ShlexError);
				}
			}),
		);
	});

	it("tokenize never throws", () => {
		fc.assert(fc.property(shellish, (text) => Array.isArray(tokenize(text))));
	});

	it("expandBraces leaves a text without a comma brace list unchanged", () => {
		fc.assert(
			fc.property(
				shellish.filter((text) => !text.includes("{")),
				(text) => expandBraces(text) === text,
			),
		);
	});

	it("expandBraces never loses the characters outside the braces of a one-word list", () => {
		fc.assert(
			fc.property(fc.stringMatching(/^[a-z]{0,4}$/), fc.stringMatching(/^[a-z]{0,4}$/), (pre, post) => {
				expect(expandBraces(`${pre}{x,y}${post}`)).toBe(`${pre}x${post} ${pre}y${post}`);
			}),
		);
	});

	it("expandAnsiCQuotes leaves a text without $' or $\" unchanged", () => {
		fc.assert(
			fc.property(
				shellish.filter((text) => !text.includes("$")),
				(text) => expandAnsiCQuotes(text) === text,
			),
		);
	});

	it("a plain ASCII $'..' word and its plain-quoted form tokenize alike", () => {
		fc.assert(
			fc.property(fc.stringMatching(/^[a-z0-9 -]{0,12}$/), (body) => {
				expect(shlexSplit(`echo $'${body}'`, true)).toEqual(shlexSplit(`echo '${body}'`, true));
			}),
		);
	});
});
