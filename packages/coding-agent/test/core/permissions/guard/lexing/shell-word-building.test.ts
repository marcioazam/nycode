// U01-PERM-001/002: words the shell builds before it runs them (ANSI-C quoting, brace expansion) must reach the rules.
import { describe, expect, it } from "vitest";
import { expandAnsiCQuotes } from "../../../../../src/core/permissions/guard/ansi-c.ts";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";
import { expandBraces } from "../../../../../src/core/permissions/guard/lex/braces.ts";
import { QUOTED_PUNCT, ShlexError, shlexSplit } from "../../../../../src/core/permissions/guard/shlex.ts";

const PROJECT = "/tmp/guard-project";

// bypass: true leaves only the always-deny rules, which is where a hidden flag or command matters.
const bash = (command: string) =>
	decide({ tool: "Bash", input: { command }, cwd: PROJECT, project: PROJECT, bypass: true }).kind;

describe("shlexSplit: $'..' and $\"..\"", () => {
	it("decodes ANSI-C escapes the way bash builds the word", () => {
		expect(shlexSplit("rm $'-rf' /", true)).toEqual(["rm", "-rf", "/"]);
		expect(shlexSplit(String.raw`$'\x72m' -rf /`, true)).toEqual(["rm", "-rf", "/"]);
		expect(shlexSplit(String.raw`$'\162\155'`, true)).toEqual(["rm"]);
		expect(shlexSplit(String.raw`$'\u00e9\n\t\\\''`, true)).toEqual(["é\n\t\\'"]);
		expect(shlexSplit("a$'b'c", true)).toEqual(["abc"]);
	});

	it("cuts the word at a NUL, as bash does", () => {
		expect(shlexSplit(String.raw`x$'a\0b'`, true)).toEqual(["xa"]);
	});

	it("drops the $ of a locale-translated double quote", () => {
		expect(shlexSplit('echo $"a b"', true)).toEqual(["echo", "a b"]);
	});

	it("keeps a quoted punctuation-only word literal", () => {
		expect(shlexSplit("find / $';' -delete", true)).toEqual(["find", "/", `${QUOTED_PUNCT};`, "-delete"]);
	});

	it("leaves a plain $ and a $ inside quotes alone", () => {
		expect(shlexSplit("echo $HOME '$'\"'\"'x'", true)).toEqual(["echo", "$HOME", "$'x"]);
		expect(shlexSplit("echo '$'x", true)).toEqual(["echo", "$x"]);
	});

	it("rejects an unclosed ANSI-C quote like any unclosed quote", () => {
		expect(() => shlexSplit("echo $'abc", true)).toThrow(ShlexError);
	});
});

describe("expandAnsiCQuotes", () => {
	it("rewrites to plain single quotes so every lexer sees one quote model", () => {
		expect(expandAnsiCQuotes(String.raw`echo $'it\'s' $"x"`)).toBe(String.raw`echo 'it'\''s' "x"`);
		expect(expandAnsiCQuotes(`echo '$'"'"'a'`)).toBe(`echo '$'"'"'a'`);
		expect(expandAnsiCQuotes(String.raw`echo \$'a'`)).toBe(String.raw`echo \$'a'`);
		expect(expandAnsiCQuotes("echo $'open")).toBe("echo $'open");
	});
});

describe("expandBraces", () => {
	it("writes comma lists out as words, nested ones included", () => {
		expect(expandBraces("{a,b}c")).toBe("ac bc");
		expect(expandBraces("x{1,2{3,4}}")).toBe("x1 x23 x24");
		expect(expandBraces("echo {ls,-l,/}")).toBe("echo ls -l /");
		expect(expandBraces("a{,}")).toBe("a a");
	});

	it("keeps quoted, escaped, parameter and group braces", () => {
		for (const text of [
			"echo '{a,b}'",
			'echo "{a,b}"',
			String.raw`echo \{a,b}`,
			["echo $", "{a,b}"].join(""),
			"{ echo hi; }",
			"find . -exec x {} ;",
		])
			expect(expandBraces(text)).toBe(text);
	});

	it("leaves an expansion above the word budget as written", () => {
		const text = "{a,b}".repeat(13);
		expect(expandBraces(text)).toBe(text);
	});
});

describe("the guard sees the command the shell builds", () => {
	it("denies a recursive root delete spelled with ANSI-C quotes", () => {
		expect(bash("rm $'-rf' /")).toBe("deny");
		expect(bash(String.raw`$'\x72m' -rf /`)).toBe("deny");
		expect(bash("rm -rf $'/'")).toBe("deny");
	});

	it("denies a recursive root delete spelled with a brace list", () => {
		expect(bash("{rm,-rf,/}")).toBe("deny");
		expect(bash("rm {-r,-f} /")).toBe("deny");
		expect(bash("rm -rf /{,}")).toBe("deny");
	});

	it("still reads substitutions and newlines that follow an ANSI-C word with an escaped quote", () => {
		expect(bash(String.raw`echo $'\'' $(rm -rf /)`)).toBe("deny");
		expect(bash(`echo $'\\''\nrm -rf /`)).toBe("deny");
	});

	it("keeps harmless uses allowed", () => {
		expect(bash("echo $'hello\\n'")).toBe("allow");
		expect(bash("echo {a,b}")).toBe("allow");
		expect(bash("echo '{rm,-rf,/}'")).toBe("allow");
		expect(bash('echo "{rm,-rf,/}"')).toBe("allow");
	});
});
