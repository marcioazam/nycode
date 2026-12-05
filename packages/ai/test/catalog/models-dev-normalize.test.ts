import { describe, expect, it } from "vitest";
import { type ModelsDevV2Model, modelsDevCost, normalizeModelsDevModel } from "../../catalog/sources/models-dev.ts";

type InputOverride = { when: Record<string, unknown>; price: number };

function modelWithInputOverrides(overrides: InputOverride[]): ModelsDevV2Model {
	return {
		id: "m",
		type: "chat",
		name: "M",
		modalities: { input: ["text"], output: ["text"] },
		capabilities: { tools: { supported: true }, reasoning: { supported: false } },
		cost: { text: { input: { price: 1, overrides }, output: { price: 2 } } },
		api: {},
	};
}

function tiersOf(overrides: InputOverride[]) {
	return modelsDevCost(normalizeModelsDevModel(modelWithInputOverrides(overrides)).cost).tiers;
}

describe("models.dev context-size price overrides", () => {
	it("starts an exclusive bound at the listed size", () => {
		expect(tiersOf([{ when: { context: { gt: 200000 } }, price: 3 }])).toEqual([
			{ inputTokensAbove: 200000, input: 3, output: 2, cacheRead: 0, cacheWrite: 0 },
		]);
	});

	// ModelCost tiers apply to prompts strictly above `inputTokensAbove` (src/models.ts), so a prompt of exactly
	// 200000 tokens is already in an inclusive `gte: 200000` tier.
	it("starts an inclusive bound one token earlier", () => {
		expect(tiersOf([{ when: { context: { gte: 200000 } }, price: 3 }])).toEqual([
			{ inputTokensAbove: 199999, input: 3, output: 2, cacheRead: 0, cacheWrite: 0 },
		]);
	});

	it("ignores overrides that are not a plain context size", () => {
		expect(
			tiersOf([
				{ when: { context: null }, price: 3 },
				{ when: { context: 200000 }, price: 3 },
				{ when: { context: {} }, price: 3 },
				{ when: { context: { gt: "200000" } }, price: 3 },
				{ when: { region: "eu" }, price: 3 },
				{ when: { context: { gt: 1 }, region: "eu" }, price: 3 },
			]),
		).toBeUndefined();
	});
});

describe("normalizeModelsDevModel", () => {
	it("reports per-token prices and leaves missing optional fields undefined", () => {
		const normalized = normalizeModelsDevModel(modelWithInputOverrides([]));
		expect(normalized.cost).toEqual({ input: 1, output: 2, cacheRead: undefined, cacheWrite: undefined });
		expect(normalized.status).toBeUndefined();
		expect(normalized.reasoningOptions).toBeUndefined();
		expect(normalized.toolCall).toBe(true);
	});

	it("drops prices that are not per token", () => {
		const model = modelWithInputOverrides([]);
		model.cost = { text: { input: { unit: "image", price: 1 }, output: { price: 2 } } };
		expect(normalizeModelsDevModel(model).cost).toEqual({});
	});
});
