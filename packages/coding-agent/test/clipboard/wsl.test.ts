import { describe, expect, it } from "vitest";
import { quotePowerShellString } from "../../src/clipboard/wsl.ts";

// F22-008: PowerShell closes a single-quoted literal at U+2018 to U+201B as well as at the ASCII apostrophe.
describe("quotePowerShellString", () => {
	it("wraps a plain value in single quotes", () => {
		expect(quotePowerShellString("\\\\wsl.localhost\\Ubuntu\\tmp\\clip.txt")).toBe(
			"'\\\\wsl.localhost\\Ubuntu\\tmp\\clip.txt'",
		);
		expect(quotePowerShellString("")).toBe("''");
	});

	it("doubles the ASCII apostrophe and every typographic single quote", () => {
		expect(quotePowerShellString("it's")).toBe("'it''s'");
		for (const quote of ["\u2018", "\u2019", "\u201A", "\u201B"]) {
			expect(quotePowerShellString(`a${quote}; calc; ${quote}b`)).toBe(
				`'a${quote}${quote}; calc; ${quote}${quote}b'`,
			);
		}
	});

	it("leaves double quotes, dollar signs and backticks alone: they are literal inside single quotes", () => {
		expect(quotePowerShellString('a"$b`c\u201Cd')).toBe("'a\"$b`c\u201Cd'");
	});
});
