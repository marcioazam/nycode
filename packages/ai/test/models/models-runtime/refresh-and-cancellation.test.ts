// Models runtime: OAuth refresh around model refresh, signals, aborts and non-cooperative providers.

import { describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../../../src/auth/credential-store.ts";
import type { ApiKeyAuth } from "../../../src/auth/types.ts";
import { createModels } from "../../../src/models/models.ts";
import { InMemoryModelsStore, type ModelsStore } from "../../../src/models/models-store.ts";
import { envKeyAuth, testModel, testOAuth, testProvider } from "./models-runtime-test-support.ts";

describe("Models runtime", () => {
	it("refreshes expired OAuth before refreshing models", async () => {
		const credentials = new InMemoryCredentialStore();
		let modelRefreshCredential: unknown;
		await credentials.modify("oauth-dynamic", async () => ({
			type: "oauth",
			access: "expired",
			refresh: "refresh",
			expires: 0,
		}));
		const models = createModels({ credentials });
		models.setProvider(
			testProvider({
				id: "oauth-dynamic",
				auth: {
					oauth: testOAuth({
						refresh: async () => ({
							type: "oauth",
							access: "fresh",
							refresh: "rotated",
							expires: Date.now() + 60_000,
						}),
					}),
				},
				refreshModels: async (context) => {
					if (context.allowNetwork) modelRefreshCredential = context.credential;
				},
			}),
		);

		expect((await models.refresh()).errors.size).toBe(0);
		expect(modelRefreshCredential).toMatchObject({ type: "oauth", access: "fresh", refresh: "rotated" });
		expect(await credentials.read("oauth-dynamic")).toMatchObject({ access: "fresh", refresh: "rotated" });
	});

	it("refreshes catalogs that need only configured auth without refreshing OAuth", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("catalog-oauth", async () => ({
			type: "oauth",
			access: "expired",
			refresh: "revoked",
			expires: 0,
		}));
		const oauthRefresh = vi.fn(async (): Promise<never> => {
			throw new Error("invalid_grant");
		});
		const networkCredentials: unknown[] = [];
		let unconfiguredRefreshes = 0;
		const models = createModels({ credentials });
		models.setProvider({
			...testProvider({
				id: "catalog-oauth",
				auth: { oauth: testOAuth({ refresh: oauthRefresh }) },
				refreshModels: async (context) => {
					if (context.allowNetwork) networkCredentials.push(context.credential);
				},
			}),
			refreshModelsAuth: "configured",
		});
		models.setProvider({
			...testProvider({
				id: "catalog-unconfigured",
				auth: { apiKey: envKeyAuth(undefined) },
				refreshModels: async ({ allowNetwork }) => {
					if (allowNetwork) unconfiguredRefreshes++;
				},
			}),
			refreshModelsAuth: "configured",
		});

		expect((await models.refresh()).errors.size).toBe(0);
		expect(oauthRefresh).not.toHaveBeenCalled();
		expect(networkCredentials).toEqual([undefined]);
		expect(unconfiguredRefreshes).toBe(0);
		expect(await credentials.read("catalog-oauth")).toMatchObject({ access: "expired", refresh: "revoked" });
	});

	it("persists an OAuth refresh that started before the model refresh was cancelled", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "old",
			refresh: "old-refresh",
			expires: 0,
		}));
		const controller = new AbortController();
		const models = createModels({ credentials });
		models.setProvider(
			testProvider({
				id: "p1",
				auth: {
					oauth: testOAuth({
						refresh: async (credential) => {
							controller.abort();
							return { ...credential, access: "new", refresh: "new-refresh", expires: Date.now() + 60_000 };
						},
					}),
				},
				refreshModels: async () => {},
			}),
		);

		expect((await models.refresh({ signal: controller.signal })).aborted).toBe(true);
		await vi.waitFor(async () => {
			expect(await credentials.read("p1")).toMatchObject({ refresh: "new-refresh" });
		});
	});

	it("always gives providers a concrete signal", async () => {
		let receivedSignal: AbortSignal | undefined;
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "dynamic",
				refreshModels: async ({ signal }) => {
					receivedSignal = signal;
				},
			}),
		);

		const result = await models.refresh();
		expect(result.aborted).toBe(false);
		expect(receivedSignal).toBeInstanceOf(AbortSignal);
		expect(receivedSignal?.aborted).toBe(false);
	});

	it("binds model-store waits to the provider refresh signal", async () => {
		const storageSignals: (AbortSignal | undefined)[] = [];
		const store: ModelsStore = {
			read: async (_providerId, options) => {
				storageSignals.push(options?.signal);
				return undefined;
			},
			write: async (_providerId, _entry, options) => {
				storageSignals.push(options?.signal);
			},
			delete: async (_providerId, options) => {
				storageSignals.push(options?.signal);
			},
		};
		let providerSignal: AbortSignal | undefined;
		const models = createModels({ modelsStore: store });
		models.setProvider(
			testProvider({
				id: "dynamic",
				auth: { apiKey: envKeyAuth("key") },
				refreshModels: async (context) => {
					providerSignal = context.signal;
					if (!context.allowNetwork) return;
					await context.publish({ persist: { models: [testModel("dynamic", "fresh")] } });
				},
			}),
		);

		const result = await models.refresh({ providers: ["dynamic"] });

		expect(result.errors.size).toBe(0);
		expect(storageSignals).toHaveLength(3);
		expect(storageSignals.every((signal) => signal === providerSignal)).toBe(true);
	});

	it("returns aborted state without reporting cancellation as a provider error", async () => {
		const controller = new AbortController();
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "dynamic",
				refreshModels: async ({ signal }) => {
					controller.abort();
					if (signal.aborted) return;
				},
			}),
		);

		const result = await models.refresh({ signal: controller.signal });
		expect(result.aborted).toBe(true);
		expect(result.errors.size).toBe(0);
	});

	it("stops waiting on abort when a provider ignores its signal", async () => {
		const controller = new AbortController();
		let markStarted: (() => void) | undefined;
		let rejectRefresh: ((error: Error) => void) | undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const stalled = new Promise<void>((_resolve, reject) => {
			rejectRefresh = reject;
		});
		let calls = 0;
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "dynamic",
				refreshModels: async () => {
					calls++;
					if (calls !== 1) return;
					markStarted?.();
					await stalled;
				},
			}),
		);

		const pending = models.refresh({ signal: controller.signal });
		await started;
		controller.abort();

		const result = await pending;
		expect(result.aborted).toBe(true);
		expect(result.errors.size).toBe(0);

		rejectRefresh?.(new Error("late provider failure"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(result.errors.size).toBe(0);
	});

	it("rejects late publication from a superseded non-cooperative provider", async () => {
		const store = new InMemoryModelsStore();
		let state = "initial";
		let calls = 0;
		let markFirstStarted: (() => void) | undefined;
		let finishFirst: (() => void) | undefined;
		const firstStarted = new Promise<void>((resolve) => {
			markFirstStarted = resolve;
		});
		const firstBlocked = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		const models = createModels({ modelsStore: store });
		models.setProvider(
			testProvider({
				id: "dynamic",
				refreshModels: async (context) => {
					if (!context.allowNetwork) return;
					calls++;
					const current = calls;
					if (current === 1) {
						markFirstStarted?.();
						await firstBlocked;
					}
					const value = `generation-${current}`;
					await context.publish({
						persist: { models: [testModel("dynamic", value)] },
						update: () => {
							state = value;
						},
					});
				},
			}),
		);

		const first = models.refresh({ providers: ["dynamic"] });
		await firstStarted;
		const second = models.refresh({ providers: ["dynamic"] });
		await second;
		await first;
		finishFirst?.();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(state).toBe("generation-2");
		expect((await store.read("dynamic"))?.models[0]?.id).toBe("generation-2");
	});

	it("passes caller signals to provider auth callbacks", async () => {
		const controller = new AbortController();
		const received: AbortSignal[] = [];
		const apiKey: ApiKeyAuth = {
			name: "Signal auth",
			login: async (interaction) => {
				received.push(interaction.signal);
				return { type: "api_key", key: "saved" };
			},
			check: async ({ signal }) => {
				received.push(signal);
				return { type: "api_key" };
			},
			resolve: async ({ signal }) => {
				received.push(signal);
				return { auth: { apiKey: "resolved" } };
			},
		};
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", auth: { apiKey } }));

		await models.checkAuth("p1", { signal: controller.signal });
		await models.getAuth("p1", { signal: controller.signal });
		await models.login("p1", "api_key", {
			signal: controller.signal,
			prompt: async () => "unused",
			notify: () => {},
		});

		expect(received).toEqual([controller.signal, controller.signal, controller.signal]);
	});

	it("stops waiting for non-cooperative auth callbacks", async () => {
		let startCheck: (() => void) | undefined;
		let finishCheck: (() => void) | undefined;
		const checkStarted = new Promise<void>((resolve) => {
			startCheck = resolve;
		});
		const blockedCheck = new Promise<void>((resolve) => {
			finishCheck = resolve;
		});
		let startResolve: (() => void) | undefined;
		let finishResolve: (() => void) | undefined;
		const resolveStarted = new Promise<void>((resolve) => {
			startResolve = resolve;
		});
		const blockedResolve = new Promise<void>((resolve) => {
			finishResolve = resolve;
		});
		const models = createModels();
		models.setProvider(
			testProvider({
				id: "p1",
				auth: {
					apiKey: {
						name: "Blocked auth",
						check: async () => {
							startCheck?.();
							await blockedCheck;
							return { type: "api_key" };
						},
						resolve: async () => {
							startResolve?.();
							await blockedResolve;
							return { auth: { apiKey: "key" } };
						},
					},
				},
			}),
		);

		const availableController = new AbortController();
		const available = models.getAvailable(undefined, { signal: availableController.signal });
		await checkStarted;
		availableController.abort();
		await expect(available).rejects.toMatchObject({ name: "AbortError" });

		const authController = new AbortController();
		const auth = models.getAuth("p1", { signal: authController.signal });
		await resolveStarted;
		authController.abort();
		await expect(auth).rejects.toMatchObject({ name: "AbortError" });

		finishCheck?.();
		finishResolve?.();
	});

	it("cancels queued credential mutations without running them later", async () => {
		const credentials = new InMemoryCredentialStore();
		let finishFirst: (() => void) | undefined;
		const firstBlocked = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		let secondRan = false;
		const first = credentials.modify("p1", async () => {
			await firstBlocked;
			return { type: "api_key", key: "first" };
		});
		const controller = new AbortController();
		const second = credentials.modify(
			"p1",
			async () => {
				secondRan = true;
				return { type: "api_key", key: "second" };
			},
			{ signal: controller.signal },
		);

		controller.abort();
		await expect(second).rejects.toMatchObject({ name: "AbortError" });
		finishFirst?.();
		await first;
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(secondRan).toBe(false);
		expect(await credentials.read("p1")).toEqual({ type: "api_key", key: "first" });
	});

	// Radius bug report 01a10855-43d8-7447-a710-2acf5ee0b2ee: refresh_token_invalidated after a cancelled refresh.
	it("persists an OAuth refresh that started before the request was cancelled", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "old",
			refresh: "old-refresh",
			expires: 0,
		}));
		const controller = new AbortController();
		const models = createModels({ credentials });
		models.setProvider(
			testProvider({
				id: "p1",
				auth: {
					oauth: testOAuth({
						refresh: async (credential) => {
							// The provider has rotated old-refresh by the time the request is cancelled.
							controller.abort();
							return { ...credential, access: "new", refresh: "new-refresh", expires: Date.now() + 60_000 };
						},
					}),
				},
			}),
		);

		await expect(models.getAuth("p1", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
		await vi.waitFor(async () => {
			expect(await credentials.read("p1")).toMatchObject({ refresh: "new-refresh" });
		});
	});
});
