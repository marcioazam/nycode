// Under bypass the question tool asks nobody: every question is delegated back to the model.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../src/core/extensions/types.ts";
import { captureTool } from "./question-fixtures.ts";

afterEach(() => vi.unstubAllEnvs());

describe("question under bypass", () => {
	it("returns a delegated answer without opening any UI, for one question or a batch", async () => {
		vi.stubEnv("NYCODE_BYPASS_PERMISSIONS", "1");
		const custom = vi.fn();
		const select = vi.fn();
		const ctx = { hasUI: true, ui: { custom, select } } as unknown as ExtensionContext;
		const tool = captureTool();
		const opts = [{ label: "a" }, { label: "b" }];

		const one = await tool.execute("q1", { question: "Which?", options: opts }, undefined, undefined, ctx);
		expect(one.content[0].text).toContain("Bypass is on");
		expect(one.details).toMatchObject({ question: "Which?", options: ["a", "b"], answer: "", delegated: true });

		const many = await tool.execute(
			"q2",
			{
				questions: [
					{ question: "One?", options: opts },
					{ question: "Two?", options: opts },
				],
			},
			undefined,
			undefined,
			ctx,
		);
		expect(many.details.questions.map((d) => d.delegated)).toEqual([true, true]);
		expect(custom).not.toHaveBeenCalled();
		expect(select).not.toHaveBeenCalled();
	});
});
