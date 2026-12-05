import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizeLineTerminators, prepareQuestionArguments } from "../../../src/core/question/normalize.ts";

describe("question argument normalization properties", () => {
	it("property: normalizeLineTerminators is idempotent and strips every carriage return", () => {
		fc.assert(
			fc.property(fc.string(), (text) => {
				const once = normalizeLineTerminators(text);
				expect(once).not.toContain("\r");
				expect(normalizeLineTerminators(once)).toBe(once);
			}),
			{ numRuns: 100 },
		);
	});

	it("property: prepareQuestionArguments is idempotent and normalizes nested option text fields", () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), fc.string(), (question, label, description) => {
				const raw = {
					question,
					options: JSON.stringify([{ label, description }]),
				};
				const once = prepareQuestionArguments(raw) as {
					question: string;
					options: Array<{ label: string; description: string }>;
				};
				expect(once.question).not.toContain("\r");
				expect(once.options[0]?.label).not.toContain("\r");
				expect(once.options[0]?.description).not.toContain("\r");
				expect(prepareQuestionArguments(once)).toEqual(once);
			}),
			{ numRuns: 50 },
		);
	});
});
