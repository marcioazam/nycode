import { afterEach, describe, expect, it } from "vitest";
import type { ModelsDevV2Model } from "../../../catalog/sources/models-dev.ts";
import type { Api, Model } from "../../../src/types/model-types.ts";
import { removeGeneratorRoots, requireModel, runGenerator } from "./upstream-catalog-mock.ts";

afterEach(removeGeneratorRoots);

function togetherModel(id: string, reasoning: boolean): ModelsDevV2Model {
	// models.dev lists effort levels for gpt-oss; the shared rules turn them into the full level map.
	const effort =
		id === "openai/gpt-oss-120b" ? { effort: ["low", "medium", "high"] as ("low" | "medium" | "high")[] } : {};
	return {
		id,
		type: "chat",
		name: id,
		modalities: { input: ["text"], output: ["text"] },
		capabilities: {
			tools: { supported: true },
			reasoning: reasoning ? { supported: true, toggle: true, ...effort } : { supported: false },
		},
		api: {},
	};
}

function generateTogetherModels(entries: Record<string, boolean>): Record<string, Model<Api>> {
	const models = Object.entries(entries).map(([id, reasoning]) => togetherModel(id, reasoning));
	const run = runGenerator({ togetherai: { models: Object.fromEntries(models.map((model) => [model.id, model])) } });
	expect(run.result.status, `${run.result.stdout}\n${run.result.stderr}`).toBe(0);
	expect(run.result.stderr).toBe("");
	return run.provider("together");
}

describe("Together model generation", () => {
	// Upstream dropped the effort-controlled Together models (gpt-oss, DeepSeek V4 Pro 0813): every reasoning model
	// Together lists takes the thinking toggle, whatever effort levels models.dev reports.
	it("gives every Together reasoning model the thinking toggle, effort levels included", () => {
		const models = generateTogetherModels({
			"openai/gpt-oss-120b": true,
			"deepseek-ai/DeepSeek-V4-Pro-0813": true,
		});

		for (const id of ["openai/gpt-oss-120b", "deepseek-ai/DeepSeek-V4-Pro-0813"]) {
			const model = requireModel(models, id);
			expect(model.thinkingLevelMap, id).toEqual({ minimal: null, low: null, medium: null });
			expect(model.compat, id).toMatchObject({ supportsReasoningEffort: false, thinkingFormat: "together" });
		}
	});

	it("defaults other reasoning models to the toggle format and non-reasoning models to the base compat", () => {
		const models = generateTogetherModels({ "acme/generic-reasoner": true, "acme/plain-chat": false });

		const generic = requireModel(models, "acme/generic-reasoner");
		expect(generic.thinkingLevelMap).toEqual({ minimal: null, low: null, medium: null });
		expect(generic.compat).toMatchObject({ supportsReasoningEffort: false, thinkingFormat: "together" });

		const plain = requireModel(models, "acme/plain-chat");
		expect(plain.thinkingLevelMap).toBeUndefined();
		// Provider-level defaults add thinkingFormat "together"; BASE_COMPAT fields stay as authored.
		expect(plain.compat).toEqual({
			supportsStore: false,
			supportsReasoningEffort: false,
			maxTokensField: "max_tokens",
			supportsStrictMode: false,
			supportsLongCacheRetention: false,
			thinkingFormat: "together",
		});
	});
});
