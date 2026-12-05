import { describe, expect, it } from "vitest";
import { exchangeAuthorizationCode, refreshAuthorization } from "../../src/oauth/index.ts";

// A token endpoint that echoes the request into its error must not put the credentials it was sent into the error
// message, which reaches logs and the model's context.
const REFRESH_TOKEN = "rt/secret+value=1";
const CODE = "auth-code-secret";
const VERIFIER = "pkce-verifier-secret";
const CLIENT_SECRET = "client-secret-value";

function echo(status: number, render: (body: string) => string, type = "text/plain") {
	return async (_url: string | URL | Request, init?: RequestInit) =>
		new Response(render(String(init?.body)), { status, headers: { "content-type": type } });
}

function messageOf(promise: Promise<unknown>): Promise<string> {
	return promise.then(
		() => "resolved",
		(error: unknown) => (error as Error).message,
	);
}

describe("token request errors", () => {
	it("redact the refresh token a server echoes in an HTTP error body", async () => {
		const message = await messageOf(
			refreshAuthorization("https://idp.example", {
				clientInformation: { client_id: "c1" },
				refreshToken: REFRESH_TOKEN,
				fetch: echo(500, (body) => `bad request: ${body} raw=${REFRESH_TOKEN}`),
			}),
		);
		expect(message).toMatch(/^HTTP 500: bad request: /);
		expect(message).toContain("[redacted]");
		expect(message).not.toContain(REFRESH_TOKEN);
		expect(message).not.toContain(encodeURIComponent(REFRESH_TOKEN));
	});

	it("redact the refresh token a server echoes in error_description", async () => {
		const message = await messageOf(
			refreshAuthorization("https://idp.example", {
				clientInformation: { client_id: "c1" },
				refreshToken: REFRESH_TOKEN,
				fetch: echo(
					400,
					() => JSON.stringify({ error: "invalid_grant", error_description: `unknown token ${REFRESH_TOKEN}` }),
					"application/json",
				),
			}),
		);
		expect(message).toBe("unknown token [redacted]");
	});

	it("redact the code, verifier and client secret of a code exchange", async () => {
		const message = await messageOf(
			exchangeAuthorizationCode("https://idp.example", {
				clientInformation: { client_id: "c1", client_secret: CLIENT_SECRET },
				metadata: {
					issuer: "https://idp.example",
					authorization_endpoint: "https://idp.example/authorize",
					token_endpoint: "https://idp.example/token",
					response_types_supported: ["code"],
					token_endpoint_auth_methods_supported: ["client_secret_post"],
				},
				code: CODE,
				codeVerifier: VERIFIER,
				redirectUrl: "http://127.0.0.1/callback",
				fetch: echo(502, (body) => body),
			}),
		);
		expect(message).toMatch(/^HTTP 502: /);
		for (const secret of [CODE, VERIFIER, CLIENT_SECRET]) expect(message).not.toContain(secret);
		expect(message).toContain("client_id=c1");
	});
});
