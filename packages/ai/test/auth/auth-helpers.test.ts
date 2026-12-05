import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultProviderAuthContext } from "../../src/auth/context.ts";
import { envApiKeyAuth, lazyOAuth } from "../../src/auth/helpers.ts";
import type { AuthContext, OAuthAuth, OAuthCredential } from "../../src/auth/types.ts";

const neverAbortedSignal = new AbortController().signal;
const credential: OAuthCredential = { type: "oauth", access: "access", refresh: "refresh", expires: 1 };
const flow: OAuthAuth = {
	name: "Flow",
	login: async () => credential,
	refresh: async (current) => current,
	toAuth: async (current) => ({ apiKey: current.access }),
};

function envContext(values: Record<string, string>): AuthContext {
	return {
		env: async (name) => values[name],
		fileExists: async () => false,
	};
}

describe("lazyOAuth", () => {
	it("loads the flow once and reuses it", async () => {
		let loads = 0;
		const auth = lazyOAuth({
			name: "Flow",
			load: async () => {
				loads += 1;
				return flow;
			},
		});

		await auth.toAuth(credential);
		await auth.toAuth(credential);
		expect(loads).toBe(1);
	});

	// U06-F2G-007: a failed load was cached, so every later call replayed the first rejection.
	it("retries after a failed load instead of replaying the failure", async () => {
		let loads = 0;
		const auth = lazyOAuth({
			name: "Flow",
			load: async () => {
				loads += 1;
				if (loads === 1) throw new Error("chunk failed to load");
				return flow;
			},
		});

		await expect(auth.toAuth(credential)).rejects.toThrow("chunk failed to load");
		await expect(auth.toAuth(credential)).resolves.toEqual({ apiKey: "access" });
		expect(loads).toBe(2);
	});

	it("leaves out the optional labels it was not given", () => {
		const keys = Object.keys(lazyOAuth({ name: "Flow", load: async () => flow }));
		expect(keys).not.toContain("isSubscription");
		expect(keys).not.toContain("loginLabel");

		const labelled = lazyOAuth({ name: "Flow", isSubscription: true, loginLabel: "Sign in", load: async () => flow });
		expect(labelled).toMatchObject({ isSubscription: true, loginLabel: "Sign in" });
	});
});

describe("envApiKeyAuth", () => {
	const auth = envApiKeyAuth("Example API key", ["EXAMPLE_KEY", "EXAMPLE_FALLBACK_KEY"]);

	it("prefers the stored key and carries its provider env", async () => {
		const result = await auth.resolve({
			ctx: envContext({ EXAMPLE_KEY: "from-env" }),
			credential: { type: "api_key", key: "stored", env: { REGION: "eu" } },
			signal: neverAbortedSignal,
		});
		expect(result).toEqual({ auth: { apiKey: "stored" }, env: { REGION: "eu" }, source: "stored credential" });
	});

	it("leaves out env when the stored credential has none", async () => {
		const result = await auth.resolve({
			ctx: envContext({}),
			credential: { type: "api_key", key: "stored" },
			signal: neverAbortedSignal,
		});
		expect(Object.keys(result ?? {})).not.toContain("env");
	});

	it("falls back to the first env var that is set, in order", async () => {
		const result = await auth.resolve({
			ctx: envContext({ EXAMPLE_FALLBACK_KEY: "second" }),
			signal: neverAbortedSignal,
		});
		expect(result).toEqual({ auth: { apiKey: "second" }, source: "EXAMPLE_FALLBACK_KEY" });
		await expect(auth.resolve({ ctx: envContext({}), signal: neverAbortedSignal })).resolves.toBeUndefined();
	});
});

describe("defaultProviderAuthContext", () => {
	let root: string | undefined;

	afterEach(async () => {
		vi.unstubAllEnvs();
		if (root) await rm(root, { recursive: true });
		root = undefined;
	});

	it("ignores unset and blank environment variables", async () => {
		vi.stubEnv("AUTH_CONTEXT_TEST_SET", "value");
		vi.stubEnv("AUTH_CONTEXT_TEST_BLANK", "   ");
		const ctx = defaultProviderAuthContext();
		await expect(ctx.env("AUTH_CONTEXT_TEST_SET")).resolves.toBe("value");
		await expect(ctx.env("AUTH_CONTEXT_TEST_BLANK")).resolves.toBeUndefined();
		await expect(ctx.env("AUTH_CONTEXT_TEST_UNSET")).resolves.toBeUndefined();
	});

	// U06-F2G-008: `~name` resolved to the home directory with `name` glued on, a path of someone else's naming.
	it("expands `~` and `~/` to the home directory and nothing else", async () => {
		root = await mkdtemp(join(tmpdir(), "auth-context-"));
		const home = join(root, "home");
		await mkdir(home);
		await writeFile(join(home, "present"), "");
		await writeFile(`${home}-sibling`, "");
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		const ctx = defaultProviderAuthContext();

		await expect(ctx.fileExists("~")).resolves.toBe(true);
		await expect(ctx.fileExists("~/present")).resolves.toBe(true);
		await expect(ctx.fileExists("~/missing")).resolves.toBe(false);
		await expect(ctx.fileExists("~-sibling")).resolves.toBe(false);
		await expect(ctx.fileExists(join(home, "present"))).resolves.toBe(true);
	});
});
