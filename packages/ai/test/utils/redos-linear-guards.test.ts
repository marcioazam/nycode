import { describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../../src/auth/credential-store.ts";
import { recoverProviderAuthOnUnauthorized } from "../../src/auth/resolve.ts";
import type { AuthContext, OAuthCredential, ProviderAuth } from "../../src/auth/types.ts";
import { computeModelsStoreIdentityHash, createModelsStoreIdentityHint } from "../../src/models/models-store.ts";
import { fauxAssistantMessage } from "../../src/providers/faux.ts";
import { detectCloudflareHtmlError } from "../../src/utils/errors/error-body.ts";
import { isContextOverflow } from "../../src/utils/errors/overflow.ts";
import { classifyProviderError } from "../../src/utils/retry/provider-retry.ts";
import { healLeakedReasoningText } from "../../src/utils/text/leaked-thinking.ts";
import { sanitizeErrorText, stripTrailingSlashes } from "../../src/utils/text/text.ts";

// Hostile inputs sized so a quadratic matcher takes seconds while a linear one takes milliseconds.
const HOSTILE = 200_000;
const LINEAR_BUDGET_MS = 1_000;

function elapsedMs(run: () => unknown): number {
	const start = performance.now();
	run();
	return performance.now() - start;
}

describe("stripTrailingSlashes", () => {
	it("removes only trailing slashes", () => {
		expect(stripTrailingSlashes("https://a.example/v1///")).toBe("https://a.example/v1");
		expect(stripTrailingSlashes("https://a.example/v1")).toBe("https://a.example/v1");
		expect(stripTrailingSlashes("///")).toBe("");
		expect(stripTrailingSlashes("")).toBe("");
	});

	it("stays linear on a long slash run followed by a non-slash", () => {
		const hostile = `${"/".repeat(HOSTILE)}x`;
		expect(elapsedMs(() => stripTrailingSlashes(hostile))).toBeLessThan(LINEAR_BUDGET_MS);
	});
});

describe("models-store identity normalization", () => {
	it("normalizes trailing slashes the same way for hints and raw identities", () => {
		const hint = createModelsStoreIdentityHint("https://gw.example/v1//", undefined);
		expect(hint).toEqual({ baseUrl: "https://gw.example/v1" });
		expect(computeModelsStoreIdentityHash({ baseUrl: "https://gw.example/v1///" })).toBe(
			computeModelsStoreIdentityHash({ baseUrl: "https://gw.example/v1" }),
		);
		expect(createModelsStoreIdentityHint(" /// ", undefined)).toBeUndefined();
	});

	it("stays linear on hostile base URLs", () => {
		const hostile = `${"/".repeat(HOSTILE)}x`;
		expect(elapsedMs(() => createModelsStoreIdentityHint(hostile, undefined))).toBeLessThan(LINEAR_BUDGET_MS);
		expect(elapsedMs(() => computeModelsStoreIdentityHash({ baseUrl: hostile }))).toBeLessThan(LINEAR_BUDGET_MS);
	});
});

describe("WebSocket 1009 detection", () => {
	it("keeps the same matches for message text", () => {
		expect(classifyProviderError(new Error("websocket closed: code 1009")).kind).toBe("fallback-http");
		expect(classifyProviderError(new Error("Close code 1009")).kind).toBe("fallback-http");
		expect(classifyProviderError(new Error("websocket1009")).kind).not.toBe("fallback-http");
		expect(classifyProviderError(new Error("code 1009\nwebsocket closed")).kind).not.toBe("fallback-http");
	});

	it("stays linear on many websocket mentions without a close code", () => {
		const hostile = new Error("websocket ".repeat(HOSTILE / 10));
		expect(elapsedMs(() => classifyProviderError(hostile))).toBeLessThan(LINEAR_BUDGET_MS);
	});
});

describe("Cloudflare cf-ray extraction", () => {
	const headers = { "content-type": "text/html", server: "cloudflare" };

	it("still reads the ray id from the three HTML forms", () => {
		for (const body of [
			"<html>Ray ID: 8abc1234def56789</html>",
			"<html>ray id # 8abc1234def56789</html>",
			'<html><strong class="x">8abc1234def56789</strong></html>',
			"<html><span data-ray='8abc1234def56789'></span></html>",
		]) {
			expect(detectCloudflareHtmlError({ status: 403, body, headers })).toContain("cf-ray: 8abc1234def56789");
		}
	});

	it("stays linear on hostile HTML bodies", () => {
		const spaces = `<html>${"ray id".concat(" ".repeat(HOSTILE))}</html>`;
		const strongs = `<html>${"<strong".repeat(HOSTILE / 7)}</html>`;
		expect(elapsedMs(() => detectCloudflareHtmlError({ status: 403, body: spaces, headers }))).toBeLessThan(
			LINEAR_BUDGET_MS,
		);
		expect(elapsedMs(() => detectCloudflareHtmlError({ status: 403, body: strongs, headers }))).toBeLessThan(
			LINEAR_BUDGET_MS,
		);
	});
});

describe("Bearer token extraction on 401 recovery", () => {
	const emptyAuthContext: AuthContext = { env: async () => undefined, fileExists: async () => false };

	async function setup() {
		const credentials = new InMemoryCredentialStore();
		const refresh = vi.fn(
			async (cred: OAuthCredential): Promise<OAuthCredential> => ({
				...cred,
				access: "refreshed",
				expires: Date.now() + 3_600_000,
			}),
		);
		const auth: ProviderAuth = {
			oauth: {
				name: "Bearer OAuth",
				login: async () => {
					throw new Error("not used");
				},
				refresh,
				toAuth: async (cred) => ({ apiKey: cred.access }),
			},
		};
		await credentials.modify("bearer-provider", async () => ({
			type: "oauth",
			access: "rotated",
			refresh: "r",
			expires: Date.now() + 3_600_000,
		}));
		return { credentials, refresh, provider: { id: "bearer-provider", auth } };
	}

	it("reads the token from a Bearer header, case-insensitively", async () => {
		const { credentials, refresh, provider } = await setup();
		const result = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedAuthorizationHeader: "bearer   stale ",
		});
		expect(result?.auth.apiKey).toBe("rotated");
		expect(refresh).not.toHaveBeenCalled();
	});

	it("treats leading whitespace, line breaks included, like the old `\\s+` match", async () => {
		const { credentials, refresh, provider } = await setup();
		const result = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedAuthorizationHeader: "Bearer\n  stale",
		});
		expect(result?.auth.apiKey).toBe("rotated");
		expect(refresh).not.toHaveBeenCalled();
	});

	it("ignores a token with an inner line break and stays linear on whitespace runs", async () => {
		const { credentials, refresh, provider } = await setup();
		const start = performance.now();
		const result = await recoverProviderAuthOnUnauthorized(provider, credentials, emptyAuthContext, {
			failedAuthorizationHeader: `Bearer${" ".repeat(HOSTILE)}\nsta\nle`,
		});
		expect(performance.now() - start).toBeLessThan(LINEAR_BUDGET_MS);
		// No usable failed token: recovery falls through to the locked refresh.
		expect(result?.auth.apiKey).toBe("refreshed");
		expect(refresh).toHaveBeenCalledTimes(1);
	});
});

describe("context overflow detection", () => {
	it("keeps matching the Google input token count message", () => {
		const overflow = (errorMessage: string) =>
			isContextOverflow(fauxAssistantMessage("", { stopReason: "error", errorMessage }));
		expect(overflow("The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)")).toBe(
			true,
		);
		expect(overflow("input token count exceeds the maximum")).toBe(true);
		expect(overflow("input token count is fine")).toBe(false);
	});

	it("stays linear on a long run of repeated prefixes with no match", () => {
		const message = fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: "input token count ".repeat(HOSTILE / 18),
		});
		expect(elapsedMs(() => isContextOverflow(message))).toBeLessThan(LINEAR_BUDGET_MS);
	});
});

describe("leaked reasoning healing", () => {
	it("stays linear on many DSML openers without a closing bracket", () => {
		const hostile = "<|DSML|".repeat(HOSTILE / 7);
		expect(elapsedMs(() => healLeakedReasoningText(hostile))).toBeLessThan(LINEAR_BUDGET_MS);
	});

	it("stays linear on many <think> openers without a closer", () => {
		const hostile = "<think>".repeat(HOSTILE / 7);
		const start = performance.now();
		const healed = healLeakedReasoningText(hostile);
		expect(performance.now() - start).toBeLessThan(LINEAR_BUDGET_MS);
		expect(healed.visibleText).toBe(hostile);
	});
});

describe("sanitizeErrorText", () => {
	it("redacts JWTs and URL secrets as before", () => {
		const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
		expect(sanitizeErrorText(`bad token ${jwt} here`)).toBe("bad token <redacted> here");
		const url = sanitizeErrorText("GET https://u:p@h.example/p?a=1&token=abc&b=2&token=def failed");
		expect(url).toContain("a=1");
		expect(url).toContain("b=2");
		expect(url).not.toContain("abc");
		expect(url).not.toContain("def");
		expect(url).not.toContain("u:p");
	});

	it("stays linear on repeated JWT prefixes without a dot", () => {
		const hostile = "eyJ-".repeat(HOSTILE / 4);
		expect(elapsedMs(() => sanitizeErrorText(hostile))).toBeLessThan(LINEAR_BUDGET_MS);
	});

	it("stays linear on a URL with thousands of sensitive query parameters", () => {
		const query = Array.from({ length: HOSTILE / 13 }, (_, index) => `token_${index}=v`).join("&");
		const hostile = `https://x.example/?${query}`;
		const start = performance.now();
		const sanitized = sanitizeErrorText(hostile, 1000);
		expect(performance.now() - start).toBeLessThan(LINEAR_BUDGET_MS);
		expect(sanitized.startsWith("https://x.example/?token_0=%3Credacted%3E&token_1=%3Credacted%3E")).toBe(true);
	});
});
