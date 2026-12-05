import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../catalog/build.ts";
import { type ChatModel, defineProvider } from "../../catalog/define.ts";
import type { CatalogSources } from "../../catalog/sources/index.ts";

const sources: CatalogSources = {
	modelsDev: {},
	modelsDevDecisions: {},
	openRouter: { chat: [], images: [], classifiers: [] },
	aiGateway: { chat: [], classifiers: [] },
	nvidiaModelIds: new Map(),
};

function chatModel(provider: string, id: string, overrides: Partial<ChatModel> = {}): ChatModel {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "https://example.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
		...overrides,
	};
}

describe("buildCatalog", () => {
	it("rejects two definitions with the same provider id", () => {
		const first = defineProvider({ id: "dup", models: () => [chatModel("dup", "a")] });
		const second = defineProvider({ id: "dup", models: () => [chatModel("dup", "b")] });
		expect(() => buildCatalog([first, second], sources, true)).toThrow("Duplicate provider id: dup");
	});

	it("rejects a provider that produces another provider's model", () => {
		const provider = defineProvider({ id: "one", models: () => [chatModel("two", "a")] });
		expect(() => buildCatalog([provider], sources, true)).toThrow("one produced two:a for another provider");
	});

	it("rejects a provider that derives from itself", () => {
		const provider = defineProvider({ id: "loop", models: (ctx) => ctx.providerModels("loop") });
		expect(() => buildCatalog([provider], sources, true)).toThrow("Provider loop depends on itself");
	});

	it("rejects a derived provider that is not defined", () => {
		const provider = defineProvider({ id: "child", models: (ctx) => ctx.providerModels("missing") });
		expect(() => buildCatalog([provider], sources, true)).toThrow("Unknown provider: missing");
	});

	it("derives one provider from another's models", () => {
		const parent = defineProvider({ id: "parent", models: () => [chatModel("parent", "m")] });
		const child = defineProvider({
			id: "child",
			models: (ctx) => ctx.providerModels("parent").map((model) => ({ ...model, provider: "child" })),
		});
		const catalogs = buildCatalog([child, parent], sources, true);
		expect(catalogs.child?.chat.map((model) => `${model.provider}:${model.id}`)).toEqual(["child:m"]);
		expect(catalogs.parent?.chat.map((model) => `${model.provider}:${model.id}`)).toEqual(["parent:m"]);
	});

	it("keeps the first listing of a model id, merges compat defaults under the model's own and tags the type", () => {
		const provider = defineProvider({
			id: "p",
			models: () => [
				chatModel("p", "m", { compat: { supportsStore: true } }),
				chatModel("p", "m", { name: "second listing" }),
				chatModel("p", "plain"),
			],
			compat: { "openai-completions": { supportsStore: false, maxTokensField: "max_tokens" } },
		});
		const chat = buildCatalog([provider], sources, true).p?.chat ?? [];
		expect(chat.map((model) => [model.id, model.name, model.type])).toEqual([
			["m", "m", "chat"],
			["plain", "plain", "chat"],
		]);
		expect(chat[0]?.compat).toEqual({ supportsStore: true, maxTokensField: "max_tokens" });
		expect(chat[1]?.compat).toEqual({ supportsStore: false, maxTokensField: "max_tokens" });
	});

	it("removes an empty compat object and gives image-capable models the default resize profile", () => {
		const provider = defineProvider({
			id: "p",
			models: () => [chatModel("p", "vision", { input: ["text", "image"], compat: {} })],
		});
		const model = buildCatalog([provider], sources, true).p?.chat[0];
		expect(model).not.toHaveProperty("compat");
		expect(model?.inputLimits?.images?.resize).toEqual({
			maxWidth: 2000,
			maxHeight: 2000,
			maxBytes: 4.5 * 1024 * 1024,
			jpegQuality: 80,
		});
	});

	it("lets finalize win over the shared rules and finalizeAll see every model", () => {
		const seen: string[] = [];
		const provider = defineProvider({
			id: "p",
			models: () => [chatModel("p", "gpt-5.5", { api: "openai-responses" }), chatModel("p", "other")],
			finalize: (model) => {
				if (model.id === "gpt-5.5") model.thinkingLevelMap = { off: "none" };
			},
			finalizeAll: (models) => {
				seen.push(...models.map((model) => model.id));
			},
		});
		const chat = buildCatalog([provider], sources, true).p?.chat ?? [];
		expect(chat[0]?.thinkingLevelMap).toEqual({ off: "none" });
		expect(seen).toEqual(["gpt-5.5", "other"]);
	});
});
