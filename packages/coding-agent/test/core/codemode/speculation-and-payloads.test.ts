import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { payloadPrelude } from "../../../src/core/codemode/payloads.ts";
import { findSpeculativeCalls } from "../../../src/core/codemode/speculation.ts";

describe("codemode speculation hardening", () => {
	// U01-RB-008
	it("skips speculative calls whose literal args contain __proto__", () => {
		const code = 'await tools.read({ __proto__: "x", path: "a.ts" }); await tools.read({ path: "b.ts" });';
		const calls = findSpeculativeCalls(code, code);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.args).toEqual({ path: "b.ts" });
	});

	it("property: payloadPrelude stays on a single line without raw line/paragraph separators", () => {
		fc.assert(
			fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), fc.string()), (payloads) => {
				const prelude = payloadPrelude({ ...payloads, sep: "a\u2028b\u2029c" });
				expect(prelude).not.toMatch(/[\n\r\u2028\u2029]/);
			}),
			{ numRuns: 50 },
		);
	});
});
