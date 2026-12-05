import { describe, expect, it } from "vitest";
import { escapeXmlAttr } from "../../src/text/xml-escape.ts";

describe("escapeXmlAttr", () => {
	it("escapes the four characters that could close the attribute or open a tag", () => {
		expect(escapeXmlAttr(`a&b"c<d>e`)).toBe("a&amp;b&quot;c&lt;d&gt;e");
	});

	it("leaves every other character, newlines and non-ASCII included, as it is", () => {
		expect(escapeXmlAttr("src/été 日本\n'.ts")).toBe("src/été 日本\n'.ts");
	});
});
