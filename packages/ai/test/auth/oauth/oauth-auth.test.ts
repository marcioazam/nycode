import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../../../src/auth/credential-store.ts";
import { anthropicOAuth } from "../../../src/auth/oauth/authorization-code/anthropic.ts";
import { openaiChatGPTOAuth } from "../../../src/auth/oauth/authorization-code/openai-chatgpt.ts";
import { openRouterOAuth } from "../../../src/auth/oauth/authorization-code/openrouter.ts";
import { githubCopilotOAuth } from "../../../src/auth/oauth/device-code/github-copilot.ts";
import { kimiCodingOAuth } from "../../../src/auth/oauth/device-code/kimi-coding.ts";
import { xaiOAuth } from "../../../src/auth/oauth/device-code/xai.ts";
import { openaiCodexOAuth } from "../../../src/auth/oauth/openai-codex.ts";
import { createModels } from "../../../src/models/models.ts";
import * as extensionOAuthCompatibility from "../../../src/oauth.ts";
import { githubCopilotProvider } from "../../../src/providers/gateways/github-copilot.ts";
import { anthropicProvider } from "../../../src/providers/labs/anthropic.ts";
import { openaiProvider } from "../../../src/providers/openai/openai.ts";

const neverAbortedSignal = new AbortController().signal;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe.sequential("OAuthAuth adapters", () => {
	it("keeps the extension OAuth barrel free of built-in flow implementations", () => {
		expect(extensionOAuthCompatibility).not.toHaveProperty("loginAnthropic");
		expect(extensionOAuthCompatibility).not.toHaveProperty("anthropicOAuth");
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("identifies only subscription-backed OAuth flows as subscriptions", () => {
		for (const oauth of [
			anthropicOAuth,
			openaiChatGPTOAuth,
			openaiCodexOAuth,
			githubCopilotOAuth,
			kimiCodingOAuth,
			xaiOAuth,
		]) {
			expect(oauth.isSubscription).toBe(true);
		}
		expect(openRouterOAuth.isSubscription).not.toBe(true);
	});

	it("anthropic toAuth derives the api key from the access token", async () => {
		const auth = await anthropicOAuth.toAuth({ type: "oauth", access: "token", refresh: "r", expires: 0 });
		expect(auth).toEqual({ apiKey: "token" });
	});

	it("OpenAI exposes ChatGPT OAuth alongside API-key auth", () => {
		const provider = openaiProvider();
		expect(provider.auth.apiKey).toBeDefined();
		expect(provider.auth.oauth).toMatchObject({
			name: "OpenAI (ChatGPT subscription)",
			isSubscription: true,
			loginLabel: "Sign in with ChatGPT",
		});
	});

	it("openai-codex toAuth derives the api key from the access token", async () => {
		const auth = await openaiCodexOAuth.toAuth({ type: "oauth", access: "token", refresh: "r", expires: 0 });
		expect(auth).toEqual({ apiKey: "token" });
	});

	it("openrouter derives the api key and keeps the permanent credential on refresh", async () => {
		const credential = { type: "oauth" as const, access: "token", refresh: "", expires: Number.MAX_SAFE_INTEGER };
		expect(await openRouterOAuth.toAuth(credential)).toEqual({ apiKey: "token" });
		expect(await openRouterOAuth.refresh(credential, neverAbortedSignal)).toBe(credential);
	});

	it("xAI toAuth derives the api key from the access token", async () => {
		const auth = await xaiOAuth.toAuth({ type: "oauth", access: "token", refresh: "r", expires: 0 });
		expect(auth).toEqual({ apiKey: "token" });
	});

	it("github-copilot toAuth derives baseUrl from the token proxy endpoint", async () => {
		const access = "tid=abc;exp=123;proxy-ep=proxy.enterprise.example;rest";
		const auth = await githubCopilotOAuth.toAuth({ type: "oauth", access, refresh: "r", expires: 0 });
		expect(auth).toEqual({ apiKey: access, baseUrl: "https://api.enterprise.example" });
	});

	it("github-copilot toAuth falls back to the enterprise domain, then the individual endpoint", async () => {
		const enterprise = await githubCopilotOAuth.toAuth({
			type: "oauth",
			access: "no-proxy-ep",
			refresh: "r",
			expires: 0,
			enterpriseUrl: "https://company.ghe.com",
		});
		expect(enterprise.baseUrl).toBe("https://copilot-api.company.ghe.com");

		const individual = await githubCopilotOAuth.toAuth({
			type: "oauth",
			access: "no-proxy-ep",
			refresh: "r",
			expires: 0,
		});
		expect(individual.baseUrl).toBe("https://api.individual.githubcopilot.com");
	});

	it("anthropic refresh exchanges the refresh token and returns a typed credential", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				jsonResponse({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }),
			),
		);

		const refreshed = await anthropicOAuth.refresh(
			{ type: "oauth", access: "old", refresh: "old-r", expires: 0 },
			neverAbortedSignal,
		);
		expect(refreshed.type).toBe("oauth");
		expect(refreshed.access).toBe("new-access");
		expect(refreshed.refresh).toBe("new-refresh");
		expect(refreshed.expires).toBeGreaterThan(Date.now());
	});

	it("github-copilot refresh preserves the enterprise domain", async () => {
		const fetchedUrls: string[] = [];
		const fetchMock = vi.fn(async (input: unknown) => {
			const url = typeof input === "string" ? input : String(input);
			fetchedUrls.push(url);
			if (url.endsWith("/models")) {
				return jsonResponse({ data: [] });
			}
			return jsonResponse({ token: "new-token", expires_at: 9999999999 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const refreshed = await githubCopilotOAuth.refresh(
			{
				type: "oauth",
				access: "old",
				refresh: "gh-token",
				expires: 0,
				enterpriseUrl: "company.ghe.com",
			},
			neverAbortedSignal,
		);
		expect(refreshed.access).toBe("new-token");
		expect(refreshed.enterpriseUrl).toBe("company.ghe.com");
		expect(fetchedUrls[0]).toContain("api.company.ghe.com");
	});
});

describe("OAuth through Models.getAuth (lazy load chain)", () => {
	it("resolves stored anthropic oauth credentials via the lazy flow import", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("anthropic", async () => ({
			type: "oauth",
			access: "oauth-access-token",
			refresh: "r",
			// Keep this beyond getAuth()'s refresh window.
			expires: Date.now() + 10 * 60_000,
		}));
		const models = createModels({ credentials });
		models.setProvider(anthropicProvider());

		const model = models.getModels("anthropic")[0];
		if (!model) throw new Error("expected an anthropic model");
		const result = await models.getAuth(model.provider);
		expect(result?.auth.apiKey).toBe("oauth-access-token");
		expect(result?.source).toBe("OAuth");
	});

	it("resolves stored github-copilot oauth credentials including per-credential baseUrl", async () => {
		const access = "tid=abc;exp=123;proxy-ep=proxy.business.githubcopilot.com;rest";
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("github-copilot", async () => ({
			type: "oauth",
			access,
			refresh: "r",
			// Keep this beyond getAuth()'s refresh window.
			expires: Date.now() + 10 * 60_000,
		}));
		const models = createModels({ credentials });
		models.setProvider(githubCopilotProvider());

		const model = models.getModels("github-copilot")[0];
		if (!model) throw new Error("expected a github-copilot model");
		const result = await models.getAuth(model.provider);
		expect(result?.auth.apiKey).toBe(access);
		expect(result?.auth.baseUrl).toBe("https://api.business.githubcopilot.com");
	});
});

describe("GitHub Copilot base URL from the token", () => {
	const credentialFor = (access: string) => ({ type: "oauth" as const, access, refresh: "r", expires: 0 });

	it("derives the API host from a bare proxy-ep host", async () => {
		const auth = await githubCopilotOAuth.toAuth(
			credentialFor("tid=1;proxy-ep=proxy.individual.githubcopilot.com;x=2"),
		);
		expect(auth.baseUrl).toBe("https://api.individual.githubcopilot.com");
	});

	// U06-F2G-009: any proxy-ep text became the URL the bearer token is sent to, userinfo, path and query included.
	it.each([
		"proxy-ep=attacker.example/steal?x=1",
		"proxy-ep=proxy.business.githubcopilot.com@attacker.example",
		"proxy-ep=attacker.example#frag",
		"proxy-ep=a b",
	])("ignores the unsafe token field %s and keeps the default endpoint", async (field) => {
		const auth = await githubCopilotOAuth.toAuth(credentialFor(`tid=1;${field};x=2`));
		expect(auth.baseUrl).toBe("https://api.individual.githubcopilot.com");
	});
});
