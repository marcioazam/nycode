import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateOAuthState, generatePKCE } from "../../../../src/auth/oauth/authorization-code/pkce.ts";

const BASE64URL_256_BITS = /^[A-Za-z0-9_-]{43}$/;

describe("generatePKCE", () => {
	it("derives the S256 challenge from a 256-bit base64url verifier", async () => {
		const { verifier, challenge } = await generatePKCE();
		expect(verifier).toMatch(BASE64URL_256_BITS);
		expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
	});

	it("returns a new pair on every call", async () => {
		const pairs = await Promise.all(Array.from({ length: 20 }, () => generatePKCE()));
		expect(new Set(pairs.map((pair) => pair.verifier)).size).toBe(20);
	});
});

describe("generateOAuthState", () => {
	it("is 256 bits of base64url, different on every call", () => {
		const states = Array.from({ length: 20 }, () => generateOAuthState());
		for (const state of states) expect(state).toMatch(BASE64URL_256_BITS);
		expect(new Set(states).size).toBe(20);
	});
});
