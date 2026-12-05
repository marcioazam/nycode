import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { renderMermaid } from "../../../src/core/mermaid/mermaid.ts";

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

describe("renderMermaid hardening", () => {
	// U01-RB-010
	it("falls back when node or edge labels contain terminal control characters", () => {
		expect(renderMermaid("graph TD\nA[ok\u001b[31mred] --> B[end]", 80, false)).toEqual({
			kind: "fallback",
			reason: "warnings",
		});
		expect(renderMermaid("graph TD\nA[start] -->|x\ry| B[end]", 80, false)).toEqual({
			kind: "fallback",
			reason: "warnings",
		});
		expect(renderMermaid("graph TD\nA[a\tb] --> B[end]", 80, false)).toEqual({
			kind: "fallback",
			reason: "warnings",
		});
	});

	it("property: arbitrary input never throws and rendered output respects width without control characters", () => {
		fc.assert(
			fc.property(fc.string(), fc.integer({ min: 10, max: 120 }), (source, width) => {
				const out = renderMermaid(source, width, false);
				if (out.kind === "rendered") {
					expect(out.width).toBeLessThanOrEqual(width);
					for (const line of out.lines) {
						expect([...line].length).toBeLessThanOrEqual(width);
						expect(CONTROL_CHAR_RE.test(line)).toBe(false);
					}
				}
			}),
			{ numRuns: 100 },
		);
	});
});
