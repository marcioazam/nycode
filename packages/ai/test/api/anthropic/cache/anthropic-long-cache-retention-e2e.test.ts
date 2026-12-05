import { describe, expect, it } from "vitest";
import { getEnvApiKey } from "../../../../src/compat/env-api-keys.ts";
import { type BuiltinProvider, complete, getModels, getProviders } from "../../../../src/compat.ts";
import type { Api, KnownProvider, Model } from "../../../../src/types/model-types.ts";
import type { ProviderStreamOptions } from "../../../../src/types/request-options.ts";
import { resolveApiKey } from "../../../live-credentials/auth-json.ts";

const githubCopilotToken = await resolveApiKey("github-copilot");

interface AnthropicLongCacheRetentionE2ECase {
	name: string;
	provider: BuiltinProvider;
	model: Model<"anthropic-messages">;
	apiKey: string | undefined;
}

function getE2EApiKey(provider: KnownProvider): string | undefined {
	if (provider === "github-copilot") {
		return githubCopilotToken;
	}
	return getEnvApiKey(provider);
}

function getAnthropicMessagesModels(provider: BuiltinProvider): Model<"anthropic-messages">[] {
	const models = getModels(provider) as Model<Api>[];
	return models.filter((model) => model.api === "anthropic-messages") as Model<"anthropic-messages">[];
}

const anthropicMessagesCases: AnthropicLongCacheRetentionE2ECase[] = getProviders().flatMap((provider) =>
	getAnthropicMessagesModels(provider).map((model) => ({
		name: `${provider}/${model.id}`,
		provider,
		model,
		apiKey: getE2EApiKey(provider),
	})),
);

function getProbePriority(model: Model<"anthropic-messages">): number {
	const modelId = model.id.toLowerCase();
	const cost = model.cost.input + model.cost.output;
	let priority = cost;

	if (modelId.includes("haiku") && (modelId.includes("4-5") || modelId.includes("4.5"))) {
		priority -= 1000;
	} else if (modelId.includes("sonnet") && (modelId.includes("4-") || modelId.includes("4."))) {
		priority -= 750;
	} else if (modelId.includes("claude") && (modelId.includes("4-") || modelId.includes("4."))) {
		priority -= 500;
	}

	return priority;
}

function selectOneCasePerProvider(cases: AnthropicLongCacheRetentionE2ECase[]): AnthropicLongCacheRetentionE2ECase[] {
	const byProvider = new Map<BuiltinProvider, AnthropicLongCacheRetentionE2ECase[]>();
	for (const testCase of cases) {
		const providerCases = byProvider.get(testCase.provider) ?? [];
		providerCases.push(testCase);
		byProvider.set(testCase.provider, providerCases);
	}

	return Array.from(byProvider.values()).flatMap((providerCases) => {
		const [best] = providerCases.sort(
			(a, b) => getProbePriority(a.model) - getProbePriority(b.model) || a.model.id.localeCompare(b.model.id),
		);
		return best ? [best] : [];
	});
}

const probeCases = selectOneCasePerProvider(anthropicMessagesCases);

function withLongCacheRetention(model: Model<"anthropic-messages">): Model<"anthropic-messages"> {
	return {
		...model,
		compat: {
			...model.compat,
			supportsLongCacheRetention: true,
		},
	};
}

async function expectLongCacheRetentionAccepted(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
): Promise<void> {
	const options: ProviderStreamOptions = {
		...(apiKey ? { apiKey } : {}),
		cacheRetention: "long",
		maxTokens: 128,
		thinkingEnabled: false,
	};
	const response = await complete(
		model,
		{
			systemPrompt: "You are a concise assistant.",
			messages: [
				{
					role: "user",
					content: "Reply with exactly: long cache retention accepted",
					timestamp: Date.now(),
				},
			],
		},
		options,
	);

	expect(response.errorMessage, response.errorMessage).toBeFalsy();
	expect(response.stopReason, response.errorMessage).not.toBe("error");
}

describe("Anthropic Messages long cache retention E2E", () => {
	it("selects one representative anthropic-messages probe per expected provider and respects compat flags", () => {
		const expectedProviders: BuiltinProvider[] = [
			"anthropic",
			"fireworks",
			"github-copilot",
			"minimax",
			"opencode",
			"openrouter",
		];
		const selectedProviders = probeCases.map((testCase) => testCase.provider);
		expect(new Set(selectedProviders).size).toBe(selectedProviders.length);
		for (const provider of expectedProviders) {
			expect(selectedProviders).toContain(provider);
		}
		for (const testCase of probeCases) {
			expect(testCase.model.api).toBe("anthropic-messages");
		}

		const anthropicCase = probeCases.find((testCase) => testCase.provider === "anthropic");
		const fireworksCase = probeCases.find((testCase) => testCase.provider === "fireworks");
		expect(anthropicCase?.model.compat?.supportsLongCacheRetention).not.toBe(false);
		if (!fireworksCase) throw new Error("Expected a fireworks probe case");
		expect(fireworksCase.model.compat?.supportsLongCacheRetention).toBe(false);
		expect(withLongCacheRetention(fireworksCase.model).compat?.supportsLongCacheRetention).toBe(true);
	});

	describe("forced long cache retention probe", () => {
		for (const testCase of probeCases) {
			const model = withLongCacheRetention(testCase.model);

			it.skipIf(!testCase.apiKey)(`${testCase.name} accepts long cache retention`, { retry: 2 }, async () => {
				await expectLongCacheRetentionAccepted(model, testCase.apiKey);
			});
		}
	});
});
