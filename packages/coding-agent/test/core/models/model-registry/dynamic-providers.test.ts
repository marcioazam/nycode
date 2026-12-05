// ModelRegistry: the dynamic provider lifecycle.

import { getApiProvider, getSupportedThinkingLevels } from "@nycode/ai/compat";
import { describe, expect, test, vi } from "vitest";
import { createModelRegistry } from "../../../session-builders/in-memory-model-registry.ts";
import {
	authStorage,
	emptyContext,
	getModelsForProvider,
	modelsJsonPath,
	openAiModel,
	providerConfig,
	writeRawModelsJson,
} from "./model-registry-test-support.ts";

describe("ModelRegistry", () => {
	describe("dynamic provider lifecycle", () => {
		test("getProviderDisplayName resolves registered, OAuth, built-in, and fallback names", async () => {
			const registry = await createModelRegistry(authStorage, modelsJsonPath);

			expect(registry.getProviderDisplayName("openai")).toBe("OpenAI");
			expect(registry.getProviderDisplayName("github-copilot")).toBe("GitHub Copilot");
			expect(registry.getProviderDisplayName("zai")).toBe("Z.AI");
			expect(registry.getProviderDisplayName("unknown-provider")).toBe("unknown-provider");

			registry.registerProvider("named-provider", {
				name: "Named Provider",
				baseUrl: "https://provider.test/v1",
				apiKey: "test-key",
				api: "openai-completions",
				models: [
					{
						id: "demo-model",
						name: "Demo Model",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			});
			expect(registry.getProviderDisplayName("named-provider")).toBe("Named Provider");

			registry.registerProvider("oauth-provider", {
				baseUrl: "https://provider.test/v1",
				api: "openai-completions",
				oauth: {
					name: "OAuth Provider",
					login: async () => ({ access: "access", refresh: "refresh", expires: Date.now() + 60_000 }),
					refreshToken: async (credentials) => credentials,
					getApiKey: (credentials) => credentials.access,
				},
				models: [
					{
						id: "demo-model",
						name: "Demo Model",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			});
			expect(registry.getProviderDisplayName("oauth-provider")).toBe("OAuth Provider");
		});

		test("modelOverrides apply to dynamically registered provider models", async () => {
			writeRawModelsJson({
				"extension-provider": {
					modelOverrides: {
						"extension-model": {
							name: "Overridden Extension Model",
							thinkingLevelMap: {
								off: null,
								minimal: null,
								low: null,
								medium: null,
								xhigh: "max",
							},
							headers: { "x-model-override": "enabled" },
						},
					},
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			registry.registerProvider("extension-provider", {
				baseUrl: "https://provider.test/v1",
				apiKey: "test-key",
				api: "openai-completions",
				models: [
					{
						id: "extension-model",
						name: "Extension Model",
						reasoning: true,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			});

			const model = registry.find("extension-provider", "extension-model");
			expect(model).toBeDefined();
			if (!model) {
				throw new Error("extension model was not registered");
			}
			expect(model.name).toBe("Overridden Extension Model");
			expect(model.thinkingLevelMap).toEqual({
				off: null,
				minimal: null,
				low: null,
				medium: null,
				xhigh: "max",
			});
			expect(getSupportedThinkingLevels(model)).toEqual(["high", "xhigh"]);
			expect(await registry.getApiKeyAndHeaders(model)).toMatchObject({
				ok: true,
				headers: { "x-model-override": "enabled" },
			});
		});

		test("stored API key env propagates to request auth and resolves headers", async () => {
			await authStorage.modify("cloudflare-ai-gateway", async () => ({
				type: "api_key",
				key: "$CLOUDFLARE_API_KEY",
				env: {
					CLOUDFLARE_API_KEY: "stored-cf-token",
					CLOUDFLARE_ACCOUNT_ID: "stored-account",
					CLOUDFLARE_GATEWAY_ID: "stored-gateway",
				},
			}));
			writeRawModelsJson({
				"cloudflare-ai-gateway": {
					headers: { "x-account": "$CLOUDFLARE_ACCOUNT_ID" },
				},
			});

			const registry = await createModelRegistry(authStorage, modelsJsonPath);
			const model = registry.getAll().find((m) => m.provider === "cloudflare-ai-gateway");
			expect(model).toBeDefined();

			const auth = await registry.getApiKeyAndHeaders(model!);

			expect(auth).toEqual({
				ok: true,
				apiKey: undefined,
				headers: {
					"cf-aig-authorization": "Bearer stored-cf-token",
					Authorization: null,
					"x-api-key": null,
					"x-account": "stored-account",
				},
				env: {
					CLOUDFLARE_ACCOUNT_ID: "stored-account",
					CLOUDFLARE_GATEWAY_ID: "stored-gateway",
				},
			});
		});

		test("registerProvider treats uppercase apiKey and headers as literals", async () => {
			const envKeys = ["CUSTOM_NAME", "BEARER", "MODEL_TOKEN"];
			const savedEnv: Record<string, string | undefined> = {};
			for (const key of envKeys) {
				savedEnv[key] = process.env[key];
				process.env[key] = `env-${key}`;
			}
			const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

			try {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider("literal-provider", {
					...providerConfig("https://provider.test/v1", [{ id: "demo-model" }], "openai-completions"),
					apiKey: "CUSTOM_NAME",
					headers: { Authorization: "BEARER" },
					models: [
						{
							id: "demo-model",
							name: "demo-model",
							reasoning: false,
							input: ["text"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							contextWindow: 100000,
							maxTokens: 8000,
							headers: { "x-model-token": "MODEL_TOKEN" },
						},
					],
				});

				expect(await registry.getApiKeyForProvider("literal-provider")).toBe("CUSTOM_NAME");
				const model = registry.find("literal-provider", "demo-model");
				expect(model).toBeDefined();
				expect(await registry.getApiKeyAndHeaders(model!)).toMatchObject({
					ok: true,
					apiKey: "CUSTOM_NAME",
					headers: {
						Authorization: "BEARER",
						"x-model-token": "MODEL_TOKEN",
					},
				});
				expect(warnSpy).not.toHaveBeenCalled();
			} finally {
				for (const key of envKeys) {
					if (savedEnv[key] === undefined) {
						delete process.env[key];
					} else {
						process.env[key] = savedEnv[key];
					}
				}
			}
		});

		test("failed registerProvider does not persist invalid streamSimple config", async () => {
			const registry = await createModelRegistry(authStorage, modelsJsonPath);

			expect(() =>
				registry.registerProvider("broken-provider", {
					streamSimple: () => {
						throw new Error("should not run");
					},
				}),
			).toThrow('Provider broken-provider: "api" is required when registering streamSimple.');

			await expect(registry.refresh()).resolves.toMatchObject({ aborted: false });
		});

		test("failed registerProvider does not remove existing provider models", async () => {
			const registry = await createModelRegistry(authStorage, modelsJsonPath);

			registry.registerProvider("demo-provider", {
				baseUrl: "https://provider.test/v1",
				apiKey: "test-key",
				api: "openai-completions",
				models: [
					{
						id: "demo-model",
						name: "Demo Model",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 128000,
						maxTokens: 4096,
					},
				],
			});

			expect(registry.find("demo-provider", "demo-model")).toBeDefined();

			expect(() =>
				registry.registerProvider("demo-provider", {
					baseUrl: "https://provider.test/v2",
					apiKey: "test-key",
					models: [
						{
							id: "broken-model",
							name: "Broken Model",
							reasoning: false,
							input: ["text"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							contextWindow: 128000,
							maxTokens: 4096,
						},
					],
				}),
			).toThrow('Provider demo-provider, model broken-model: no "api" specified.');

			expect(registry.find("demo-provider", "demo-model")).toBeDefined();
			await expect(registry.refresh()).resolves.toMatchObject({ aborted: false });
			expect(registry.find("demo-provider", "demo-model")).toBeDefined();
		});

		test("unregisterProvider removes the runtime OAuth overlay without mutating global state", async () => {
			const registry = await createModelRegistry(authStorage, modelsJsonPath);

			registry.registerProvider("anthropic", {
				oauth: {
					name: "Custom Anthropic OAuth",
					login: async () => ({
						access: "custom-access-token",
						refresh: "custom-refresh-token",
						expires: Date.now() + 60_000,
					}),
					refreshToken: async (credentials) => credentials,
					getApiKey: (credentials) => credentials.access,
				},
			});

			expect(registry.getRegisteredProviderConfig("anthropic")?.oauth?.name).toBe("Custom Anthropic OAuth");

			registry.unregisterProvider("anthropic");

			expect(registry.getRegisteredProviderConfig("anthropic")).toBeUndefined();
		});

		test("streamSimple overlays do not mutate the global compat API registry", async () => {
			const registry = await createModelRegistry(authStorage, modelsJsonPath);

			registry.registerProvider("stream-override-provider", {
				api: "openai-completions",
				streamSimple: () => {
					throw new Error("custom streamSimple override");
				},
			});

			let threwCustomOverride = false;
			try {
				getApiProvider("openai-completions")?.streamSimple(openAiModel, emptyContext);
			} catch (error) {
				threwCustomOverride = error instanceof Error && error.message === "custom streamSimple override";
			}
			expect(threwCustomOverride).toBe(false);

			registry.unregisterProvider("stream-override-provider");

			let threwCustomOverrideAfterUnregister = false;
			try {
				getApiProvider("openai-completions")?.streamSimple(openAiModel, emptyContext);
			} catch (error) {
				threwCustomOverrideAfterUnregister =
					error instanceof Error && error.message === "custom streamSimple override";
			}
			expect(threwCustomOverrideAfterUnregister).toBe(false);
		});

		describe("dynamic provider override persistence", () => {
			test("baseUrl-only override keeps built-in provider models after refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider("anthropic", { baseUrl: "https://proxy.test/anthropic" });
				await registry.refresh();

				const anthropicModels = getModelsForProvider(registry, "anthropic");
				expect(anthropicModels.length).toBeGreaterThan(1);
				expect(anthropicModels.every((m) => m.baseUrl === "https://proxy.test/anthropic")).toBe(true);
			});

			test("models-only override replaces built-in provider models after refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider("anthropic", {
					...providerConfig("https://custom.test/anthropic", [{ id: "custom-claude" }], "anthropic-messages"),
					baseUrl: "https://custom.test/anthropic",
				});
				await registry.refresh();

				expect(getModelsForProvider(registry, "anthropic").map((m) => m.id)).toEqual(["custom-claude"]);
				expect(registry.find("anthropic", "custom-claude")?.baseUrl).toBe("https://custom.test/anthropic");
			});

			test("models plus baseUrl override replaces built-in provider models after refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider("anthropic", {
					...providerConfig("https://custom.test/anthropic", [{ id: "custom-claude" }], "anthropic-messages"),
					baseUrl: "https://custom.test/anthropic",
				});
				registry.registerProvider("anthropic", { baseUrl: "https://proxy.test/anthropic" });
				await registry.refresh();

				expect(getModelsForProvider(registry, "anthropic").map((m) => m.id)).toEqual(["custom-claude"]);
				expect(registry.find("anthropic", "custom-claude")?.baseUrl).toBe("https://proxy.test/anthropic");
			});

			test("models-only custom provider registration survives refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider(
					"custom-provider",
					providerConfig("https://custom.test/v1", [{ id: "custom-a" }, { id: "custom-b" }], "openai-completions"),
				);
				await registry.refresh();

				expect(getModelsForProvider(registry, "custom-provider").map((m) => m.id)).toEqual([
					"custom-a",
					"custom-b",
				]);
			});

			test("baseUrl-only override keeps custom provider models after refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider(
					"custom-provider",
					providerConfig("https://custom.test/v1", [{ id: "custom-a" }, { id: "custom-b" }], "openai-completions"),
				);
				registry.registerProvider("custom-provider", { baseUrl: "https://proxy.test/custom" });
				await registry.refresh();

				expect(getModelsForProvider(registry, "custom-provider").map((m) => m.id)).toEqual([
					"custom-a",
					"custom-b",
				]);
				expect(
					getModelsForProvider(registry, "custom-provider").every(
						(m) => m.baseUrl === "https://proxy.test/custom",
					),
				).toBe(true);
			});

			test("headers-only override keeps custom provider models after refresh", async () => {
				const registry = await createModelRegistry(authStorage, modelsJsonPath);

				registry.registerProvider(
					"custom-provider",
					providerConfig("https://custom.test/v1", [{ id: "custom-a" }, { id: "custom-b" }], "openai-completions"),
				);
				registry.registerProvider("custom-provider", { headers: { "x-proxy": "enabled" } });
				await registry.refresh();

				const models = getModelsForProvider(registry, "custom-provider");
				expect(models.map((m) => m.id)).toEqual(["custom-a", "custom-b"]);
				expect(models.every((m) => m.baseUrl === "https://custom.test/v1")).toBe(true);
				const firstModel = models[0];
				expect(firstModel).toBeDefined();
				if (!firstModel) throw new Error("expected custom-provider model");
				expect(await registry.getApiKeyAndHeaders(firstModel)).toMatchObject({
					ok: true,
					headers: { "x-proxy": "enabled" },
				});
			});
		});
	});
});
