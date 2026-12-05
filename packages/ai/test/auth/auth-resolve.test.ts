import { describe, expect, it } from "vitest";
import { resolveProviderAuth } from "../../src/auth/resolve.ts";
import type { AuthContext, CredentialStore, ProviderAuth } from "../../src/auth/types.ts";

function emptyCredentialStore(): CredentialStore {
	return {
		async read() {
			return undefined;
		},
		async list() {
			return [];
		},
		async modify() {
			return undefined;
		},
		async delete() {},
	};
}

function ambientAuthContext(values: Record<string, string>): AuthContext {
	return {
		async env(name) {
			return Object.hasOwn(values, name) ? values[name] : undefined;
		},
		async fileExists() {
			return false;
		},
	};
}

describe("resolveProviderAuth env overrides", () => {
	it("respects explicit empty-string env overrides over ambient values", async () => {
		const seen: Record<string, string | undefined> = {};
		const auth: ProviderAuth = {
			apiKey: {
				name: "Test API key",
				async resolve({ ctx }) {
					seen.TEST_KEY = await ctx.env("TEST_KEY");
					seen.OTHER_KEY = await ctx.env("OTHER_KEY");
					return { auth: seen.TEST_KEY === undefined ? {} : { apiKey: seen.TEST_KEY } };
				},
			},
		};

		const result = await resolveProviderAuth(
			{ id: "test-provider", auth },
			emptyCredentialStore(),
			ambientAuthContext({ TEST_KEY: "ambient", OTHER_KEY: "kept" }),
			{ env: { TEST_KEY: "" } },
		);

		expect(seen.TEST_KEY).toBe("");
		expect(seen.OTHER_KEY).toBe("kept");
		expect(result?.auth.apiKey).toBe("");
	});

	it("does not return Object.prototype properties as env overrides", async () => {
		let value: string | undefined;
		const auth: ProviderAuth = {
			apiKey: {
				name: "Test API key",
				async resolve({ ctx }) {
					value = await ctx.env("toString");
					return { auth: value === undefined ? {} : { apiKey: value } };
				},
			},
		};

		await resolveProviderAuth(
			{ id: "test-provider", auth },
			emptyCredentialStore(),
			ambientAuthContext({ toString: "ambient-value" }),
			{ env: {} },
		);

		expect(value).toBe("ambient-value");
	});
});
