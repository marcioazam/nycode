import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@nycode/tui";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	detectLang,
	palette,
	parseBgAnsi,
	renderCodeBlock,
	resolveLang,
} from "../../../src/extensions/code-blocks/blocks.ts";
import { hljsToAnsi, ONE_DARK } from "../../../src/extensions/code-blocks/syntax.ts";

const textUtils = { visibleWidth, wrapTextWithAnsi, truncateToWidth };
const fallbackPalette = palette("#3572A5", [38, 39, 52], { bg: "", label: "", button: "" });

describe("code-blocks hardening", () => {
	it("does not crash on Object.prototype property names in resolveLang", () => {
		for (const tag of ["toString", "constructor", "valueOf", "__proto__", "hasOwnProperty"]) {
			const lang = resolveLang(tag);
			expect(lang.name).toBe(tag.toLowerCase());
			expect(lang.grammars).toEqual([tag.toLowerCase()]);
		}
	});

	it("rejects out-of-range RGB values in parseBgAnsi", () => {
		expect(parseBgAnsi("\x1b[48;2;256;0;0m")).toBeUndefined();
		expect(parseBgAnsi("\x1b[48;2;0;999;0m")).toBeUndefined();
		expect(parseBgAnsi("\x1b[48;2;255;128;0m")).toEqual([255, 128, 0]);
	});

	it("handles tiny widths (0, 1, 2, 3) in renderCodeBlock without throwing", () => {
		for (const width of [0, 1, 2, 3]) {
			const out = renderCodeBlock(
				{ lines: ["hello"], lang: "python", button: "/copy-code", width, pal: fallbackPalette },
				textUtils,
			);
			expect(out.length).toBeGreaterThanOrEqual(4);
			for (const line of out) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}
	});

	it("ignores Object.prototype class names in hljsToAnsi style lookup", () => {
		const out = hljsToAnsi('<span class="hljs-toString hljs-constructor">hello</span>', ONE_DARK);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("hello");
	});

	it("property: resolveLang and detectLang never throw on arbitrary strings", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 100 }), (input) => {
				const lang = resolveLang(input);
				expect(typeof lang.name).toBe("string");
				expect(Array.isArray(lang.grammars)).toBe(true);
				const detected = detectLang(input);
				expect(detected === undefined || typeof detected === "string").toBe(true);
			}),
		);
	});

	it("property: renderCodeBlock never exceeds the requested width", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 80 }),
				fc.string({ maxLength: 40 }),
				fc.array(fc.string({ maxLength: 40 }), { maxLength: 5 }),
				(width, lang, lines) => {
					const out = renderCodeBlock(
						{ lines, lang, button: "/copy-code", width, pal: fallbackPalette },
						textUtils,
					);
					for (const line of out) {
						expect(visibleWidth(line)).toBeLessThanOrEqual(width);
					}
				},
			),
			{ numRuns: 50 },
		);
	});
});
