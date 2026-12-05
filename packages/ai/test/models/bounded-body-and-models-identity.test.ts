import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../../src/auth/credential-store.ts";
import { isTerminalOAuthRefreshError, recoverProviderAuthOnUnauthorized } from "../../src/auth/resolve.ts";
import type { AuthContext, OAuthCredential, ProviderAuth } from "../../src/auth/types.ts";
import { createModels, type Provider } from "../../src/models/models.ts";
import {
	computeModelsStoreIdentityHash,
	createModelsStoreIdentityHint,
	InMemoryModelsStore,
} from "../../src/models/models-store.ts";
import type { Api, Model } from "../../src/types/model-types.ts";
import {
	detectCloudflareHtmlError,
	MAX_CATALOG_RESPONSE_BYTES,
	MAX_ERROR_RESPONSE_BYTES,
	normalizeProviderError,
	ResponseBodyTooLargeError,
	readBoundedErrorResponse,
	readBoundedResponseJson,
	readBoundedResponseText,
} from "../../src/utils/errors/error-body.ts";
import { AssistantMessageEventStream } from "../../src/utils/stream/event-stream.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

const emptyAuthContext: AuthContext = {
	env: async () => undefined,
	fileExists: async () => false,
};

function createStreamingResponse(chunks: readonly Uint8Array[], init?: ResponseInit): Response {
	let index = 0;
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (cancelled || index >= chunks.length) {
				controller.close();
				return;
			}
			controller.enqueue(chunks[index]!);
			index += 1;
		},
		cancel() {
			cancelled = true;
		},
	});
	return new Response(stream, init);
}

describe("Bounded response readers and Cloudflare HTML diagnostics (Achado 30)", () => {
	it("enforces streaming byte limits in readBoundedResponseText and readBoundedResponseJson", async () => {
		expect(MAX_ERROR_RESPONSE_BYTES).toBe(256 * 1024);
		expect(MAX_CATALOG_RESPONSE_BYTES).toBe(16 * 1024 * 1024);

		const chunk = new Uint8Array(2048).fill(65); // 'A'
		const oversizedResponse = createStreamingResponse([chunk, chunk, chunk], { status: 200 });

		await expect(readBoundedResponseText(oversizedResponse, { maxBytes: 4096 })).rejects.toBeInstanceOf(
			ResponseBodyTooLargeError,
		);

		const declaredOversize = new Response("tiny", {
			status: 502,
			headers: { "content-length": String(1024 * 1024) },
		});
		await expect(readBoundedResponseJson(declaredOversize, { maxBytes: 1024 })).rejects.toThrow(
			/exceeded maximum allowed size of 1024 bytes \(HTTP 502\)/,
		);

		const validCatalog = new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
		await expect(readBoundedResponseJson<{ data: Array<{ id: string }> }>(validCatalog)).resolves.toEqual({
			data: [{ id: "m1" }],
		});
	});

	it("truncates oversized error bodies safely and collapses Cloudflare 403/5xx HTML pages into concise diagnostics", async () => {
		const cfChallengeHtml = `<!DOCTYPE html>
<html lang="en-US">
<head><title>Just a moment...</title></head>
<body>Enable JavaScript and cookies to continue. Ray ID: <code>8abc1234def56789-GRU</code></body>
</html>`;

		const cfResponse = new Response(cfChallengeHtml, {
			status: 403,
			headers: {
				"content-type": "text/html; charset=UTF-8",
				server: "cloudflare",
				"cf-ray": "8abc1234def56789-GRU",
				"x-request-id": "req_cf_99",
			},
		});

		const summary = await readBoundedErrorResponse(cfResponse);
		expect(summary).toBe(
			"Cloudflare challenge/block page (status 403, cf-ray: 8abc1234def56789-GRU, x-request-id: req_cf_99)",
		);
		expect(summary).not.toContain("<!DOCTYPE html>");

		// 524 origin timeout HTML error page
		expect(
			detectCloudflareHtmlError({
				status: 524,
				body: "<html><head><title>524: A timeout occurred</title></head><body>cloudflare</body></html>",
				headers: { "cf-ray": "9999aaaa1111bbbb-IAD" },
			}),
		).toBe("Cloudflare HTML error page (status 524, cf-ray: 9999aaaa1111bbbb-IAD)");

		// Non-Cloudflare JSON 403 stays untouched
		const json403 = new Response(JSON.stringify({ error: { message: "insufficient permissions" } }), {
			status: 403,
			headers: { "content-type": "application/json" },
		});
		expect(await readBoundedErrorResponse(json403)).toContain("insufficient permissions");

		// SDK error normalization also collapses Cloudflare HTML bodies
		const sdkError = Object.assign(new Error("403 status code (no body)"), {
			status: 403,
			body: cfChallengeHtml,
			headers: new Headers({ "cf-ray": "deadbeef12345678-SJC", "content-type": "text/html" }),
		});
		const normalized = normalizeProviderError(sdkError);
		expect(normalized.body).toBe("Cloudflare challenge/block page (status 403, cf-ray: deadbeef12345678-SJC)");

		// Oversized plain-text error response truncates cleanly without throwing
		const hugeChunk = new Uint8Array(2000).fill(88); // 'X'
		const hugeErrorResponse = createStreamingResponse([hugeChunk, hugeChunk], { status: 500 });
		const boundedText = await readBoundedErrorResponse(hugeErrorResponse, { maxBytes: 1024 });
		expect(boundedText).toContain("[truncated after 1024 bytes]");
	});
});

describe("ModelsStore identity invalidation (Achado 30)", () => {
	const sampleModel: Model<"openai-responses"> = {
		id: "gpt-custom",
		name: "GPT Custom",
		api: "openai-responses",
		provider: "custom-gw",
		baseUrl: "https://gw-a.example.test/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	};

	it("hashes baseUrl + credential fingerprint with SHA-256 without storing raw secrets and stays backward-compatible without hint", async () => {
		const store = new InMemoryModelsStore();
		const hintA = createModelsStoreIdentityHint("https://gw-a.example.test/v1/", {
			type: "api_key",
			key: "sk-secret-alpha",
		});
		const hintB = createModelsStoreIdentityHint("https://gw-a.example.test/v1", {
			type: "api_key",
			key: "sk-secret-beta",
		});
		const hintGatewayB = createModelsStoreIdentityHint("https://gw-b.example.test/v1", {
			type: "api_key",
			key: "sk-secret-alpha",
		});

		expect(JSON.stringify(hintA)).not.toContain("sk-secret-alpha");
		expect(computeModelsStoreIdentityHash(hintA)).toMatch(/^[0-9a-f]{64}$/);
		expect(computeModelsStoreIdentityHash(hintA)).not.toBe(computeModelsStoreIdentityHash(hintB));
		expect(computeModelsStoreIdentityHash(hintA)).not.toBe(computeModelsStoreIdentityHash(hintGatewayB));

		await store.write("custom-gw", { models: [sampleModel], etag: '"v1"' }, { identityHint: hintA });

		// Matching identity returns cached entry
		const hit = await store.read("custom-gw", { identityHint: hintA });
		expect(hit?.models).toHaveLength(1);
		expect(hit?.etag).toBe('"v1"');

		// Different API key or different gateway baseUrl misses stale cache
		expect(await store.read("custom-gw", { identityHint: hintB })).toBeUndefined();
		expect(await store.read("custom-gw", { identityHint: hintGatewayB })).toBeUndefined();

		// Omitting identityHint preserves backward-compatible read
		const unhintedHit = await store.read("custom-gw");
		expect(unhintedHit?.models).toHaveLength(1);
	});

	it("invalidates stale persisted catalogs in Models when switching OAuth accounts", async () => {
		const credentials = new InMemoryCredentialStore();
		const modelsStore = new InMemoryModelsStore();
		const seenStoredSnapshots: Array<number | undefined> = [];

		let currentModels: Model<"openai-responses">[] = [];
		const provider: Provider = {
			id: "acct-scoped-provider",
			name: "Account Scoped Provider",
			baseUrl: "https://api.example.test/v1",
			auth: {
				oauth: {
					name: "Test OAuth",
					login: async () => ({
						type: "oauth",
						access: "acc_1",
						refresh: "ref_1",
						expires: Date.now() + 3_600_000,
						accountId: "acct_1",
					}),
					refresh: async (cred) => cred,
					toAuth: async (cred) => ({ apiKey: cred.access }),
				},
			},
			getModels: () => currentModels,
			stream: () => new AssistantMessageEventStream(),
			streamSimple: () => new AssistantMessageEventStream(),
			refreshModels: async (ctx) => {
				seenStoredSnapshots.push(ctx.stored?.models.length);
				if (!ctx.allowNetwork) {
					if (ctx.stored) {
						await ctx.publish({
							update: () => {
								currentModels = [...(ctx.stored!.models as Model<"openai-responses">[])];
							},
						});
					}
					return;
				}
				const acct = ctx.credential?.type === "oauth" ? ctx.credential.accountId : "anon";
				const fetched: Model<"openai-responses"> = {
					...sampleModel,
					id: `model-${acct}`,
					provider: "acct-scoped-provider",
				};
				await ctx.publish({
					persist: { models: [fetched], checkedAt: Date.now() },
					update: () => {
						currentModels = [fetched];
					},
				});
			},
		};

		await credentials.modify("acct-scoped-provider", async () => ({
			type: "oauth",
			access: "tok_a",
			refresh: "ref_a",
			expires: Date.now() + 3_600_000,
			accountId: "account_A",
		}));

		const models = createModels({
			credentials,
			modelsStore,
			authContext: emptyAuthContext,
		});
		models.setProvider(provider);

		await models.refresh({ allowNetwork: true });
		expect(models.getModels("acct-scoped-provider").map((m) => m.id)).toEqual(["model-account_A"]);

		// Same account sees cached snapshot
		await models.refresh({ allowNetwork: false });
		expect(seenStoredSnapshots.at(-1)).toBe(1);

		// Switching to account_B invalidates account_A's cached catalog snapshot
		await credentials.modify("acct-scoped-provider", async () => ({
			type: "oauth",
			access: "tok_b",
			refresh: "ref_b",
			expires: Date.now() + 3_600_000,
			accountId: "account_B",
		}));
		await models.refresh({ allowNetwork: false });
		expect(seenStoredSnapshots.at(-1)).toBeUndefined();
	});
});

describe("401 reactive auth recovery and terminal invalid_grant caching (Achado 30)", () => {
	it("reloads externally rotated OAuth credentials first without calling refresh, then refreshes when unchanged", async () => {
		const credentials = new InMemoryCredentialStore();
		const refreshSpy = vi.fn(
			async (cred: OAuthCredential): Promise<OAuthCredential> => ({
				...cred,
				access: "refreshed_access_token",
				refresh: "refreshed_refresh_token",
				expires: Date.now() + 3_600_000,
			}),
		);

		const providerAuth: ProviderAuth = {
			oauth: {
				name: "Reactive OAuth",
				login: async () => {
					throw new Error("not used");
				},
				refresh: refreshSpy,
				toAuth: async (cred) => ({ apiKey: cred.access }),
			},
		};
		const provider = { id: "reactive-provider", auth: providerAuth };

		// Case 1: Another process already rotated stored access token from stale_token -> rotated_by_peer
		await credentials.modify("reactive-provider", async () => ({
			type: "oauth",
			access: "rotated_by_peer",
			refresh: "peer_refresh",
			expires: Date.now() + 3_600_000,
		}));

		const reloaded = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedApiKey: "stale_token",
		});
		expect(reloaded?.auth.apiKey).toBe("rotated_by_peer");
		expect(refreshSpy).not.toHaveBeenCalled();

		// Case 2: Stored token matches failedApiKey -> performs 1-shot refresh under lock
		const refreshed = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedApiKey: "rotated_by_peer",
		});
		expect(refreshed?.auth.apiKey).toBe("refreshed_access_token");
		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});

	it("caches terminal invalid_grant against the credential snapshot so dead tokens never loop", async () => {
		expect(isTerminalOAuthRefreshError(new Error("OAuth failed: invalid_grant"))).toBe(true);
		expect(isTerminalOAuthRefreshError(new Error("socket hang up"))).toBe(false);

		const credentials = new InMemoryCredentialStore();
		const refreshSpy = vi.fn(async (): Promise<OAuthCredential> => {
			throw new Error("Token refresh failed: invalid_grant (refresh_token_revoked)");
		});

		const provider = {
			id: "dead-grant-provider",
			auth: {
				oauth: {
					name: "Dead Grant OAuth",
					login: async () => {
						throw new Error("not used");
					},
					refresh: refreshSpy,
					toAuth: async (cred: OAuthCredential) => ({ apiKey: cred.access }),
				},
			},
		};

		await credentials.modify("dead-grant-provider", async () => ({
			type: "oauth",
			access: "dead_access",
			refresh: "dead_refresh",
			expires: Date.now() + 3_600_000,
		}));

		const firstAttempt = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedApiKey: "dead_access",
		});
		expect(firstAttempt).toBeUndefined();
		expect(refreshSpy).toHaveBeenCalledTimes(1);

		// Subsequent 401 recovery with the same dead credential snapshot skips network refresh completely
		const secondAttempt = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedApiKey: "dead_access",
		});
		expect(secondAttempt).toBeUndefined();
		expect(refreshSpy).toHaveBeenCalledTimes(1);

		// Writing a fresh credential clears the terminal snapshot
		refreshSpy.mockImplementationOnce(async () => ({
			type: "oauth",
			access: "brand_new_access",
			refresh: "brand_new_refresh",
			expires: Date.now() + 3_600_000,
		}));
		await credentials.modify("dead-grant-provider", async () => ({
			type: "oauth",
			access: "relogged_access",
			refresh: "relogged_refresh",
			expires: Date.now() + 3_600_000,
		}));

		const afterRelogin = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedApiKey: "relogged_access",
		});
		expect(afterRelogin?.auth.apiKey).toBe("brand_new_access");
		expect(refreshSpy).toHaveBeenCalledTimes(2);
	});

	it("wires Models.stream onUnauthorized into custom stream handlers for 1-shot 401 recovery", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("stream-401-provider", async () => ({
			type: "oauth",
			access: "expired_on_server",
			refresh: "valid_refresh",
			expires: Date.now() + 3_600_000,
		}));

		const seenKeys: string[] = [];
		const model: Model<Api> = {
			id: "m-401",
			name: "M 401",
			api: "openai-responses",
			provider: "stream-401-provider",
			baseUrl: "https://api.example.test/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 4096,
		};

		const provider: Provider = {
			id: "stream-401-provider",
			name: "Stream 401 Provider",
			auth: {
				oauth: {
					name: "Stream 401 OAuth",
					login: async () => {
						throw new Error("unused");
					},
					refresh: async () => ({
						type: "oauth",
						access: "fresh_token_after_401",
						refresh: "valid_refresh_2",
						expires: Date.now() + 3_600_000,
					}),
					toAuth: async (cred) => ({ apiKey: cred.access }),
				},
			},
			getModels: () => [model],
			stream: (_m, _ctx, opts) => {
				const eventStream = new AssistantMessageEventStream();
				void (async () => {
					let key = opts?.apiKey ?? "";
					seenKeys.push(key);
					if (key === "expired_on_server" && opts?.onUnauthorized) {
						const recovered = await opts.onUnauthorized(opts.signal);
						if (recovered?.apiKey) {
							key = recovered.apiKey;
							seenKeys.push(key);
						}
					}
					const msg = {
						role: "assistant" as const,
						content: [{ type: "text" as const, text: `ok:${key}` }],
						api: "openai-responses" as Api,
						provider: "stream-401-provider",
						model: "m-401",
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop" as const,
						timestamp: Date.now(),
					};
					eventStream.push({ type: "done", reason: "stop", message: msg });
					eventStream.end();
				})();
				return eventStream;
			},
			streamSimple: () => new AssistantMessageEventStream(),
		};

		const models = createModels({
			credentials,
			authContext: emptyAuthContext,
		});
		models.setProvider(provider);

		const result = await models
			.stream(model, { messages: [{ role: "user", content: "ping", timestamp: 1 }] })
			.result();

		expect(result.stopReason).toBe("stop");
		expect(seenKeys).toEqual(["expired_on_server", "fresh_token_after_401"]);
	});
});
