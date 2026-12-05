// ModelRegistry: per-model overrides.

import type { AnthropicMessagesCompat, OpenAICompletionsCompat } from "@nycode/ai/compat";
import { describe, expect, test } from "vitest";
import type { ModelsJsonProvider } from "../../../../src/core/models/model-config.ts";
import { createModelRegistry } from "../../../session-builders/in-memory-model-registry.ts";
import {
	authStorage,
	getModelsForProvider,
	modelsJsonPath,
	writeRawModelsJson,
} from "./model-registry-test-support.ts";

describe("ModelRegistry", () => {
	describe("modelOverrides (per-model customization)", () => {
		test("model override applies to a single built-in model", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							name: "Custom Sonnet Name",
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");

			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");
			expect(sonnet?.name).toBe("Custom Sonnet Name");

			// Other models should be unchanged
			const opus = models.find((m) => m.id === "anthropic/claude-opus-4.1");
			expect(opus?.name).not.toBe("Custom Sonnet Name");
		});

		test("Anthropic model override replaces allowed fallback metadata", async () => {
			const allowedFallbackModels = [
				{
					provider: "anthropic",
					model: "claude-opus-5",
					cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
				},
				{
					provider: "anthropic",
					model: "claude-opus-4-8",
					cost: { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 },
				},
			];
			writeRawModelsJson({
				anthropic: {
					modelOverrides: {
						"claude-fable-5": {
							compat: { allowedFallbackModels },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const compat = registry.find("anthropic", "claude-fable-5")?.compat as AnthropicMessagesCompat | undefined;

			expect(registry.getError()).toBeUndefined();
			expect(compat?.allowedFallbackModels).toEqual(allowedFallbackModels);
		});

		test("empty allowed fallback model override disables server-side fallback", async () => {
			writeRawModelsJson({
				anthropic: {
					modelOverrides: {
						"claude-fable-5": { compat: { allowedFallbackModels: [] } },
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const compat = registry.find("anthropic", "claude-fable-5")?.compat as AnthropicMessagesCompat | undefined;

			expect(registry.getError()).toBeUndefined();
			expect(compat?.allowedFallbackModels).toEqual([]);
		});

		test("custom models and model overrides carry sampling params", async () => {
			writeRawModelsJson({
				openrouter: {
					baseUrl: "https://my-proxy.example.com/v1",
					api: "openai-completions",
					models: [
						{
							id: "custom/sampling-model",
							samplingParams: { temperature: 1, top_p: 0.95, top_k: 0 },
							samplingParamsByThinkingLevel: {
								low: { temperature: 0.6, top_p: 0.95 },
								high: { temperature: 0.8 },
							},
						},
					],
					modelOverrides: {
						"custom/sampling-model": {
							samplingParamsByThinkingLevel: {
								low: { temperature: 0.5, top_k: 20 },
								max: { temperature: 1 },
							},
						},
						"anthropic/claude-sonnet-4.5": {
							samplingParams: { top_p: 0.9 },
							samplingParamsByThinkingLevel: { high: { temperature: 0.8 } },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");

			const custom = models.find((m) => m.id === "custom/sampling-model");
			expect(custom?.samplingParams).toEqual({ temperature: 1, top_p: 0.95, top_k: 0 });
			expect(custom?.samplingParamsByThinkingLevel).toEqual({
				low: { temperature: 0.5, top_p: 0.95, top_k: 20 },
				high: { temperature: 0.8 },
				max: { temperature: 1 },
			});

			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");
			expect(sonnet?.samplingParams).toEqual({ top_p: 0.9 });
			expect(sonnet?.samplingParamsByThinkingLevel).toEqual({ high: { temperature: 0.8 } });

			// Models without sampling config keep it unset.
			const opus = models.find((m) => m.id === "anthropic/claude-opus-4.1");
			expect(opus?.samplingParams).toBeUndefined();
			expect(opus?.samplingParamsByThinkingLevel).toBeUndefined();
		});

		test("custom model and model override carry prompt cache lifetimes", async () => {
			writeRawModelsJson({
				openrouter: {
					baseUrl: "https://my-proxy.example.com/v1",
					api: "openai-completions",
					models: [{ id: "custom/cached-model", promptCache: { short: 120 } }],
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": { promptCache: { short: 300 } },
					},
				},
				anthropic: {
					modelOverrides: {
						"claude-sonnet-4-6": { promptCache: { long: 1800 } },
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const openrouter = getModelsForProvider(registry, "openrouter");

			expect(registry.getError()).toBeUndefined();
			expect(openrouter.find((m) => m.id === "custom/cached-model")?.promptCache).toEqual({ short: 120 });
			expect(openrouter.find((m) => m.id === "anthropic/claude-sonnet-4.5")?.promptCache).toEqual({ short: 300 });
			expect(openrouter.find((m) => m.id === "anthropic/claude-opus-4.1")?.promptCache).toBeUndefined();
			// Overrides merge per tier with the built-in catalog.
			expect(registry.find("anthropic", "claude-sonnet-4-6")?.promptCache).toEqual({ short: 300, long: 1800 });
		});

		// Regression test for https://github.com/earendil-works/pi/issues/9631
		test("model override deep-merges image resize limits", async () => {
			writeRawModelsJson({
				test: {
					baseUrl: "https://example.com",
					apiKey: "test-key",
					api: "openai-completions",
					models: [
						{
							id: "vision-model",
							input: ["text", "image"],
							inputLimits: {
								maxRequestBytes: 32 * 1024 * 1024,
								images: {
									maxPerRequest: 100,
									resize: {
										maxWidth: 2000,
										maxHeight: 2000,
										maxBytes: 4.5 * 1024 * 1024,
										jpegQuality: 80,
									},
								},
							},
						},
					],
					modelOverrides: {
						"vision-model": {
							inputLimits: {
								images: { resize: { maxWidth: 1568, maxBytes: 524288, jpegQuality: 75 } },
							},
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const model = registry.find("test", "vision-model");

			expect(registry.getError()).toBeUndefined();
			expect(model?.inputLimits).toMatchObject({
				maxRequestBytes: 32 * 1024 * 1024,
				images: {
					maxPerRequest: 100,
					resize: { maxWidth: 1568, maxHeight: 2000, maxBytes: 524288, jpegQuality: 75 },
				},
			});
		});

		test("model override with compat.openRouterRouting", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							compat: {
								openRouterRouting: { only: ["amazon-bedrock"] },
							},
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");

			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");
			const compat = sonnet?.compat as OpenAICompletionsCompat | undefined;
			expect(compat?.openRouterRouting).toEqual({ only: ["amazon-bedrock"] });
		});

		test("supportsFinishReason can be configured at provider and model levels", async () => {
			const provider: ModelsJsonProvider = {
				compat: { supportsFinishReason: true },
				modelOverrides: {
					"anthropic/claude-sonnet-4.5": {
						compat: { supportsFinishReason: false },
					},
				},
			};
			writeRawModelsJson({ openrouter: provider });

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");
			const sonnet = models.find((model) => model.id === "anthropic/claude-sonnet-4.5");
			const opus = models.find((model) => model.id === "anthropic/claude-opus-4.1");

			expect((sonnet?.compat as OpenAICompletionsCompat | undefined)?.supportsFinishReason).toBe(false);
			expect((opus?.compat as OpenAICompletionsCompat | undefined)?.supportsFinishReason).toBe(true);
		});

		test("built-in models inherit prompt cache key support unless overridden", async () => {
			const provider: ModelsJsonProvider = {
				baseUrl: "https://proxy.example.com/v1",
				compat: { promptCacheKeyMode: "enabled" },
				modelOverrides: {
					"gpt-4o-mini": { compat: { promptCacheKeyMode: "disabled" } },
				},
			};
			writeRawModelsJson({ openai: provider });

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			expect(registry.getError()).toBeUndefined();
			expect(registry.find("openai", "gpt-4o")?.compat).toMatchObject({ promptCacheKeyMode: "enabled" });
			expect(registry.find("openai", "gpt-4o-mini")?.compat).toMatchObject({ promptCacheKeyMode: "disabled" });
		});

		test("model override deep merges compat settings", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							compat: {
								openRouterRouting: { order: ["anthropic", "together"] },
							},
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");
			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");

			// Should have both the new routing AND preserve other compat settings
			const compat = sonnet?.compat as OpenAICompletionsCompat | undefined;
			expect(compat?.openRouterRouting).toEqual({ order: ["anthropic", "together"] });
		});

		test("multiple model overrides on same provider", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							compat: { openRouterRouting: { only: ["amazon-bedrock"] } },
						},
						"anthropic/claude-opus-4.1": {
							compat: { openRouterRouting: { only: ["anthropic"] } },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");

			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");
			const opus = models.find((m) => m.id === "anthropic/claude-opus-4.1");

			const sonnetCompat = sonnet?.compat as OpenAICompletionsCompat | undefined;
			const opusCompat = opus?.compat as OpenAICompletionsCompat | undefined;
			expect(sonnetCompat?.openRouterRouting).toEqual({ only: ["amazon-bedrock"] });
			expect(opusCompat?.openRouterRouting).toEqual({ only: ["anthropic"] });
		});

		test("model override combined with baseUrl override", async () => {
			writeRawModelsJson({
				openrouter: {
					baseUrl: "https://my-proxy.example.com/v1",
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							name: "Proxied Sonnet",
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");
			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");

			// Both overrides should apply
			expect(sonnet?.baseUrl).toBe("https://my-proxy.example.com/v1");
			expect(sonnet?.name).toBe("Proxied Sonnet");

			// Other models should have the baseUrl but not the name override
			const opus = models.find((m) => m.id === "anthropic/claude-opus-4.1");
			expect(opus?.baseUrl).toBe("https://my-proxy.example.com/v1");
			expect(opus?.name).not.toBe("Proxied Sonnet");
		});

		test("model override for non-existent model ID is ignored", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"nonexistent/model-id": {
							name: "This should not appear",
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");

			// Should not create a new model
			expect(models.find((m) => m.id === "nonexistent/model-id")).toBeUndefined();
			// Should not crash or show error
			expect(registry.getError()).toBeUndefined();
		});

		test("model override can change cost fields partially", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							cost: { input: 99, imageOutput: 60 },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");
			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");

			// Input cost should be overridden
			expect(sonnet?.cost.input).toBe(99);
			expect(sonnet?.cost.imageOutput).toBe(60);
			// Other cost fields should be preserved from built-in
			expect(sonnet?.cost.output).toBeGreaterThan(0);
		});

		test("model override can add headers at request time", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							headers: { "X-Custom-Model-Header": "value" },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const models = getModelsForProvider(registry, "openrouter");
			const sonnet = models.find((m) => m.id === "anthropic/claude-sonnet-4.5");
			expect(sonnet).toBeDefined();

			const auth = await registry.getApiKeyAndHeaders(sonnet!);
			expect(auth.ok).toBe(true);
			if (auth.ok) {
				expect(auth.headers?.["X-Custom-Model-Header"]).toBe("value");
			}
		});

		test("refresh() picks up model override changes", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							name: "First Name",
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			expect(
				getModelsForProvider(registry, "openrouter").find((m) => m.id === "anthropic/claude-sonnet-4.5")?.name,
			).toBe("First Name");

			// Update and refresh
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							name: "Second Name",
						},
					},
				},
			});
			await registry.refresh();

			expect(
				getModelsForProvider(registry, "openrouter").find((m) => m.id === "anthropic/claude-sonnet-4.5")?.name,
			).toBe("Second Name");
		});

		test("removing model override restores built-in values", async () => {
			writeRawModelsJson({
				openrouter: {
					modelOverrides: {
						"anthropic/claude-sonnet-4.5": {
							name: "Custom Name",
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const customName = getModelsForProvider(registry, "openrouter").find(
				(m) => m.id === "anthropic/claude-sonnet-4.5",
			)?.name;
			expect(customName).toBe("Custom Name");

			// Remove override and refresh
			writeRawModelsJson({});
			await registry.refresh();

			const restoredName = getModelsForProvider(registry, "openrouter").find(
				(m) => m.id === "anthropic/claude-sonnet-4.5",
			)?.name;
			expect(restoredName).not.toBe("Custom Name");
		});
	});
});
