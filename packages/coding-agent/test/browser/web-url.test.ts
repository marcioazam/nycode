import { describe, expect, it } from "vitest";
import { displayUrl, webUrl } from "../../src/browser/web-url.ts";

describe("webUrl", () => {
	it("normalizes http and https URLs", () => {
		expect(webUrl("https://Example.test/a b")).toBe("https://example.test/a%20b");
		expect(webUrl("http://example.test")).toBe("http://example.test/");
	});

	it("rejects other protocols and non-URLs", () => {
		for (const value of ["javascript:alert(1)", "file:///etc/passwd", "ftp://example.test", "not a url", ""]) {
			expect(webUrl(value)).toBeUndefined();
		}
	});

	it("percent-encodes control characters so they cannot end a terminal hyperlink", () => {
		const url = webUrl("https://example.test/\u001b]8;;\u0007x");
		expect(url).toBeDefined();
		expect(url).not.toMatch(/[\u0000-\u001f\u007f]/);
	});
});

describe("displayUrl", () => {
	it("prints the normalized web URL", () => {
		expect(displayUrl("https://example.test/a b")).toBe("https://example.test/a%20b");
	});

	it("replaces control characters of a string that is not a web URL", () => {
		expect(displayUrl("javascript:\u001b[2J\nalert(1)")).toBe("javascript: [2J alert(1)");
	});
});
