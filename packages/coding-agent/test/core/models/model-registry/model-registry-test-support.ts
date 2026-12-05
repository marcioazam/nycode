// The temporary models.json and auth storage (set before and removed after each test) and config writers shared by the ModelRegistry tests of this directory.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeContext } from "@nycode/ai";
import type { Api, Model } from "@nycode/ai/compat";
import { afterEach, beforeEach, vi } from "vitest";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import {
	clearApiKeyCache,
	type ModelRegistry,
	type ProviderConfigInput,
} from "../../../../src/core/models/model-registry.ts";

export let tempDir: string;

export let modelsJsonPath: string;

export let authStorage: AuthStorage;

beforeEach(() => {
	tempDir = join(tmpdir(), `nycode-test-model-registry-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
	modelsJsonPath = join(tempDir, "models.json");
	authStorage = AuthStorage.inMemory();
});

afterEach(() => {
	if (tempDir && existsSync(tempDir)) {
		rmSync(tempDir, { recursive: true });
	}
	clearApiKeyCache();
	vi.restoreAllMocks();
});

/** Create minimal provider config  */
export function providerConfig(
	baseUrl: string,
	models: Array<{ id: string; name?: string }>,
	api: string = "anthropic-messages",
): ProviderConfigInput {
	return {
		baseUrl,
		apiKey: "test-key",
		api: api as Api,
		models: models.map((m) => ({
			id: m.id,
			name: m.name ?? m.id,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100000,
			maxTokens: 8000,
		})),
	};
}

export function writeModelsJson(providers: Record<string, ReturnType<typeof providerConfig>>) {
	writeFileSync(modelsJsonPath, JSON.stringify({ providers }));
}

export function getModelsForProvider(registry: ModelRegistry, provider: string) {
	return registry.getAll().filter((m) => m.provider === provider);
}

export function toShPath(value: string): string {
	let result = "";
	for (const character of value) {
		if (character === "\\") result += "/";
		else if (character === '"') result += '\\"';
		else result += character;
	}
	return result;
}

/** Create a baseUrl-only override (no custom models) */
export function overrideConfig(baseUrl: string, headers?: Record<string, string>) {
	return { baseUrl, ...(headers && { headers }) };
}

/** Write raw providers config (for mixed override/replacement scenarios) */
export function writeRawModelsJson(providers: Record<string, unknown>) {
	writeFileSync(modelsJsonPath, JSON.stringify({ providers }));
}

export const openAiModel: Model<Api> = {
	id: "test-openai-model",
	name: "Test OpenAI Model",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 4096,
};

export const emptyContext = normalizeContext({
	messages: [],
});
