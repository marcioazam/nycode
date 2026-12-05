// Differential test of the guard's shlex port against CPython's `shlex` (the oracle the port claims to match).
// The guard decides ask/deny for bash from these tokens, so a silent divergence is a permission bug.
import { spawnSync } from "node:child_process";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { QUOTED_PUNCT, ShlexError, shlexSplit } from "../../../../src/core/permissions/guard/shlex.ts";

const ORACLE = `
import json, shlex, sys
out = []
for text, punct in json.load(sys.stdin):
    lex = shlex.shlex(text, posix=True, punctuation_chars=punct)
    lex.whitespace_split = True
    lex.commenters = ""
    try:
        out.append({"tokens": list(lex)})
    except ValueError as e:
        out.append({"error": str(e)})
json.dump(out, sys.stdout)
`;

type Outcome = { tokens: string[] } | { error: string };

const python = spawnSync("python3", ["-c", "import shlex"], { encoding: "utf8" });
const hasPython = python.status === 0;

function oracle(cases: Array<[string, boolean]>): Outcome[] {
	const r = spawnSync("python3", ["-c", ORACLE], {
		input: JSON.stringify(cases),
		encoding: "utf8",
		maxBuffer: 64 << 20,
	});
	if (r.status !== 0) throw new Error(`python oracle failed: ${r.stderr}`);
	return JSON.parse(r.stdout) as Outcome[];
}

function port(text: string, punct: boolean): Outcome {
	try {
		// QUOTED_PUNCT is the port's one documented difference: Python returns the bare punctuation.
		return { tokens: shlexSplit(text, punct).map((t) => (t.startsWith(QUOTED_PUNCT) ? t.slice(1) : t)) };
	} catch (e) {
		if (e instanceof ShlexError) return { error: e.message };
		throw e;
	}
}

// Shell-significant characters weighted so quotes, escapes and operators meet often.
const shellChar = fc.constantFrom(
	"a",
	"b",
	"-",
	"/",
	".",
	"*",
	"~",
	"=",
	" ",
	"\t",
	"\n",
	"'",
	'"',
	"\\",
	";",
	"|",
	"&",
	"(",
	")",
	"<",
	">",
	"#",
	"$",
);
// Exclude bash `$'...'` and `$"..."` quoting: the port deliberately decodes them like bash, while CPython shlex keeps `$`.
const shellText = fc
	.array(shellChar, { maxLength: 40 })
	.map((cs) => cs.join(""))
	.filter((text) => !text.includes("$'") && !text.includes('$"'));

const PATHOLOGICAL = [
	"",
	"   ",
	"''",
	'""',
	"a''b",
	"'a'\"b\"c",
	"\\",
	"a\\",
	"'unclosed",
	'"unclosed',
	'"a\\"b"',
	"'a\\'",
	'"\\\\"',
	'"\\x"',
	"find / ';' -delete",
	"find / \\; -delete",
	'echo "|" x',
	"a;b|c&&d||e",
	"(a)>b<c",
	"a>>b 2>&1",
	"rm -rf / ; echo",
	"a\nb\rc\td",
	"''x''",
	"x'' ''y",
];

describe.skipIf(!hasPython)("shlexSplit matches CPython shlex", () => {
	it("agrees on pathological inputs and 3000 generated ones, with and without punctuation", () => {
		const generated = fc.sample(shellText, { seed: 20261204, numRuns: 1500 });
		const texts = [...PATHOLOGICAL, ...generated];
		const cases: Array<[string, boolean]> = texts.flatMap(
			(t): Array<[string, boolean]> => [
				[t, false],
				[t, true],
			],
		);
		const expected = oracle(cases);
		const mismatches = cases
			.map(([text, punct], i) => ({ text, punct, port: port(text, punct), python: expected[i] }))
			.filter((c) => JSON.stringify(c.port) !== JSON.stringify(c.python));
		expect(mismatches.slice(0, 5)).toEqual([]);
	});
});
