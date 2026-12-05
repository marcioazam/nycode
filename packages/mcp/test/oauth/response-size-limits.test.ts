import { describe, expect, it } from "vitest";
import {
	discoverAuthorizationServerMetadata,
	exchangeAuthorizationCode,
	OAuthRegistrationError,
	registerClient,
} from "../../src/oauth/index.ts";

// Responses come from servers the MCP server names, so their size is untrusted.
const PADDING = " ".repeat(2 * 1024 * 1024);

function respond(body: string, status = 200) {
	return async () => new Response(body, { status, headers: { "content-type": "application/json" } });
}

describe("OAuth response size limits", () => {
	it("bounds the body that a failed registration puts into its error", async () => {
		const error = await registerClient("https://idp.example", {
			clientMetadata: { redirect_uris: ["http://127.0.0.1/callback"] },
			fetch: respond(`denied${"x".repeat(1024 * 1024)}`, 400),
		}).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(OAuthRegistrationError);
		expect((error as OAuthRegistrationError).message.length).toBeLessThan(10_000);
		expect((error as OAuthRegistrationError).body.startsWith("denied")).toBe(true);
		expect((error as OAuthRegistrationError).body.length).toBeLessThan(10_000);
	});

	it("rejects a token response larger than the limit", async () => {
		await expect(
			exchangeAuthorizationCode("https://idp.example", {
				clientInformation: { client_id: "c1" },
				code: "code",
				codeVerifier: "verifier",
				redirectUrl: "http://127.0.0.1/callback",
				fetch: respond(`{"access_token":"a","token_type":"Bearer"}${PADDING}`),
			}),
		).rejects.toThrow(/exceeds \d+ bytes/);
	});

	it("bounds the HTTP error body a token request puts into its error", async () => {
		const error = await exchangeAuthorizationCode("https://idp.example", {
			clientInformation: { client_id: "c1" },
			code: "code",
			codeVerifier: "verifier",
			redirectUrl: "http://127.0.0.1/callback",
			fetch: respond(`down${"x".repeat(1024 * 1024)}`, 503),
		}).catch((caught: unknown) => caught);
		expect((error as Error).message).toMatch(/^HTTP 503: down/);
		expect((error as Error).message.length).toBeLessThan(10_000);
	});

	it("rejects authorization server metadata larger than the limit", async () => {
		const metadata = {
			issuer: "https://idp.example",
			authorization_endpoint: "https://idp.example/authorize",
			token_endpoint: "https://idp.example/token",
			response_types_supported: ["code"],
		};
		await expect(
			discoverAuthorizationServerMetadata("https://idp.example", {
				fetch: respond(`${JSON.stringify(metadata)}${PADDING}`),
			}),
		).rejects.toThrow(/exceeds \d+ bytes/);
	});
});
