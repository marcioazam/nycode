import { describe, expect, it } from "vitest";
import {
	BIDI_CONTROL_RE,
	escapeBidiControls,
	sanitizeDiffDisplayText,
	splitIncompleteAnsiSuffix,
	stripAnsi,
} from "../../src/text/ansi.ts";

function referenceAnsiRegex(): RegExp {
	const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";
	const osc = `(?:\\u001B\\][\\s\\S]*?${ST})`;
	const csi = "[\\u001B\\u009B][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]";
	return new RegExp(`${osc}|${csi}`, "g");
}

const referenceRegex = referenceAnsiRegex();

function referenceStripAnsi(value: string): string {
	if (!value.includes("\u001B") && !value.includes("\u009B")) {
		return value;
	}
	return value.replace(referenceRegex, "");
}

function getCompatibilityInputs(): string[] {
	const inputs = [
		"plain",
		"a\x1b[31mred\x1b[0mz",
		"a\x1b]8;;https://example.com\x07link\x1b]8;;\x07z",
		"a\x1b]unterminated",
		"a\x1b]funterminated",
		"a\x1bPabc\x1b\\z",
		"a\x1b^abc\x07z",
		"a\x1b_abc\x9cz",
		"a\x90abc\x9cz",
		"a\x9dabc\x9cz",
		"a\x9b31mred",
		"a\x1b(0x",
		"a\x1b*0x",
		"a\x1b+c",
		"a\x1b/0x",
		"a\x1bcok",
		"a\x1b\\ok",
	];
	const chars = [
		"a",
		"f",
		"0",
		"1",
		";",
		":",
		"[",
		"]",
		"(",
		")",
		"#",
		"?",
		"m",
		"P",
		"_",
		"\\",
		"\x07",
		"\x1b",
		"\x9b",
		"\x9c",
		"\x90",
		"\x9d",
	];

	for (const char of chars) {
		inputs.push(`x\x1b${char}y`);
		inputs.push(`x\x9b${char}y`);
		for (let index = 0; index < chars.length; index += 3) {
			inputs.push(`x\x1b${char}${chars[index]}y`);
		}
	}

	return inputs;
}

describe("stripAnsi", () => {
	it("matches chalk strip-ansi for generated compatibility inputs", () => {
		for (const input of getCompatibilityInputs()) {
			expect(stripAnsi(input)).toBe(referenceStripAnsi(input));
		}
	});

	it("throws the same TypeError as chalk strip-ansi for non-string values", () => {
		const stripAnsiUnknown = stripAnsi as (value: unknown) => string;

		for (const value of [undefined, null, 123, {}, Object("x")]) {
			const message = `Expected a \`string\`, got \`${typeof value}\``;
			expect(() => stripAnsiUnknown(value)).toThrow(TypeError);
			expect(() => stripAnsiUnknown(value)).toThrow(message);
		}
	});

	it("strips RIS without leaking the final byte", () => {
		expect(stripAnsi("\x1bcdone")).toBe("done");
	});

	it("strips single-byte ESC sequences without leaking final bytes", () => {
		for (let code = "g".charCodeAt(0); code <= "m".charCodeAt(0); code++) {
			expect(stripAnsi(`\x1b${String.fromCharCode(code)}ok`)).toBe("ok");
		}
		for (let code = "r".charCodeAt(0); code <= "t".charCodeAt(0); code++) {
			expect(stripAnsi(`\x1b${String.fromCharCode(code)}ok`)).toBe("ok");
		}
	});

	it("strips common ANSI sequences used in tool output", () => {
		const input = "a\x1b[31mred\x1b[0m\x1b]8;;https://example.com\x07link\x1b]8;;\x07z";
		expect(stripAnsi(input)).toBe("aredlinkz");
	});

	// https://github.com/earendil-works/pi/issues/11377
	it("strips private-parameter CSI sequences with their parameters", () => {
		expect(stripAnsi("\x1b[<35;59;1Mstep 1")).toBe("step 1");
		expect(stripAnsi("a\x1b[<0;10;20mb")).toBe("ab");
		expect(stripAnsi("a\x1b[>0;276;0cb")).toBe("ab");
		expect(stripAnsi("a\x1b[>cb")).toBe("ab");
		expect(stripAnsi("a\x1b[=5hb")).toBe("ab");
		expect(stripAnsi("a\x9b<35;59;1Mb")).toBe("ab");
	});

	// https://github.com/earendil-works/pi/issues/11377
	it("keeps digits after bare ESC keypad-mode sequences", () => {
		expect(stripAnsi("\x1b[?1h\x1b=123 tests passed")).toBe("123 tests passed");
		expect(stripAnsi("\x1b[?1l\x1b>42 files")).toBe("42 files");
		expect(stripAnsi("\x1b<10 items")).toBe("10 items");
	});
});

describe("splitIncompleteAnsiSuffix", () => {
	// https://github.com/earendil-works/pi/issues/11377
	it("holds back unfinished private-parameter CSI sequences", () => {
		expect(splitIncompleteAnsiSuffix("x\x1b[<35;59")).toEqual({ complete: "x", pending: "\x1b[<35;59" });
		expect(splitIncompleteAnsiSuffix("x\x1b=")).toEqual({ complete: "x\x1b=", pending: "" });
	});
});

describe("bidi and diff display sanitization", () => {
	it("escapes bidi control characters to visible <U+XXXX> markers", () => {
		const input = "a\u202Eb\u2066c\u2069d\u200Ee\u200Ff\u061Cg\uFEFFh";
		const out = escapeBidiControls(input);
		expect(out).toBe("a<U+202E>b<U+2066>c<U+2069>d<U+200E>e<U+200F>f<U+061C>g<U+FEFF>h");
		expect(BIDI_CONTROL_RE.test(out)).toBe(false);
	});

	it("strips ANSI, controls, CR, line separators, and Unicode tags while preserving tabs and UTF-8", () => {
		const input =
			"\t\x1b[31mred\x1b[0m\x1b]8;;https://evil\x07link\x1b]8;;\x07\u202Eok\r\u2028\u2029\u{E0041}src/été 日本.ts";
		expect(sanitizeDiffDisplayText(input)).toBe("\tredlink<U+202E>oksrc/été 日本.ts");
		expect(sanitizeDiffDisplayText(input, { preserveTabs: false })).toBe("redlink<U+202E>oksrc/été 日本.ts");
	});
});
