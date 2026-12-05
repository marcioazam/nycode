import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../../../catalog/build.ts";
import { openAiStandardCost } from "../../../../catalog/families/openai.ts";
import openaiCodex from "../../../../catalog/providers/openai/openai-codex.ts";
import type { CatalogSources } from "../../../../catalog/sources/index.ts";

const sources: CatalogSources = {
	modelsDev: {},
	modelsDevDecisions: {},
	openRouter: { chat: [], images: [], classifiers: [] },
	aiGateway: { chat: [], classifiers: [] },
	nvidiaModelIds: new Map(),
};

describe("openAiStandardCost", () => {
	it("adds OpenAI's long-context tier to the standard price", () => {
		expect(openAiStandardCost("gpt-6-sol")).toEqual({
			input: 2,
			output: 10,
			cacheRead: 0.2,
			cacheWrite: 2.5,
			tiers: [{ inputTokensAbove: 272000, input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5 }],
		});
	});

	it("fails with the model id when the price is unknown", () => {
		expect(() => openAiStandardCost("gpt-unknown")).toThrow("No standard OpenAI price for model gpt-unknown");
	});
});

describe("OpenAI Codex catalog", () => {
	const chat = buildCatalog([openaiCodex], sources, true)["openai-codex"]?.chat ?? [];

	it("lists the ChatGPT-account models with their standard prices", () => {
		expect(chat.map((model) => model.id)).toEqual([
			"gpt-6.2-astra",
			"gpt-6.2-sol",
			"gpt-6.1-sol",
			"gpt-6.1-terra",
			"gpt-6-astra",
			"gpt-6-sol",
			"gpt-6-luna",
			"gpt-5.6-luna",
			"gpt-5.6-sol",
			"gpt-5.6-terra",
		]);
		for (const model of chat) expect(model.cost).toEqual(openAiStandardCost(model.id));
	});

	it("enables tool search and additional tools on every model", () => {
		for (const model of chat) {
			expect(model.compat, model.id).toMatchObject({ supportsToolSearch: true, supportsAdditionalTools: true });
		}
	});

	it("enables mid-conversation effort changes only on the GPT-6 family", () => {
		for (const model of chat) {
			const expected = model.id.startsWith("gpt-6") ? true : undefined;
			expect(model.compat, model.id).toHaveProperty("supportsMidConvoSystemMessages", true);
			expect((model.compat as { supportsMidConvoEffort?: boolean }).supportsMidConvoEffort, model.id).toBe(expected);
		}
	});
});
