// Models runtime: auth resolution, login and logout, OAuth refresh rules, error wrapping, streaming.

import { describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../../../src/auth/credential-store.ts";
import type { ApiKeyAuth, CredentialStore } from "../../../src/auth/types.ts";
import { createModels } from "../../../src/models/models.ts";
import {
	context,
	envKeyAuth,
	type ProviderCall,
	testModel,
	testOAuth,
	testProvider,
} from "./models-runtime-test-support.ts";

describe("Models runtime", () => {
	it("resolves auth: stored credential owns the provider, ambient only when nothing stored", async () => {
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { apiKey: envKeyAuth("env-key"), oauth: testOAuth() } }));
		const model = testModel("p1", "model-a");

		// model and provider-id overloads resolve the same provider-scoped auth
		expect((await models.getAuth(model))?.auth.apiKey).toBe("env-key");
		expect((await models.getAuth(model.provider))?.auth.apiKey).toBe("env-key");
		expect((await models.getAuth(model, { apiKey: "explicit-key" }))?.auth.apiKey).toBe("explicit-key");

		// stored oauth credential (persisted via the single write path): beats ambient env
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "oauth-token",
			refresh: "r",
			expires: Date.now() + 10 * 60_000,
		}));
		const resolution = await models.getAuth(model.provider);
		expect(resolution?.auth.apiKey).toBe("oauth-token");
		expect(resolution?.source).toBe("OAuth");

		// stored api-key credential resolves through apiKey auth, beats env
		await credentials.modify("p1", async () => ({ type: "api_key", key: "stored-key" }));
		const apiKeyResolution = await models.getAuth(model.provider);
		expect(apiKeyResolution?.auth.apiKey).toBe("stored-key");
		expect(apiKeyResolution?.source).toBe("stored");
	});

	it("checks provider auth without refreshing OAuth and filters available models", async () => {
		const credentials = new InMemoryCredentialStore();
		let refreshes = 0;
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "ambient", auth: { apiKey: envKeyAuth("env-key") } }));
		models.setProvider(testProvider({ id: "missing", auth: { apiKey: envKeyAuth(undefined) } }));
		models.setProvider(
			testProvider({
				id: "oauth",
				auth: {
					oauth: testOAuth({
						refresh: async (credential) => {
							refreshes++;
							return credential;
						},
					}),
				},
			}),
		);
		await credentials.modify("oauth", async () => ({
			type: "oauth",
			access: "expired",
			refresh: "refresh",
			expires: 0,
		}));

		expect(await models.checkAuth("ambient")).toEqual({ source: "env", type: "api_key" });
		expect(await models.checkAuth("missing")).toBeUndefined();
		expect(await models.checkAuth("oauth")).toEqual({ source: "OAuth", type: "oauth" });
		expect(refreshes).toBe(0);
		expect((await models.getAvailable()).map((model) => model.provider)).toEqual(["ambient", "oauth"]);
		expect((await models.getAvailable("ambient")).map((model) => model.provider)).toEqual(["ambient"]);
	});

	it("runs provider login and logout through the credential store", async () => {
		const credentials = new InMemoryCredentialStore();
		const apiKey = envKeyAuth(undefined);
		apiKey.login = async () => ({ type: "api_key", key: "logged-in" });
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { apiKey } }));

		const credential = await models.login("p1", "api_key", {
			prompt: async () => "unused",
			notify: () => {},
		});
		expect(credential).toEqual({ type: "api_key", key: "logged-in" });
		expect(await credentials.read("p1")).toEqual(credential);

		await models.logout("p1");
		expect(await credentials.read("p1")).toBeUndefined();
	});

	it("a stored credential without a matching handler blocks ambient fallback", async () => {
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		// provider has only apiKey auth, but an oauth credential is stored (stale config)
		models.setProvider(testProvider({ id: "p1", auth: { apiKey: envKeyAuth("env-key") } }));
		await credentials.modify("p1", async () => ({ type: "oauth", access: "a", refresh: "r", expires: 0 }));

		expect(await models.getAuth("p1")).toBeUndefined();
	});

	it("refreshes expired oauth credentials and persists the rotated credential", async () => {
		const credentials = new InMemoryCredentialStore();
		const oauth = testOAuth({
			refresh: async (credential) => ({ ...credential, access: "new-token", expires: Date.now() + 60 * 60_000 }),
		});
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth } }));
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "old-token",
			refresh: "r",
			expires: 0,
		}));

		const resolution = await models.getAuth("p1");
		expect(resolution?.auth.apiKey).toBe("new-token");
		expect(((await credentials.read("p1")) as { access: string }).access).toBe("new-token");
	});

	it("refreshes oauth credentials with less than five minutes remaining", async () => {
		const credentials = new InMemoryCredentialStore();
		const refresh = vi.fn(async (credential) => ({
			...credential,
			access: "new-token",
			expires: Date.now() + 60 * 60_000,
		}));
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth: testOAuth({ refresh }) } }));
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "old-token",
			refresh: "r",
			expires: Date.now() + 60_000,
		}));

		expect((await models.getAuth("p1"))?.auth.apiKey).toBe("new-token");
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("honors a caller's longer OAuth minimum validity", async () => {
		const credentials = new InMemoryCredentialStore();
		const refresh = vi.fn(async (credential) => ({
			...credential,
			access: "new-token",
			expires: Date.now() + 60 * 60_000,
		}));
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth: testOAuth({ refresh }) } }));
		await credentials.modify("p1", async () => ({
			type: "oauth",
			access: "old-token",
			refresh: "r",
			expires: Date.now() + 10 * 60_000,
		}));

		expect((await models.getAuth("p1", { minOAuthValidityMs: 30 * 60_000 }))?.auth.apiKey).toBe("new-token");
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("rejects with code oauth when refresh fails, preserving the stored credential", async () => {
		const credentials = new InMemoryCredentialStore();
		const oauth = testOAuth({
			refresh: async () => {
				throw new Error("invalid_grant");
			},
		});
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth } }));
		await credentials.modify("p1", async () => ({ type: "oauth", access: "old", refresh: "r", expires: 0 }));

		await expect(models.getAuth("p1")).rejects.toMatchObject({ code: "oauth" });
		// credential preserved for retry / re-login
		expect(((await credentials.read("p1")) as { access: string }).access).toBe("old");
	});

	it("serializes concurrent OAuth refreshes through store.modify (no double refresh)", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("p1", async () => ({ type: "oauth", access: "old", refresh: "r1", expires: 0 }));

		let refreshes = 0;
		const oauth = testOAuth({
			refresh: async () => {
				refreshes++;
				await new Promise((resolve) => setTimeout(resolve, 10));
				return { type: "oauth", access: `new-${refreshes}`, refresh: "r2", expires: Date.now() + 60 * 60_000 };
			},
		});
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth } }));
		const model = testModel("p1", "model-a");

		const [a, b] = await Promise.all([models.getAuth(model.provider), models.getAuth(model.provider)]);
		expect(refreshes).toBe(1);
		expect(a?.auth.apiKey).toBe("new-1");
		expect(b?.auth.apiKey).toBe("new-1");
	});

	it("valid oauth tokens resolve without touching modify", async () => {
		let modifies = 0;
		const base = new InMemoryCredentialStore();
		const credentials: CredentialStore = {
			read: (pid) => base.read(pid),
			list: () => base.list(),
			modify: (pid, fn) => {
				modifies++;
				return base.modify(pid, fn);
			},
			delete: (pid) => base.delete(pid),
		};
		await base.modify("p1", async () => ({
			type: "oauth",
			access: "valid",
			refresh: "r",
			expires: Date.now() + 10 * 60_000,
		}));
		const models = createModels({ credentials });
		models.setProvider(testProvider({ id: "p1", auth: { oauth: testOAuth() } }));

		expect((await models.getAuth("p1"))?.auth.apiKey).toBe("valid");
		expect(modifies).toBe(0);
	});

	it("wraps credential store failures in ModelsError", async () => {
		// read failure
		const readFailing: CredentialStore = {
			read: async () => {
				throw new Error("disk on fire");
			},
			list: async () => [],
			modify: async () => undefined,
			delete: async () => {},
		};
		const models = createModels({ credentials: readFailing });
		models.setProvider(testProvider({ id: "p1", auth: { apiKey: envKeyAuth("env-key") } }));
		await expect(models.getAuth("p1")).rejects.toMatchObject({ code: "auth" });

		// modify failure during refresh
		const modifyFailing: CredentialStore = {
			read: async () => ({ type: "oauth", access: "old", refresh: "r", expires: 0 }),
			list: async () => [{ providerId: "p1", type: "oauth" }],
			modify: async () => {
				throw new Error("disk on fire");
			},
			delete: async () => {},
		};
		const oauthModels = createModels({ credentials: modifyFailing });
		oauthModels.setProvider(testProvider({ id: "p1", auth: { oauth: testOAuth() } }));
		await expect(oauthModels.getAuth("p1")).rejects.toMatchObject({ code: "auth" });
	});

	it("keeps the underlying reason in wrapped oauth refresh errors", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("p1", async () => ({ type: "oauth", access: "old", refresh: "r", expires: 0 }));
		const models = createModels({ credentials });
		models.setProvider(
			testProvider({
				id: "p1",
				auth: {
					oauth: testOAuth({
						refresh: async () => {
							throw new Error("token refresh failed (400): invalid_grant");
						},
					}),
				},
			}),
		);

		await expect(models.getAuth("p1")).rejects.toThrow(
			"OAuth refresh failed for p1: token refresh failed (400): invalid_grant",
		);
	});

	it("wraps api-key auth failures in ModelsError", async () => {
		const failing: ApiKeyAuth = {
			name: "Failing",
			resolve: async () => {
				throw new Error("nope");
			},
		};
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", auth: { apiKey: failing } }));
		await expect(models.getAuth("p1")).rejects.toMatchObject({ code: "auth" });
	});

	it("uses explicit request api key and env during provider auth resolution", async () => {
		const calls: ProviderCall[] = [];
		const apiKey: ApiKeyAuth = {
			name: "Scoped",
			resolve: async ({ credential, ctx }) => {
				const account = credential?.env?.ACCOUNT_ID ?? (await ctx.env("ACCOUNT_ID"));
				if (!credential?.key || !account) return undefined;
				return {
					auth: { apiKey: credential.key, baseUrl: `https://example.test/${account}` },
					env: { ACCOUNT_ID: account },
				};
			},
		};
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", auth: { apiKey }, calls }));
		const model = testModel("p1", "model-a");

		await models.completeSimple(model, context, { apiKey: "explicit-key", env: { ACCOUNT_ID: "acct" } });

		expect(calls[0].model.baseUrl).toBe("https://example.test/acct");
		expect(calls[0].options?.apiKey).toBe("explicit-key");
		expect(calls[0].options?.env).toEqual({ ACCOUNT_ID: "acct" });
	});

	it("merges resolved auth into stream options; explicit options win per field", async () => {
		const calls: ProviderCall[] = [];
		const apiKey: ApiKeyAuth = {
			name: "Test",
			resolve: async () => ({
				auth: {
					apiKey: "resolved-key",
					headers: { Authorization: "Bearer resolved-key", "x-a": "auth", "x-b": "auth" },
					baseUrl: "https://auth.test/v1",
				},
			}),
		};
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", auth: { apiKey }, calls }));
		const model = testModel("p1", "model-a");

		const result = await models.completeSimple(model, context, {
			apiKey: "explicit-key",
			headers: { authorization: "Explicit token", "x-b": "explicit" },
		});
		expect(result.stopReason).toBe("stop");
		expect(calls).toHaveLength(1);
		expect(calls[0].options?.apiKey).toBe("explicit-key");
		expect(calls[0].options?.headers).toEqual({ authorization: "Explicit token", "x-a": "auth", "x-b": "explicit" });
		expect(calls[0].model.baseUrl).toBe("https://auth.test/v1");

		// without explicit options, resolved auth applies
		const result2 = await models.completeSimple(model, context);
		expect(result2.stopReason).toBe("stop");
		expect(calls[1].options?.apiKey).toBe("resolved-key");
	});

	it("adds model headers only for model auth and transforms assembled headers once", async () => {
		const calls: ProviderCall[] = [];
		const models = createModels();
		models.setProvider(testProvider({ id: "p1", auth: { apiKey: envKeyAuth("key") }, calls }));
		const model = testModel("p1", "model-a");
		model.headers = { "x-model": "model", "x-shared": "model" };

		expect((await models.getAuth("p1"))?.auth.headers).toBeUndefined();
		expect((await models.getAuth(model))?.auth.headers).toEqual({ "x-model": "model", "x-shared": "model" });

		let transforms = 0;
		await models.completeSimple(model, context, {
			headers: { "x-explicit": "explicit", "X-Shared": "explicit" },
			transformHeaders: async (headers) => {
				transforms++;
				expect(headers).toEqual({ "x-model": "model", "x-explicit": "explicit", "X-Shared": "explicit" });
				return { ...headers, "x-transformed": "yes" };
			},
		});

		expect(transforms).toBe(1);
		expect(calls[0].options?.headers).toEqual({
			"x-model": "model",
			"x-explicit": "explicit",
			"X-Shared": "explicit",
			"x-transformed": "yes",
		});
		expect(calls[0].options).not.toHaveProperty("transformHeaders");
	});

	it("produces an error stream for unknown providers instead of throwing", async () => {
		const models = createModels();
		const result = await models.completeSimple(testModel("ghost", "model-a"), context);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("Unknown provider: ghost");
	});

	it("streams through the provider", async () => {
		const models = createModels();
		models.setProvider(testProvider({ id: "p1" }));
		const model = testModel("p1", "model-a");

		const events: string[] = [];
		const stream = models.streamSimple(model, context);
		for await (const event of stream) {
			events.push(event.type);
		}
		expect(events).toEqual(["start", "done"]);
		const message = await stream.result();
		expect(message.stopReason).toBe("stop");
	});
});
