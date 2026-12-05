import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { quotePosix, quotePowerShell } from "../../src/ssh/remote-shell-quoting.ts";

describe("quotePowerShell", () => {
	it("doubles an ASCII single quote", () => {
		expect(quotePowerShell("C:\\Users\\o'brien")).toBe("'C:\\Users\\o''brien'");
	});

	// PowerShell also ends a single-quoted string at U+2018..U+201B: a profile folder named O’Brien broke the launch.
	it("doubles the typographic single quotes PowerShell also reads as quotes", () => {
		for (const quote of ["\u2018", "\u2019", "\u201a", "\u201b"]) {
			expect(quotePowerShell(`C:\\Users\\O${quote}Brien`)).toBe(`'C:\\Users\\O${quote}${quote}Brien'`);
		}
	});

	it("leaves other characters alone", () => {
		expect(quotePowerShell('a "b" $c `d')).toBe("'a \"b\" $c `d'");
	});
});

describe("quotePosix", () => {
	it("closes, escapes and reopens around a single quote", () => {
		expect(quotePosix("it's")).toBe("'it'\\''s'");
		expect(quotePosix("\u2019$HOME")).toBe("'\u2019$HOME'");
	});

	it.skipIf(process.platform === "win32")("reaches a real sh unchanged, whatever the bytes", () => {
		const hostile = ["", "it's", "'", "''", "$(id)", "`id`", "a\nb", "-n", "\\'\\", `\${HOME}`, "*", "\u2019 é 😀"];
		for (const value of hostile) {
			expect(execFileSync("sh", ["-c", `printf %s ${quotePosix(value)}`], { encoding: "utf8" })).toBe(value);
		}
	});
});
