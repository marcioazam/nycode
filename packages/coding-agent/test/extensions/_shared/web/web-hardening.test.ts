import { createServer } from "node:http";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../../../../src/extensions/_shared/web/html-markdown.ts";
import { httpFetch } from "../../../../src/extensions/_shared/web/web-transport.ts";

describe("htmlToMarkdown sentinel safety", () => {
	it("does not inject undefined when input HTML contains sentinel-like text", () => {
		const input = "<p>Literal \uE000PRE999\uE000 and \uE000PRE0\uE000</p><pre>real code</pre>";
		const md = htmlToMarkdown(input);
		expect(md).not.toContain("undefined");
		expect(md).toContain("\uE000PRE999\uE000");
		expect(md).toContain("\uE000PRE0\uE000");
		expect(md).toContain("```\nreal code\n```");
	});

	it("property: arbitrary HTML fragments with sentinel chars never throw or emit spurious undefined fences", () => {
		const chunkArb = fc.oneof(
			fc.constant("<pre>code</pre>"),
			fc.constant("<p>text</p>"),
			fc.constant("<!-- comment -->"),
			fc.constant("<script>alert(1)</script>"),
			fc.constant("\uE000PRE0\uE000"),
			fc.constant("\uE000PRE42\uE000"),
			fc.constant('<a href="https://example.com">link</a>'),
			fc.string({ maxLength: 20 }),
		);

		fc.assert(
			fc.property(fc.array(chunkArb, { maxLength: 10 }), (chunks) => {
				const html = chunks.join("");
				const md = htmlToMarkdown(html);
				expect(typeof md).toBe("string");
				if (!html.includes("undefined")) {
					expect(md).not.toContain("```\nundefined\n```");
				}
			}),
			{ numRuns: 60 },
		);
	});
});

describe("httpFetch null-body status stream draining", () => {
	it("returns a null-body 204 Response and drains the socket cleanly", async () => {
		const server = createServer((_req, res) => {
			res.writeHead(204, { "x-empty": "yes" });
			res.end();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		try {
			const addr = server.address();
			if (!addr || typeof addr === "string") throw new Error("expected TCP server address");
			const response = await httpFetch(new URL(`http://127.0.0.1:${addr.port}/ping`), {
				signal: new AbortController().signal,
				userAgent: "nycode-test",
			});
			expect(response.status).toBe(204);
			expect(response.body).toBeNull();
			expect(response.headers.get("x-empty")).toBe("yes");
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
