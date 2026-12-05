import { afterEach, describe, expect, it, vi } from "vitest";
import { stream as streamOpenAICodexResponses } from "../../../src/api/openai-codex/openai-codex-responses.ts";
import { anthropicOAuth } from "../../../src/auth/oauth/authorization-code/anthropic.ts";
import { openaiChatGPTOAuth } from "../../../src/auth/oauth/authorization-code/openai-chatgpt.ts";
import { kimiCodingOAuth } from "../../../src/auth/oauth/device-code/kimi-coding.ts";
import { xaiOAuth } from "../../../src/auth/oauth/device-code/xai.ts";
import { openaiCodexOAuth } from "../../../src/auth/oauth/openai-codex.ts";
import { createRadiusOAuth } from "../../../src/auth/oauth/radius.ts";
import {
	isPositiveFiniteSeconds,
	redactOAuthText,
	stringifyRedactedOAuthPayload,
	validateOAuthTokenResponse,
} from "../../../src/auth/oauth/token-validation.ts";
import type { OAuthCredential } from "../../../src/auth/types.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { decodeBase64UrlUtf8, decodeJwtPayload } from "../../../src/utils/oauth/jwt.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function createBase64UrlJwt(payload: unknown): string {
	const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString("base64url");
	const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	return `${header}.${body}.sig_test`;
}

describe("JWT Base64URL and UTF-8 decoding (Achado 23)", () => {
	it("decodes unpadded Base64URL segments containing '-' and '_' and multi-byte UTF-8 across Node and Web paths", () => {
		// Bytes 0xfb 0xff 0xbf encode to '-_-_' in Base64URL (+/_/ in standard Base64).
		const rawClaims = {
			sub: "usr_utf8_é_日本語_🚀",
			marker: "subjects?_d=1>>2",
			"https://api.openai.com/auth": {
				chatgpt_account_id: "acct_utf8_SãoPaulo_01",
			},
		};
		const segmentBase64Url = Buffer.from(JSON.stringify(rawClaims), "utf8").toString("base64url");
		expect(segmentBase64Url.endsWith("=")).toBe(false);

		const decodedNode = decodeBase64UrlUtf8(segmentBase64Url);
		const decodedWeb = decodeBase64UrlUtf8(segmentBase64Url, { preferWebFallback: true });
		expect(decodedNode).toBe(JSON.stringify(rawClaims));
		expect(decodedWeb).toBe(JSON.stringify(rawClaims));

		const jwt = `eyJhbGciOiJSUzI1NiJ9.${segmentBase64Url}.signature`;
		expect(decodeJwtPayload(jwt)).toEqual(rawClaims);
		expect(decodeJwtPayload(jwt, { preferWebFallback: true })).toEqual(rawClaims);
	});

	it("handles standard padded Base64 segments and rejects malformed segments or non-object payloads", () => {
		const claims = { role: "admin", org: "org_123" };
		const standardBase64 = Buffer.from(JSON.stringify(claims), "utf8").toString("base64");
		const jwt = `aaa.${standardBase64}.bbb`;

		expect(decodeJwtPayload(jwt)).toEqual(claims);
		expect(decodeJwtPayload(jwt, { preferWebFallback: true })).toEqual(claims);

		// Invalid Base64 length mod 4 === 1
		expect(decodeBase64UrlUtf8("abcde")).toBeNull();
		expect(decodeBase64UrlUtf8("abcde", { preferWebFallback: true })).toBeNull();

		// Malformed JWT structure or non-object JSON
		expect(decodeJwtPayload("not-a-jwt")).toBeNull();
		expect(decodeJwtPayload("a.b.c.d")).toBeNull();
		const arrayJwt = `aaa.${Buffer.from("[1,2,3]", "utf8").toString("base64url")}.bbb`;
		expect(decodeJwtPayload(arrayJwt)).toBeNull();
		const stringJwt = `aaa.${Buffer.from('"plain"', "utf8").toString("base64url")}.bbb`;
		expect(decodeJwtPayload(stringJwt)).toBeNull();
	});

	it("extracts chatgpt_account_id from unpadded Base64URL JWT with multi-byte UTF-8 claims in Codex stream", async () => {
		const token = createBase64UrlJwt({
			name: "Márcio — 東京",
			"https://api.openai.com/auth": {
				chatgpt_account_id: "acct_base64url_ok",
			},
		});
		let capturedAccountHeader: string | null = null;
		const encoder = new TextEncoder();

		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: string | URL, init?: RequestInit) => {
				const headers = new Headers(init?.headers);
				capturedAccountHeader = headers.get("chatgpt-account-id");
				const sse = [
					`data: ${JSON.stringify({
						type: "response.completed",
						response: {
							id: "resp_jwt",
							status: "completed",
							usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
						},
					})}`,
					"",
					"",
				].join("\n");
				return new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(encoder.encode(sse));
							controller.close();
						},
					}),
					{ status: 200, headers: { "content-type": "text/event-stream" } },
				);
			}),
		);

		const model: Model<"openai-codex-responses"> = {
			id: "gpt-5.1-codex",
			name: "GPT-5.1 Codex",
			api: "openai-codex-responses",
			provider: "openai-codex",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 400000,
			maxTokens: 128000,
		};

		const message = await streamOpenAICodexResponses(
			model,
			normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }),
			{ apiKey: token, transport: "sse" },
		).result();

		expect(message.stopReason).toBe("stop");
		expect(capturedAccountHeader).toBe("acct_base64url_ok");
	});
});

describe("RFC 6749 OAuth validation and token secret redaction (Achado 30)", () => {
	const baseCredential: OAuthCredential = {
		type: "oauth",
		access: "old_access_secret_value",
		refresh: "prev_refresh_secret_value",
		expires: Date.now() - 1_000,
		accountId: "acct_existing",
	};

	it("validates positive finite expires_in and falls back to previousRefreshToken when omitted", () => {
		expect(isPositiveFiniteSeconds(3600)).toBe(true);
		expect(isPositiveFiniteSeconds(0)).toBe(false);
		expect(isPositiveFiniteSeconds(-5)).toBe(false);
		expect(isPositiveFiniteSeconds(Number.NaN)).toBe(false);
		expect(isPositiveFiniteSeconds(Number.POSITIVE_INFINITY)).toBe(false);
		expect(isPositiveFiniteSeconds("3600")).toBe(false);
		expect(isPositiveFiniteSeconds(undefined)).toBe(false);

		const validated = validateOAuthTokenResponse(
			{ access_token: "new_access_tok", expires_in: 1800 },
			{
				provider: "TestOAuth",
				operation: "refresh",
				previousRefreshToken: "kept_refresh_tok",
			},
		);
		expect(validated).toEqual({
			accessToken: "new_access_tok",
			refreshToken: "kept_refresh_tok",
			expiresInSeconds: 1800,
		});
	});

	it("redacts access_token, refresh_token, id_token, and api_key in error payloads and free-form text", () => {
		const rawPayload = {
			access_token: "secret_access_123",
			refresh_token: "secret_refresh_456",
			id_token: "secret_id_789",
			api_key: "secret_apikey_000",
			expires_in: 0,
		};
		const serialized = stringifyRedactedOAuthPayload(rawPayload);
		expect(serialized).not.toContain("secret_access_123");
		expect(serialized).not.toContain("secret_refresh_456");
		expect(serialized).not.toContain("secret_id_789");
		expect(serialized).not.toContain("secret_apikey_000");
		expect(serialized).toContain("[REDACTED]");

		const malformedErrorText =
			'Upstream failure: {"access_token":"leak_a","refresh_token":"leak_r"} header Bearer leak_bearer_xyz refresh_token=leak_form_tok';
		const cleaned = redactOAuthText(malformedErrorText);
		expect(cleaned).not.toContain("leak_a");
		expect(cleaned).not.toContain("leak_r");
		expect(cleaned).not.toContain("leak_bearer_xyz");
		expect(cleaned).not.toContain("leak_form_tok");

		// The validation error names the bad fields and carries no payload value at all.
		let validationMessage = "";
		try {
			validateOAuthTokenResponse(rawPayload, { provider: "TestOAuth", operation: "refresh" });
		} catch (error) {
			validationMessage = (error as Error).message;
		}
		expect(validationMessage).toBe("TestOAuth token refresh response missing fields: expires_in");
		for (const secret of ["secret_access_123", "secret_refresh_456", "secret_id_789", "secret_apikey_000"]) {
			expect(validationMessage).not.toContain(secret);
		}
	});

	// U06-F2G-003: a sensitive key holding an object or array kept its contents; the device and PKCE secrets were not keys.
	it("redacts a sensitive key whatever the type of its value", () => {
		const serialized = stringifyRedactedOAuthPayload({
			token: { access_token: "nested_leak_1", extra: "nested_leak_2" },
			refresh_token: ["array_leak_1"],
			id_token: 12345,
			access_token: "",
			client_secret: null,
		});
		for (const leak of ["nested_leak_1", "nested_leak_2", "array_leak_1", "12345"]) {
			expect(serialized).not.toContain(leak);
		}
		expect(JSON.parse(serialized)).toEqual({
			token: "[REDACTED]",
			refresh_token: "[REDACTED]",
			id_token: "[REDACTED]",
			access_token: "",
			client_secret: null,
		});
	});

	it("redacts authorization codes, PKCE verifiers and device codes in payloads and text", () => {
		const serialized = stringifyRedactedOAuthPayload({
			authorization_code: "leak_auth_code",
			code_verifier: "leak_verifier",
			device_code: "leak_device_code",
			device_auth_id: "leak_device_auth_id",
			user_code: "ABCD-1234",
		});
		for (const leak of ["leak_auth_code", "leak_verifier", "leak_device_code", "leak_device_auth_id"]) {
			expect(serialized).not.toContain(leak);
		}
		expect(serialized).toContain("ABCD-1234");

		const json = redactOAuthText('{"authorization_code":"leak_a","code_verifier":"leak_b"} truncated');
		expect(json).not.toContain("leak_a");
		expect(json).not.toContain("leak_b");
		const form = redactOAuthText("code_verifier=leak_c&device_code=leak_d&authorization_code=leak_e&grant_type=x");
		for (const leak of ["leak_c", "leak_d", "leak_e"]) expect(form).not.toContain(leak);
		expect(form).toContain("grant_type=x");
	});

	it("preserves previous refresh_token on RFC 6749 §6 refresh across OpenAI Codex, Anthropic, Radius, Kimi, and xAI", async () => {
		const signal = new AbortController().signal;
		const codexJwt = createBase64UrlJwt({
			"https://api.openai.com/auth": { chatgpt_account_id: "acct_refreshed" },
		});

		// 1. OpenAI Codex OAuth refresh omits refresh_token
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: codexJwt, expires_in: 3600 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		const refreshedCodex = await openaiCodexOAuth.refresh(baseCredential, signal);
		expect(refreshedCodex.access).toBe(codexJwt);
		expect(refreshedCodex.refresh).toBe("prev_refresh_secret_value");
		expect(Number.isFinite(refreshedCodex.expires)).toBe(true);

		// 2. Anthropic OAuth refresh omits refresh_token
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: "anth_new_access", expires_in: 3600 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		const refreshedAnthropic = await anthropicOAuth.refresh(baseCredential, signal);
		expect(refreshedAnthropic.access).toBe("anth_new_access");
		expect(refreshedAnthropic.refresh).toBe("prev_refresh_secret_value");

		// 3. Radius OAuth refresh omits refresh_token
		const radiusOAuth = createRadiusOAuth({ gateway: "https://radius.example.test", name: "Radius Test" });
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: "radius_new_access", expires_in: 3600 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		const refreshedRadius = await radiusOAuth.refresh(baseCredential, signal);
		expect(refreshedRadius.access).toBe("radius_new_access");
		expect(refreshedRadius.refresh).toBe("prev_refresh_secret_value");

		// 4. Kimi Coding OAuth refresh omits refresh_token
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: "kimi_new_access", expires_in: 3600 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		const refreshedKimi = await kimiCodingOAuth.refresh(baseCredential, signal);
		expect(refreshedKimi.access).toBe("kimi_new_access");
		expect(refreshedKimi.refresh).toBe("prev_refresh_secret_value");

		// 5. xAI OAuth refresh omits refresh_token and defaults missing expires_in to 3600s
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: "xai_new_access" }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		const refreshedXai = await xaiOAuth.refresh(baseCredential, signal);
		expect(refreshedXai.access).toBe("xai_new_access");
		expect(refreshedXai.refresh).toBe("prev_refresh_secret_value");
		expect(refreshedXai.expires).toBeGreaterThan(Date.now());
	});

	it("rejects non-positive or missing expires_in and never leaks raw tokens in thrown OAuth errors", async () => {
		const signal = new AbortController().signal;

		for (const badExpiresIn of [undefined, 0, -60, "NaN"]) {
			vi.stubGlobal(
				"fetch",
				vi.fn(
					async () =>
						new Response(
							JSON.stringify({
								access_token: "leaked_access_value_999",
								refresh_token: "leaked_refresh_value_888",
								id_token: "leaked_id_value_777",
								expires_in: badExpiresIn,
							}),
							{ status: 200, headers: { "content-type": "application/json" } },
						),
				),
			);

			let caughtMessage = "";
			try {
				await openaiCodexOAuth.refresh(baseCredential, signal);
			} catch (error) {
				caughtMessage = error instanceof Error ? error.message : String(error);
			}
			expect(caughtMessage).toContain("missing fields");
			expect(caughtMessage).toContain("expires_in");
			expect(caughtMessage).not.toContain("leaked_access_value_999");
			expect(caughtMessage).not.toContain("leaked_refresh_value_888");
			expect(caughtMessage).not.toContain("leaked_id_value_777");
		}

		// xAI rejects explicit 0 or negative expires_in
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ access_token: "xai_tok", expires_in: 0 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
			),
		);
		await expect(xaiOAuth.refresh(baseCredential, signal)).rejects.toThrow(/expires_in/);

		// OpenAI ChatGPT direct OAuth still requires explicit refresh_token rotation and redacts HTTP errors
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							error: "invalid_grant",
							refresh_token: "chatgpt_secret_refresh_token",
						}),
						{ status: 400, headers: { "content-type": "application/json" } },
					),
			),
		);
		let chatGptError = "";
		try {
			await openaiChatGPTOAuth.refresh({ ...baseCredential, clientId: "client_123" }, signal);
		} catch (error) {
			chatGptError = error instanceof Error ? error.message : String(error);
		}
		expect(chatGptError).toContain("invalid_grant");
		expect(chatGptError).not.toContain("chatgpt_secret_refresh_token");
	});
});
