import type { Provider } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { ModelRuntime } from "../../../../src/core/models/model-runtime.ts";
import { InMemoryCodingAgentModelsStore } from "../../../../src/core/models/models-store.ts";

function createProbeProvider(observedAllowNetwork: boolean[]): Provider {
	return {
		id: "offline-probe",
		name: "Offline Probe",
		auth: {
			apiKey: {
				name: "Test API key",
				resolve: async () => ({ auth: { apiKey: "test-key" } }),
			},
		},
		getModels: () => [],
		refreshModels: async (context) => {
			observedAllowNetwork.push(context.allowNetwork);
		},
		stream: () => {
			throw new Error("not implemented");
		},
		streamSimple: () => {
			throw new Error("not implemented");
		},
	};
}

async function probeNetworkRefreshForEnv(value: string | undefined): Promise<boolean> {
	vi.stubEnv("NYCODE_OFFLINE", value);
	const runtime = await ModelRuntime.create({
		credentials: AuthStorage.inMemory({ "offline-probe": { type: "api_key", key: "test-key" } }),
		modelsPath: null,
		modelsStore: new InMemoryCodingAgentModelsStore(),
		refreshOnCreate: false,
	});
	const observed: boolean[] = [];
	runtime.registerNativeProvider(createProbeProvider(observed));
	await vi.waitFor(() => expect(observed).toEqual([false]));
	observed.length = 0;
	const result = await runtime.refresh({ providers: ["offline-probe"] });
	expect(result.errors.size).toBe(0);
	return observed.includes(true);
}

describe("ModelRuntime NYCODE_OFFLINE parsing (S01B1-003)", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		["0", true],
		["false", true],
		["FALSE", true],
		["no", true],
		["off", true],
		["", true],
		[undefined, true],
	])("enables catalog networking when NYCODE_OFFLINE=%j", async (envValue, expected) => {
		expect(await probeNetworkRefreshForEnv(envValue)).toBe(expected);
	});

	it.each([
		["1", false],
		["true", false],
		["TRUE", false],
		["yes", false],
		["YES", false],
	])("disables catalog networking when NYCODE_OFFLINE=%j", async (envValue, expected) => {
		expect(await probeNetworkRefreshForEnv(envValue)).toBe(expected);
	});
});
