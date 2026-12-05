import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelConfig } from "../../../src/core/models/model-config.ts";
import { composeModelProvider, normalizeBearerToken } from "../../../src/core/providers/provider-composer.ts";

let tempDir: string | undefined;

afterEach(() => {
	vi.unstubAllEnvs();
	if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true });
	tempDir = undefined;
});

async function loadConfig(providers: Record<string, unknown>): Promise<ModelConfig> {
	tempDir = join(tmpdir(), `nycode-provider-composer-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
	const file = join(tempDir, "models.json");
	writeFileSync(file, JSON.stringify({ providers }));
	return ModelConfig.load(file);
}

describe("provider-composer", () => {
	it("omits unset optional keys on composed models and providers instead of setting undefined properties", async () => {
		const config = await loadConfig({
			custom: {
				baseUrl: "https://custom.example.test/v1",
				api: "openai-completions",
				apiKey: "literal-key",
				models: [{ id: "m1", headers: { "X-Raw": "$UNRESOLVED_HEADER" } }],
			},
		});
		const provider = composeModelProvider("custom", undefined, config, undefined);
		const composedModel = provider.getModels()[0];
		expect(composedModel).toBeDefined();
		expect(composedModel && "headers" in composedModel).toBe(false);
		expect(composedModel && "thinkingLevelMap" in composedModel).toBe(false);
		expect(composedModel && "inputLimits" in composedModel).toBe(false);
		expect("headers" in provider).toBe(false);
		expect("refreshModels" in provider).toBe(false);
		expect("filterModels" in provider).toBe(false);
	});

	it("strips raw headers from extension models and ignores non-string OAuth credential.env values", async () => {
		vi.stubEnv("FALLBACK_HEADER", "from-process-env");
		const config = await loadConfig({
			"ext-oauth": {
				headers: {
					"X-Tenant": "$TENANT_ID",
					"X-Fallback": "$FALLBACK_HEADER",
				},
			},
		});
		const provider = composeModelProvider("ext-oauth", undefined, config, {
			baseUrl: "https://ext.example.test/v1",
			api: "openai-completions",
			models: [
				{
					id: "ext-model",
					name: "Ext Model",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 32000,
					maxTokens: 4096,
					headers: { "X-Model": "$TENANT_ID" },
				},
			],
			oauth: {
				name: "Ext OAuth",
				login: async () => ({ access: "acc", refresh: "ref", expires: Date.now() + 60_000 }),
				refreshToken: async (cred) => cred,
				getApiKey: (cred) => cred.access,
			},
			authHeader: true,
		});

		const extModel = provider.getModels()[0];
		expect(extModel && "headers" in extModel).toBe(false);

		const auth = await provider.auth.oauth?.toAuth({
			type: "oauth",
			access: "Bearer  Bearer\t tok-123\r\n",
			refresh: "ref-secret",
			expires: Date.now() + 60_000,
			env: { TENANT_ID: "tenant-a", FALLBACK_HEADER: 12345 },
		});
		expect(auth).toEqual({
			apiKey: "Bearer  Bearer\t tok-123\r\n",
			headers: {
				"X-Tenant": "tenant-a",
				"X-Fallback": "from-process-env",
				Authorization: "Bearer tok-123",
			},
		});
	});

	it("normalizes bearer tokens and rejects control-only keys without leaking raw input", async () => {
		expect(normalizeBearerToken("  Bearer   bearer sk-abc\r\n\t ")).toBe("sk-abc");
		const config = await loadConfig({});
		const provider = composeModelProvider("ext-bad-token", undefined, config, {
			baseUrl: "https://ext.example.test/v1",
			api: "openai-completions",
			authHeader: true,
			oauth: {
				name: "Bad Token OAuth",
				login: async () => ({ access: "   \r\n", refresh: "ref-secret", expires: Date.now() + 60_000 }),
				refreshToken: async (cred) => cred,
				getApiKey: (cred) => cred.access,
			},
			models: [
				{
					id: "m",
					name: "M",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 8000,
					maxTokens: 1000,
				},
			],
		});

		await expect(
			provider.auth.oauth?.toAuth({
				type: "oauth",
				access: "Bearer   \r\n\t",
				refresh: "super-secret-refresh",
				expires: Date.now() + 60_000,
			}),
		).rejects.toThrow("authHeader requires a resolved API key");
	});

	it("ignores Object.prototype keys when looking up modelOverrides", async () => {
		const config = await loadConfig({
			"proto-test": {
				baseUrl: "https://proto.example.test/v1",
				api: "openai-completions",
				apiKey: "literal-key",
				models: [{ id: "toString" }, { id: "constructor" }],
				modelOverrides: {},
			},
		});
		const provider = composeModelProvider("proto-test", undefined, config, undefined);
		expect(provider.getModels().map((m) => m.id)).toEqual(["toString", "constructor"]);
	});
});
