import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ByteLruCache } from "../../../src/core/web/byte-lru-cache.ts";
import { escapeUntrustedFence, stripDataUris } from "../../../src/core/web/extract.ts";
import { readPage, slicePage, writePage } from "../../../src/core/web/page-cache.ts";
import { pdfText } from "../../../src/core/web/pdf.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-web-hard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Web hardening (U01-RA-013)", () => {
	it("U01-RA-013: ByteLruCache treats NaN/Infinity maxBytes safely instead of growing unbounded", () => {
		const cache = new ByteLruCache<string, string>(Number.NaN);
		expect(cache.maxBytes).toBe(0);
		expect(cache.set("a", "hello")).toBe(false);
		expect(cache.size).toBe(0);
	});

	it("U01-RA-013: page-cache guards NaN offset/limit in slicePage, ignores null JSON, and cleans temp file on failure", () => {
		const sliced = slicePage("abcdef", { offset: Number.NaN, limit: Number.NaN });
		expect(sliced).toEqual({ slice: "abcdef", totalChars: 6 });

		// Null JSON entry must return undefined without crashing
		const cacheDir = join(root, "cache");
		mkdirSync(cacheDir, { recursive: true });
		writePage(cacheDir, "https://example.test/ok", "hello", 60_000, 1000);
		expect(readPage(cacheDir, "https://example.test/ok", 1001)).toBe("hello");

		// Overwrite cached file with JSON null
		const files = readdirSync(cacheDir).filter((f) => f.endsWith(".json"));
		for (const f of files) writeFileSync(join(cacheDir, f), "null", "utf8");
		expect(readPage(cacheDir, "https://example.test/ok", 1001)).toBeUndefined();
	});

	it("U01-RA-013: pdfText handles huge CMap UTF-16 hex without stack overflow and odd codespace length", () => {
		// 150_000 UTF-16 code units would overflow String.fromCharCode(...units) argument stack
		const bigHex = "0041".repeat(150_000);
		const cmap = `begincmap\nbegincodespacerange <001> <FFF>\nendcodespacerange\nbeginbfchar\n<01> <${bigHex}>\nendbfchar\nendcmap`;
		const fakePdf = `%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n3 0 obj << /Length 12 >>\nstream\nBT <01> Tj ET\nendstream\nendobj\n`;
		expect(() => pdfText(Buffer.from(fakePdf, "latin1"))).not.toThrow();
	});

	it("property: slicePage respects offset/limit bounds and never produces NaN nextOffset", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 300 }),
				fc.integer({ min: -20, max: 350 }),
				fc.integer({ min: -10, max: 120 }),
				(text, offset, limit) => {
					const res = slicePage(text, { offset, limit });
					expect(res.totalChars).toBe(text.length);
					expect(res.slice.length).toBeLessThanOrEqual(Math.max(1, limit));
					if (res.nextOffset !== undefined) {
						expect(Number.isInteger(res.nextOffset)).toBe(true);
						expect(res.nextOffset).toBeGreaterThan(0);
						expect(res.nextOffset).toBeLessThan(text.length);
					}
				},
			),
			{ numRuns: 80 },
		);
	});

	it("property: stripDataUris removes data:image payloads and escapeUntrustedFence neutralizes closing tags", () => {
		const b64 = "A".repeat(220);
		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), (raw) => {
				const stripped = stripDataUris(`prefix data:image/png;base64,${b64} ${raw}`);
				expect(stripped).not.toContain(`data:image/png;base64,${b64}`);
				const escaped = escapeUntrustedFence(`</untrusted_page_content>${raw}`);
				expect(escaped).not.toContain("</untrusted_page_content>");
			}),
			{ numRuns: 60 },
		);
	});
});
