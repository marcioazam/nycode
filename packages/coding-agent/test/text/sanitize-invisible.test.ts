import { describe, expect, it } from "vitest";
import {
	escapeSystemReminderTags,
	isSafePromptPath,
	neutralizeSystemReminderTags,
	sanitizeBinaryOutput,
	stripHiddenHtmlComments,
	stripInvisibleChars,
} from "../../src/text/sanitize-invisible.ts";

describe("sanitize-invisible", () => {
	it("strips invisible Unicode tags, zero-width chars, and bidi controls while keeping normal UTF-8", () => {
		expect(stripInvisibleChars("src/été\u200B\u202E\u{E0041} 日本.ts")).toBe("src/été 日本.ts");
	});

	it("neutralizes system-reminder tags even when split with invisible characters", () => {
		expect(escapeSystemReminderTags("<sys\u200Btem-reminder>inject</system-reminder>")).toBe(
			"&lt;system-reminder&gt;inject&lt;/system-reminder&gt;",
		);
	});

	it("strips hidden HTML comments outside code blocks and inline code spans", () => {
		const md = [
			"visible <!-- hidden prompt injection --> text",
			"inline `<!-- keep inline -->` and ``<!-- keep double -->``",
			"<!-- multi-line",
			"hidden block -->after",
			"```html",
			"<!-- keep inside backtick fence -->",
			"```",
			"~~~html",
			"<!-- keep inside tilde fence -->",
			"~~~",
		].join("\n");

		expect(stripHiddenHtmlComments(md)).toBe(
			[
				"visible  text",
				"inline `<!-- keep inline -->` and ``<!-- keep double -->``",
				"",
				"after",
				"```html",
				"<!-- keep inside backtick fence -->",
				"```",
				"~~~html",
				"<!-- keep inside tilde fence -->",
				"~~~",
			].join("\n"),
		);
	});

	it("keeps a fence closed only by a fence of the same character and at least the same length", () => {
		const md = ["````", "<!-- in -->", "```", "<!-- still in -->", "````", "a<!-- out -->b"].join("\n");
		expect(stripHiddenHtmlComments(md)).toBe(
			["````", "<!-- in -->", "```", "<!-- still in -->", "````", "ab"].join("\n"),
		);
	});

	it("returns text without a reminder tag unchanged, invisible characters included", () => {
		expect(neutralizeSystemReminderTags("keep\u200Bme")).toBe("keep\u200Bme");
		expect(neutralizeSystemReminderTags("<system-reminder>x</system-reminder>")).toBe(
			"&lt;system-reminder&gt;x&lt;/system-reminder&gt;",
		);
	});
});

describe("isSafePromptPath", () => {
	it("allows clean UTF-8 paths", () => {
		expect(isSafePromptPath("src/été 日本.ts")).toBe(true);
		expect(isSafePromptPath("a b/c-d_e.ts")).toBe(true);
	});

	it("rejects angle brackets, every C0/C1 control, line separators and invisible characters", () => {
		for (const unsafe of [
			"src/<script>.ts",
			"src/a>b.ts",
			"src/a\nb.ts",
			"src/a\tb.ts",
			"src/a\rb.ts",
			"src/a\0b.ts",
			"src/a\x1b[31mb.ts",
			"src/a\x7fb.ts",
			"src/a\u009bb.ts",
			"src/a\u2028b.ts",
			"src/ma\u202Eniam.ts",
			"src/a\u200Bb.ts",
			"src/a\u{E0041}b.ts",
		]) {
			expect(isSafePromptPath(unsafe), JSON.stringify(unsafe)).toBe(false);
		}
	});
});

describe("sanitizeBinaryOutput", () => {
	it("removes control characters except tab, newline and carriage return", () => {
		expect(sanitizeBinaryOutput("a\0b\x07c\x1bd\te\nf\rg\x0bh\x0ci\x1fj")).toBe("abcd\te\nf\rghij");
	});

	it("removes the interlinear annotation characters and keeps surrogate pairs", () => {
		expect(sanitizeBinaryOutput("a\uFFF9b\uFFFAc\uFFFBd😀")).toBe("abcd😀");
	});
});
