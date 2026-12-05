import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ansiToHtml } from "../../../src/core/export-html/ansi-to-html.ts";

const link = (url: string, text: string, end = "\x1b\\") => `\x1b]8;;${url}${end}${text}\x1b]8;;${end}`;

describe("export HTML ANSI hyperlinks", () => {
	it("converts OSC 8 hyperlinks to anchors", () => {
		expect(ansiToHtml(`see ${link("https://example.com/a?b=1&c=2", "\x1b[4mdocs\x1b[24m")}.`)).toBe(
			'see <a href="https://example.com/a?b=1&amp;c=2"><span style="text-decoration:underline">docs</span></a>.',
		);
		expect(ansiToHtml(link("mailto:me@example.com", "mail", "\x07"))).toBe(
			'<a href="mailto:me@example.com">mail</a>',
		);
	});

	it("keeps styled text nested inside the anchor and closes an unterminated link", () => {
		expect(ansiToHtml(`\x1b[31mred \x1b]8;;https://example.com\x1b\\link`)).toBe(
			'<span style="color:#800000">red </span><a href="https://example.com"><span style="color:#800000">link</span></a>',
		);
	});

	it("drops links with unsafe schemes and other escape sequences", () => {
		expect(ansiToHtml(link("javascript:alert(1)", "x"))).toBe("x");
		expect(ansiToHtml(link("java\x01script:alert(1)", "x"))).toBe("x");
		expect(ansiToHtml("\x1b]0;title\x07a\x1b[2Kb\x1b]133;A\x1b\\c\x1b_nycode:c\x07d\x1be")).toBe("abcde");
	});

	// U01-RB-019
	it("ignores out-of-range 256-color and RGB SGR parameters instead of emitting malformed CSS", () => {
		expect(ansiToHtml("\x1b[38;5;999mtext\x1b[0m")).toBe("text");
		expect(ansiToHtml("\x1b[48;5;300mtext\x1b[0m")).toBe("text");
		expect(ansiToHtml("\x1b[38;2;300;0;0mtext\x1b[0m")).toBe("text");
		expect(ansiToHtml("\x1b[38;5;255mok\x1b[0m")).toBe('<span style="color:#eeeeee">ok</span>');
	});

	it("property: ansiToHtml escapes raw HTML tags and balances span/anchor tags for arbitrary inputs", () => {
		fc.assert(
			fc.property(fc.string(), (raw) => {
				const html = ansiToHtml(raw);
				expect(html).not.toContain("<script");
				expect((html.match(/<span /g) ?? []).length).toBe((html.match(/<\/span>/g) ?? []).length);
				expect((html.match(/<a /g) ?? []).length).toBe((html.match(/<\/a>/g) ?? []).length);
			}),
			{ numRuns: 100 },
		);
	});
});
