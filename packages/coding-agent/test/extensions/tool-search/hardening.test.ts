import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	Bm25Ranker,
	createToolSearchDocument,
	type ToolSearchDocument,
	tokenize,
} from "../../../src/extensions/tool-search/tool.ts";

describe("tool-search hardening", () => {
	it("Bm25Ranker avoids NaN when k1=0 or b=1 with empty text documents", () => {
		const docs: ToolSearchDocument[] = [
			{ name: "alpha_tool", text: "" },
			{ name: "beta_tool", text: "search docs" },
		];
		for (const ranker of [new Bm25Ranker({ k1: 0, b: 0.75 }), new Bm25Ranker({ k1: 1.2, b: 1 })]) {
			const matches = ranker.rank("alpha search", docs, 5);
			expect(matches.length).toBeGreaterThan(0);
			for (const match of matches) {
				expect(Number.isFinite(match.score)).toBe(true);
				expect(match.score).toBeGreaterThan(0);
			}
		}
	});

	it("createToolSearchDocument handles circular JavaScript schema objects without stack overflow", () => {
		const cyclic: Record<string, unknown> = {
			type: "object",
			description: "root cycle description",
			properties: {},
		};
		(cyclic.properties as Record<string, unknown>).self = cyclic;
		const doc = createToolSearchDocument({
			name: "cyclic_tool",
			description: "Handles recursive inputs",
			parameters: cyclic,
		});
		expect(doc.name).toBe("cyclic_tool");
		expect(doc.text).toContain("root cycle description");
		expect(doc.text).toContain("self");
	});

	it("property: tokenize and Bm25Ranker invariants hold across arbitrary corpora and queries", () => {
		const docArb = fc.record({
			name: fc.string({ minLength: 1, maxLength: 30 }),
			text: fc.string({ maxLength: 100 }),
			namespaceText: fc.string({ maxLength: 40 }),
		});
		fc.assert(
			fc.property(
				fc.array(docArb, { minLength: 0, maxLength: 12 }),
				fc.string({ maxLength: 40 }),
				fc.integer({ min: 0, max: 15 }),
				(docs, query, limit) => {
					const tokens = tokenize(query);
					for (const tok of tokens) expect(tok.length).toBeGreaterThan(0);

					const ranker = new Bm25Ranker();
					const first = ranker.rank(query, docs, limit);
					const second = ranker.rank(query, docs, limit);
					expect(second).toEqual(first);
					expect(first.length).toBeLessThanOrEqual(Math.min(limit, docs.length));
					for (const match of first) {
						expect(Number.isFinite(match.score)).toBe(true);
						expect(match.score).toBeGreaterThan(0);
					}
				},
			),
			{ numRuns: 100 },
		);
	});
});
