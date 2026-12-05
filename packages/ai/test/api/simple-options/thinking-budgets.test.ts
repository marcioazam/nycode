import { describe, expect, it } from "vitest";
import {
	adjustMaxTokensForThinking,
	buildBaseOptions,
	clampReasoning,
	DEFAULT_THINKING_BUDGETS,
	thinkingBudgetForLevel,
} from "../../../src/api/simple-options.ts";
import type { Model } from "../../../src/types/model-types.ts";
import type { SimpleStreamOptions, ThinkingBudgets } from "../../../src/types/request-options.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

const model: Model<"anthropic-messages"> = {
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "http://127.0.0.1:9",
	reasoning: true,
	input: ["text"],
	cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	contextWindow: 200_000,
	maxTokens: 16_384,
};
const context = normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] });

describe("thinking budgets", () => {
	it("uses the default budget of each level and clamps xhigh and max to high", () => {
		expect(thinkingBudgetForLevel("medium")).toBe(DEFAULT_THINKING_BUDGETS.medium);
		expect(thinkingBudgetForLevel("xhigh")).toBe(DEFAULT_THINKING_BUDGETS.high);
		expect(clampReasoning("max")).toBe("high");
		expect(clampReasoning(undefined)).toBeUndefined();
	});

	it("applies a custom budget and falls back to the default for a level set to undefined", () => {
		const custom: ThinkingBudgets = { low: 3000 };
		// A JavaScript caller can leave a level present but undefined; the type forbids it under exactOptionalPropertyTypes.
		Reflect.set(custom, "medium", undefined);
		expect(thinkingBudgetForLevel("low", custom)).toBe(3000);
		expect(thinkingBudgetForLevel("medium", custom)).toBe(DEFAULT_THINKING_BUDGETS.medium);
	});

	it("keeps an answer room when the budget does not fit under the response ceiling", () => {
		const fit = adjustMaxTokensForThinking(undefined, 4096, "high");
		expect(fit.maxTokens).toBe(4096);
		expect(fit.thinkingBudget).toBe(4096 - 1024);
	});
});

describe("buildBaseOptions", () => {
	it("drops the simple-only fields and keeps absent keys absent", () => {
		const options: SimpleStreamOptions = {
			reasoning: "high",
			thinkingBudgets: { high: 5000 },
			fallbackModels: ["other"],
			deferred: true,
			sessionId: "s1",
		};
		const base = buildBaseOptions(model, context, options);
		expect(Object.keys(base).sort()).toEqual(["maxTokens", "sessionId"]);
		expect(base.sessionId).toBe("s1");
	});

	it("prefers the explicit api key argument over the option", () => {
		expect(buildBaseOptions(model, context, { apiKey: "from-options" }, "from-argument").apiKey).toBe(
			"from-argument",
		);
		expect(buildBaseOptions(model, context, { apiKey: "from-options" }).apiKey).toBe("from-options");
	});
});
