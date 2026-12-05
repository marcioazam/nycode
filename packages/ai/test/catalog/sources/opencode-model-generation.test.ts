import { afterEach, describe, expect, it } from "vitest";
import type { ModelsDevV2Model } from "../../../catalog/sources/models-dev.ts";
import { removeGeneratorRoots, runGenerator } from "./upstream-catalog-mock.ts";

afterEach(removeGeneratorRoots);

function sourceModel(id: string, api: ModelsDevV2Model["api"]): ModelsDevV2Model {
	return {
		id,
		type: "chat",
		name: id,
		modalities: { input: ["text"], output: ["text"] },
		capabilities: { tools: { supported: true }, reasoning: { supported: false } },
		api,
	};
}

function generateOpencodeModels(models: ModelsDevV2Model[], strict = false) {
	const run = runGenerator(
		{ opencode: { models: Object.fromEntries(models.map((model) => [model.id, model])) } },
		(outputPath) => [...(strict ? ["--strict"] : []), "--json-only", "--json-output", outputPath],
	);
	return { result: run.result, models: () => run.provider("opencode") };
}

describe("OpenCode model generation", () => {
	it("uses the protocol and base URL models.dev lists for each model", () => {
		const base = "https://example.test/zen";
		const { result, models } = generateOpencodeModels([
			sourceModel("chat", { "chat-completions": { base_url: `${base}/openai/v1` } }),
			sourceModel("responses", { responses: { base_url: `${base}/openai/v1` } }),
			sourceModel("messages", { messages: { base_url: `${base}/anthropic/v1` } }),
			sourceModel("gemini", { "generate-content": { base_url: `${base}/google/v1beta` } }),
			// Native protocols win over Chat Completions regardless of listing order.
			sourceModel("both", {
				"chat-completions": { base_url: `${base}/openai/v1` },
				messages: { base_url: `${base}/anthropic/v1` },
			}),
			sourceModel("live", { "bidi-generate-content": { base_url: `${base}/google/v1beta` } }),
		]);
		expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
		expect(result.stderr).toContain("models.dev lists no supported API for opencode/live (bidi-generate-content)");

		const generated = models();
		const endpoints = Object.fromEntries(
			Object.values(generated).map((model) => [model.id, { api: model.api, baseUrl: model.baseUrl }]),
		);
		expect(endpoints).toEqual({
			chat: { api: "openai-completions", baseUrl: `${base}/openai/v1` },
			responses: { api: "openai-responses", baseUrl: `${base}/openai/v1` },
			// The Anthropic SDK appends /v1/messages itself.
			messages: { api: "anthropic-messages", baseUrl: `${base}/anthropic` },
			gemini: { api: "google-generative-ai", baseUrl: `${base}/google/v1beta` },
			both: { api: "anthropic-messages", baseUrl: `${base}/anthropic` },
		});
	});

	it("fails strict generation for a model without a supported protocol", () => {
		const { result } = generateOpencodeModels(
			[sourceModel("live", { "bidi-generate-content": { base_url: "https://example.test/google/v1beta" } })],
			true,
		);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("models.dev lists no supported API for opencode/live (bidi-generate-content)");
	});
});
