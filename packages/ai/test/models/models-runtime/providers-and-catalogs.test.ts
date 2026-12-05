// Models runtime: provider registration, listing, refresh, cached and persisted catalogs.

import { describe, expect, it } from "vitest";
import { InMemoryCredentialStore } from "../../../src/auth/credential-store.ts";
import { calculateCost, createModels, createProvider, hasApi, type Provider } from "../../../src/models/models.ts";
import { InMemoryModelsStore, type ModelsStore, type ModelsStoreEntry } from "../../../src/models/models-store.ts";
import type { Usage } from "../../../src/types/messages.ts";
import type { Api, Model } from "../../../src/types/model-types.ts";
import { AssistantMessageEventStream } from "../../../src/utils/stream/event-stream.ts";
import { envKeyAuth, testModel, testProvider } from "./models-runtime-test-support.ts";

describe("Models runtime", () => {
	it("enumerates credential metadata without exposing secrets", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("api-provider", async () => ({ type: "api_key", key: "secret" }));
		await credentials.modify("oauth-provider", async () => ({
			type: "oauth",
			access: "access",
			refresh: "refresh",
			expires: Date.now() + 60_000,
		}));

		expect(await credentials.list()).toEqual([
			{ providerId: "api-provider", type: "api_key" },
			{ providerId: "oauth-provider", type: "oauth" },
		]);
	});

	it("applies request-wide pricing tiers above the configured input threshold", () => {
		const model = testModel("openai", "gpt-5.6-sol");
		model.cost = {
			input: 5,
			output: 30,
			cacheRead: 0.5,
			cacheWrite: 6.25,
			tiers: [
				{
					inputTokensAbove: 272000,
					input: 10,
					output: 45,
					cacheRead: 1,
					cacheWrite: 12.5,
				},
			],
		};
		const createUsage = (cacheWrite: number): Usage => ({
			input: 200000,
			output: 100000,
			cacheRead: 72000,
			cacheWrite,
			totalTokens: 372000 + cacheWrite,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		});

		const short = calculateCost(model, createUsage(0));
		expect(short).toMatchObject({ input: 1, output: 3, cacheRead: 0.036, cacheWrite: 0 });

		const long = calculateCost(model, createUsage(1));
		expect(long.input).toBe(2);
		expect(long.output).toBe(4.5);
		expect(long.cacheRead).toBe(0.072);
		expect(long.cacheWrite).toBe(0.0000125);
	});

	it("prices image output tokens at the image rate and the rest of output at the output rate", () => {
		const model = testModel("openrouter", "google/gemini-3-pro-image");
		model.cost = { input: 2, output: 12, imageOutput: 120, cacheRead: 0.2, cacheWrite: 0.375 };
		const createUsage = (imageOutput?: number): Usage => ({
			input: 10,
			output: 1370,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 250,
			...(imageOutput === undefined ? {} : { imageOutput }),
			totalTokens: 1380,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		});

		// 1120 image tokens at $120/M and 250 reasoning tokens at $12/M, as OpenRouter bills them.
		expect(calculateCost(model, createUsage(1120)).total).toBeCloseTo(0.13742, 9);
		// Without the provider's split, all output counts as image tokens.
		expect(calculateCost(model, createUsage()).output).toBeCloseTo(0.1644, 9);
		// A count above output cannot price more tokens than were produced.
		expect(calculateCost(model, createUsage(5000)).output).toBeCloseTo(0.1644, 9);

		const { imageOutput: _, ...withoutImageRate } = model.cost;
		model.cost = withoutImageRate;
		expect(calculateCost(model, createUsage(1120)).output).toBeCloseTo(0.01644, 9);
	});

	it("marks catalog-derived totals as not provider-reported", () => {
		const usage: Usage = {
			input: 1_000_000,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 1_000_000,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 9, totalFromProvider: true },
		};
		calculateCost(testModel("openai", "gpt-5.6-sol"), usage);
		expect(usage.cost.totalFromProvider).toBe(false);
	});

	it("registers, replaces, and deletes providers", () => {
		const models = createModels();
		models.setProvider(testProvider({ id: "p1" }));
		models.setProvider(testProvider({ id: "p2" }));
		expect(models.getProviders().map((p) => p.id)).toEqual(["p1", "p2"]);

		const replacement = testProvider({ id: "p1" });
		models.setProvider(replacement);
		expect(models.getProvider("p1")).toBe(replacement);
		expect(models.getProviders()).toHaveLength(2);

		models.deleteProvider("p1");
		expect(models.getProvider("p1")).toBeUndefined();

		models.clearProviders();
		expect(models.getProviders()).toHaveLength(0);
	});

	it("lists and finds models per provider", async () => {
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", models: [testModel("p1", "m1"), testModel("p1", "m2")] }));
		models.setProvider(testProvider({ id: "p2", models: [testModel("p2", "m3")] }));

		expect(models.getModels().map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
		expect(models.getModels("p1").map((m) => m.id)).toEqual(["m1", "m2"]);
		expect(models.getModels("nope").length).toBe(0);
		expect(models.getModel("p2", "m3")?.id).toBe("m3");
		expect(models.getModel("p2", "missing")).toBeUndefined();

		// hasApi() narrows dynamically looked-up models with a runtime check
		const found = models.getModel("p2", "m3");
		expect(found && hasApi(found, "openai-completions")).toBe(false);
		expect(found && hasApi(found, "test-api")).toBe(true);
		if (found && hasApi(found, "test-api")) {
			const _typed: Model<"test-api"> = found;
			expect(_typed.id).toBe("m3");
		}
	});

	it("keeps chat reads independent from the all-model catalog", async () => {
		const provider = testProvider({ id: "chat-only" });
		provider.getAllModels = () => {
			throw new Error("all models unavailable");
		};
		const models = createModels();
		models.setProvider(provider);

		expect(models.getModels("chat-only").map((model) => model.id)).toEqual(["model-a"]);
		expect(models.getModel("chat-only", "model-a")?.id).toBe("model-a");
		expect((await models.getAvailable("chat-only")).map((model) => model.id)).toEqual(["model-a"]);
		expect(models.getAllModels("chat-only")).toEqual([]);
	});

	it("swallows provider source failures for both all-provider and single-provider listing", () => {
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "broken",
				getModels: () => {
					throw new Error("boom");
				},
			}),
		);
		models.setProvider(testProvider({ id: "ok", models: [testModel("ok", "m1")] }));

		expect(models.getModels().map((m) => m.id)).toEqual(["m1"]);
		expect(models.getModels("broken")).toEqual([]);
		// precise failures come from the provider directly
		expect(() => models.getProvider("broken")?.getModels()).toThrow("boom");
	});

	it("refresh() updates every configured dynamic provider and reports failures", async () => {
		let list = [testModel("dyn", "before")];
		let refreshes = 0;
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "dyn",
				getModels: () => list,
				refreshModels: async (refresh) => {
					if (!refresh.allowNetwork) return;
					refreshes++;
					await refresh.publish({
						update: () => {
							list = [testModel("dyn", "after")];
						},
					});
				},
			}),
		);
		models.setProvider(testProvider({ id: "static", models: [testModel("static", "s1")] }));

		expect(models.getModel("dyn", "before")).toBeDefined();
		const first = await models.refresh();
		expect(first.errors.size).toBe(0);
		expect(refreshes).toBe(1);
		expect(models.getModel("dyn", "after")).toBeDefined();
		expect(models.getModel("dyn", "before")).toBeUndefined();

		models.setProvider(
			testProvider({
				id: "flaky",
				refreshModels: async ({ allowNetwork }) => {
					if (allowNetwork) throw new Error("fetch failed");
				},
			}),
		);
		const second = await models.refresh();
		expect(refreshes).toBe(2);
		expect(second.errors.get("flaky")?.message).toBe("fetch failed");
	});

	it("restricts refresh work to selected providers", async () => {
		const calls: string[] = [];
		const models = createModels();
		for (const id of ["one", "two"]) {
			models.setProvider(
				testProvider({
					id,
					refreshModels: async ({ allowNetwork }) => {
						calls.push(`${id}:${allowNetwork ? "network" : "cache"}`);
					},
				}),
			);
		}

		const result = await models.refresh({ providers: ["two", "unknown"] });

		expect(result.errors.size).toBe(0);
		expect(calls).toEqual(["two:cache", "two:network"]);
	});

	it("restores cached models before waiting for network auth", async () => {
		const store = new InMemoryModelsStore();
		await store.write("dynamic", { models: [testModel("dynamic", "cached")] });
		let markAuthStarted: (() => void) | undefined;
		let finishAuth: (() => void) | undefined;
		const authStarted = new Promise<void>((resolve) => {
			markAuthStarted = resolve;
		});
		const blockedAuth = new Promise<void>((resolve) => {
			finishAuth = resolve;
		});
		const provider = createProvider({
			id: "dynamic",
			auth: {
				apiKey: {
					name: "Blocked auth",
					resolve: async () => {
						markAuthStarted?.();
						await blockedAuth;
						return { auth: { apiKey: "key" } };
					},
				},
			},
			models: [],
			fetchModels: async () => {
				throw new Error("must not fetch");
			},
			api: {
				stream: () => new AssistantMessageEventStream(),
				streamSimple: () => new AssistantMessageEventStream(),
			},
		});
		const models = createModels({ modelsStore: store });
		models.setProvider(provider);
		const controller = new AbortController();
		const pending = models.refresh({ providers: ["dynamic"], signal: controller.signal });
		await authStarted;

		expect(models.getModel("dynamic", "cached")).toBeDefined();
		controller.abort();
		expect(await pending).toMatchObject({ aborted: true });
		finishAuth?.();
	});

	it("lets providers choose persistent deletion and ephemeral publication atomically", async () => {
		let entry: ModelsStoreEntry | undefined = { models: [testModel("dynamic", "stored")] };
		const store: ModelsStore = {
			read: async () => entry,
			write: async (_providerId, next) => {
				entry = next;
			},
			delete: async () => {
				entry = undefined;
			},
		};
		let state = "initial";
		const models = createModels({ modelsStore: store });
		models.setProvider(
			testProvider({
				id: "dynamic",
				refreshModels: async (context) => {
					expect(context.stored?.models[0]?.id).toBe("stored");
					await context.publish({
						persist: null,
						update: () => {
							expect(entry).toBeUndefined();
							state = "deleted";
						},
					});
					await context.publish({
						update: () => {
							state = "ephemeral";
						},
					});
				},
			}),
		);

		const result = await models.refresh({ allowNetwork: false });

		expect(result.errors.size).toBe(0);
		expect(entry).toBeUndefined();
		expect(state).toBe("ephemeral");
	});

	it("persists dynamic catalogs and restores them without network access", async () => {
		const credentials = new InMemoryCredentialStore();
		const modelsStore = new InMemoryModelsStore();
		await credentials.modify("dynamic", async () => ({ type: "api_key", key: "key" }));
		const createDynamicProvider = (fetchModels: (() => Promise<readonly Model<Api>[]>) | undefined) =>
			createProvider({
				id: "dynamic",
				auth: { apiKey: envKeyAuth(undefined) },
				models: [],
				fetchModels: fetchModels ? () => fetchModels() : undefined,
				api: {
					stream: () => new AssistantMessageEventStream(),
					streamSimple: () => new AssistantMessageEventStream(),
				},
			});

		const online = createModels({ credentials, modelsStore });
		online.setProvider(createDynamicProvider(async () => [testModel("dynamic", "fetched")]));
		expect((await online.refresh()).errors.size).toBe(0);
		expect(online.getModel("dynamic", "fetched")).toBeDefined();

		const offline = createModels({ credentials, modelsStore });
		offline.setProvider(
			createDynamicProvider(async () => {
				throw new Error("must not fetch");
			}),
		);
		expect((await offline.refresh({ allowNetwork: false })).errors.size).toBe(0);
		expect(offline.getModel("dynamic", "fetched")).toBeDefined();
	});

	// #12311: the merged catalog is built once per publish, not on every read.
	it("merges fetched models over the baseline once per publish", async () => {
		const baseline = [testModel("dynamic", "a"), testModel("dynamic", "b")];
		const fetchedB = { ...testModel("dynamic", "b"), name: "fetched b" };
		const fetchedC = testModel("dynamic", "c");
		const provider = createProvider({
			id: "dynamic",
			auth: { apiKey: envKeyAuth("key") },
			models: baseline,
			fetchModels: async () => [fetchedC, fetchedB],
			api: {
				stream: () => new AssistantMessageEventStream(),
				streamSimple: () => new AssistantMessageEventStream(),
			},
		});
		const models = createModels();
		models.setProvider(provider);
		expect(provider.getModels()).toBe(provider.getModels());

		expect((await models.refresh()).errors.size).toBe(0);

		expect(provider.getModels()).toEqual([baseline[0], fetchedB, fetchedC]);
		expect(provider.getModels()).toBe(provider.getModels());
		expect(provider.getAllModels?.()).toBe(provider.getAllModels?.());
	});

	it("passes effective API-key credentials and refresh options while skipping unconfigured providers", async () => {
		let effectiveCredential: unknown;
		let forceRefresh: boolean | undefined;
		let unconfiguredRefreshes = 0;
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "configured",
				auth: { apiKey: envKeyAuth("ambient-key") },
				refreshModels: async (context) => {
					if (!context.allowNetwork) return;
					effectiveCredential = context.credential;
					forceRefresh = context.force;
				},
			}),
		);
		models.setProvider(
			testProvider({
				id: "unconfigured",
				auth: { apiKey: envKeyAuth(undefined) },
				refreshModels: async ({ allowNetwork }) => {
					if (allowNetwork) unconfiguredRefreshes++;
				},
			}),
		);

		await models.refresh({ force: true });
		expect(effectiveCredential).toEqual({ type: "api_key", key: "ambient-key", env: undefined });
		expect(forceRefresh).toBe(true);
		expect(unconfiguredRefreshes).toBe(0);
	});

	it("passes the registered provider's base URL, including wrapper overrides, to refreshModels", async () => {
		// A models.json baseUrl (e.g. a regional OpenRouter host) is applied by a wrapper around the
		// built-in provider. The built-in refresh must still request that URL.
		const baseUrls: (string | undefined)[] = [];
		const inner: Provider = {
			...testProvider({
				id: "dynamic",
				refreshModels: async (context) => {
					baseUrls.push(context.baseUrl);
				},
			}),
			baseUrl: "https://default.example.test/v1",
		};
		const models = createModels();
		models.setProvider({ ...inner, baseUrl: "https://regional.example.test/v1" });

		await models.refresh();
		expect(baseUrls).toEqual(["https://regional.example.test/v1", "https://regional.example.test/v1"]);
	});
});
