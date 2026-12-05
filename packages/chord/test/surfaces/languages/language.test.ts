// Tests of a language and rendering in it (decision "Messages and languages in the app kit" (3)): a language's
// direction and fallback chain; the locale resolved from the user's pick, the device's languages and the catalogs'
// locales; the render scope, current only while a render runs and nested renders restoring the outer one.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createLanguage } from "../../../src/index.ts";
import { currentLanguage, inLanguage, matchLocale, resolveLocale } from "../../../src/surfaces/languages/language.ts";
import { NO_TRANSLATIONS } from "../../../src/surfaces/languages/translations.ts";

const language = (locale: string) => createLanguage(locale, NO_TRANSLATIONS, () => {});

describe("a language", () => {
	it("has its locale's direction and its chain of bases", () => {
		expect(language("de").dir).toBe("ltr");
		expect(language("ar").dir).toBe("rtl");
		expect(language("he-IL").dir).toBe("rtl");
		expect(language("pt-BR").chain).toEqual(["pt-BR", "pt"]);
		expect(language("zh-Hant-TW").chain).toEqual(["zh-Hant-TW", "zh-Hant", "zh"]);
	});

	it("marks right-to-left scripts outside the modern subset as rtl and keeps explicit ltr overrides ltr (S04R4-3)", () => {
		for (const locale of ["phn", "xpr", "pal", "xsa"]) {
			expect(language(locale).dir).toBe("rtl");
		}
		expect(language("ar-Latn").dir).toBe("ltr");

		// Fallback table when a runtime does not expose `getTextInfo` / `textInfo`.
		const proto = Intl.Locale.prototype as Record<string, unknown>;
		const getTextInfo = Object.getOwnPropertyDescriptor(proto, "getTextInfo");
		const textInfo = Object.getOwnPropertyDescriptor(proto, "textInfo");
		try {
			delete proto.getTextInfo;
			delete proto.textInfo;
			for (const locale of ["phn", "xpr", "pal", "xsa"]) {
				expect(language(locale).dir).toBe("rtl");
			}
			expect(language("ar-Latn").dir).toBe("ltr");
		} finally {
			if (getTextInfo !== undefined) Object.defineProperty(proto, "getTextInfo", getTextInfo);
			if (textInfo !== undefined) Object.defineProperty(proto, "textInfo", textInfo);
		}
	});
});

describe("matching a locale", () => {
	it("takes the first preference offered: itself, a base, or another region of its language", () => {
		expect(matchLocale(["fr", "de"], ["de", "en"])).toBe("de");
		expect(matchLocale(["de-AT"], ["de", "en"])).toBe("de");
		expect(matchLocale(["de-AT"], ["de-DE", "en"])).toBe("de-DE");
		expect(matchLocale(["pt-br"], ["pt", "pt-BR"])).toBe("pt-BR");
		expect(matchLocale(["ja"], ["de", "en"])).toBeUndefined();
	});

	it("skips a device language that is no tag", () => {
		expect(matchLocale(["not a tag", "de"], ["de"])).toBe("de");
	});

	it("properties: a match is always one of the offered; an offered exact tag matches itself", () => {
		const tag = fc.constantFrom("de", "de-AT", "en", "en-US", "fr", "pt", "pt-BR", "zh-Hant-TW");
		fc.assert(
			fc.property(
				fc.array(tag, { minLength: 1, maxLength: 5 }),
				fc.array(tag, { maxLength: 4 }),
				(offered, preferred) => {
					const matched = matchLocale(preferred, offered);
					if (matched !== undefined) expect(offered).toContain(matched);
					for (const wanted of preferred) {
						if (offered.includes(wanted) && matchLocale([wanted], offered) !== undefined) {
							expect(matchLocale([wanted], offered)).toBe(wanted);
						}
					}
					// No preference offered at all: only a same-language relative can match.
					if (matched === undefined) {
						for (const wanted of preferred) {
							const language = wanted.split("-")[0];
							expect(offered.some((each) => each.split("-")[0] === language)).toBe(false);
						}
					}
				},
			),
		);
	});

	it("resolves the user's pick first, then the device's, then English, then the first offered", () => {
		expect(resolveLocale("fr", ["de"], ["de", "en", "fr"])).toBe("fr");
		expect(resolveLocale("it", ["de"], ["de", "en", "fr"])).toBe("de");
		expect(resolveLocale(null, ["ja"], ["de", "en"])).toBe("en");
		expect(resolveLocale(null, ["ja"], ["de", "fr"])).toBe("de");
		expect(resolveLocale(null, [], [])).toBe("en");
	});
});

describe("the render scope", () => {
	it("is current only while a render runs, and a nested render restores the outer", () => {
		const de = language("de");
		const fr = language("fr");
		expect(currentLanguage()).toBeUndefined();
		const seen = inLanguage(de, () => [
			currentLanguage(),
			inLanguage(fr, () => currentLanguage()),
			currentLanguage(),
		]);
		expect(seen).toEqual([de, fr, de]);
		expect(currentLanguage()).toBeUndefined();
		expect(() =>
			inLanguage(de, () => {
				throw new Error("render failed");
			}),
		).toThrow("render failed");
		expect(currentLanguage()).toBeUndefined();
	});
});
