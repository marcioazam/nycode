import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../../../catalog/build.ts";
import mistral from "../../../../catalog/providers/labs/mistral.ts";
import { getEffortThinkingLevelMap } from "../../../../catalog/reasoning.ts";
import type { CatalogSources } from "../../../../catalog/sources/index.ts";

const sources: CatalogSources = {
	modelsDev: {},
	modelsDevDecisions: {},
	openRouter: { chat: [], images: [], classifiers: [] },
	aiGateway: { chat: [], classifiers: [] },
	nvidiaModelIds: new Map(),
};

describe("Mistral catalog", () => {
	it("does not synthesize undocumented mistral-medium-3.5 when models.dev omits it", () => {
		const chat = buildCatalog([mistral], sources, true).mistral?.chat ?? [];
		expect(chat.find((model) => model.id === "mistral-medium-3.5")).toBeUndefined();
	});

	it("maps Mistral effort levels and default cache-read pricing from models.dev", () => {
		const withMedium: CatalogSources = {
			...sources,
			modelsDev: {
				mistral: {
					models: {
						"mistral-medium-2604": {
							id: "mistral-medium-2604",
							type: "chat",
							name: "Mistral Medium 3.5",
							modalities: { input: ["text", "image"], output: ["text"] },
							capabilities: {
								tools: { supported: true },
								reasoning: { supported: true, effort: ["none", "high"] },
							},
							limit: { context: 262144, output: 262144 },
							cost: { text: { input: { price: 1.5 }, output: { price: 7.5 } } },
							api: {},
						},
					},
				},
			},
		};
		const chat = buildCatalog([mistral], withMedium, true).mistral?.chat ?? [];
		const medium = chat.find((model) => model.id === "mistral-medium-2604");
		expect(medium?.thinkingLevelMap).toEqual(
			getEffortThinkingLevelMap([{ type: "effort", values: ["none", "high"] }]),
		);
		expect(medium?.thinkingLevelMap).toEqual({
			off: "none",
			minimal: null,
			low: null,
			medium: null,
			high: "high",
			xhigh: null,
			max: null,
		});
		expect(medium?.cost).toEqual({ input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 0 });
	});
});
