import assert from "node:assert/strict";
import { type Api, fauxAssistantMessage, type Model } from "@nycode/ai";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { SessionStartEvent } from "../../../src/core/extensions/types.ts";
import type { ModelRegistry } from "../../../src/core/models/model-registry.ts";
import type { VirtualModelDefinition } from "../../../src/core/models/virtual-models.ts";
import fallbackChainsExtension, {
	createFallbackVirtualModel,
	type FallbackExtensionAPI,
	type FallbackExtensionContext,
	isFallbackChainsBlocked,
	parseModelSelector,
} from "../../../src/extensions/fallback-chains/index.ts";

function makeModel(provider: string, id: string, contextWindow = 200_000): Model<Api> {
	return {
		id,
		name: `${provider}/${id}`,
		api: "anthropic-messages",
		provider,
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: 8192,
	};
}

function makeRegistry(
	models: Model<Api>[],
	authIds: ReadonlySet<string>,
): Pick<ModelRegistry, "find" | "hasConfiguredAuth"> {
	return {
		find: (provider, id) => models.find((m) => m.provider === provider && m.id === id),
		hasConfiguredAuth: (model) => authIds.has(`${model.provider}/${model.id}`),
	};
}

describe("parseModelSelector", () => {
	test("splits only on first slash and falls back to defaultProvider when slash is missing, leading, or trailing", () => {
		expect(parseModelSelector("anthropic/claude-opus-4-6")).toEqual({
			provider: "anthropic",
			id: "claude-opus-4-6",
		});
		expect(parseModelSelector("openrouter/anthropic/claude-sonnet")).toEqual({
			provider: "openrouter",
			id: "anthropic/claude-sonnet",
		});
		expect(parseModelSelector("  coding-main  ")).toEqual({ provider: "virtual", id: "coding-main" });
		expect(parseModelSelector("/leading", "custom")).toEqual({ provider: "custom", id: "/leading" });
		expect(parseModelSelector("trailing/", "custom")).toEqual({ provider: "custom", id: "trailing/" });
	});

	test("property: provider/id roundtrip preserves first-slash split and trims whitespace", () => {
		const segment = fc.stringMatching(/^[a-z0-9._-]{1,12}$/);
		fc.assert(
			fc.property(segment, segment, fc.option(segment, { nil: undefined }), (provider, head, tail) => {
				const id = tail === undefined ? head : `${head}/${tail}`;
				const parsed = parseModelSelector(`  ${provider}/${id}  `, "fallback");
				expect(parsed).toEqual({ provider, id });
			}),
		);
	});
});

describe("isFallbackChainsBlocked", () => {
	test("blocks when model lock, bench mode, or explicit opt-out is active", () => {
		expect(isFallbackChainsBlocked({})).toBe(false);
		expect(isFallbackChainsBlocked({ NYCODE_MODEL_LOCK: "   " })).toBe(false);
		expect(isFallbackChainsBlocked({ NYCODE_MODEL_LOCK: "anthropic/claude-opus-4-6" })).toBe(true);
		expect(isFallbackChainsBlocked({ NYCODE_BENCH: "1" })).toBe(true);
		expect(isFallbackChainsBlocked({ NYCODE_NO_FALLBACK: "1" })).toBe(true);
	});
});

describe("createFallbackVirtualModel", () => {
	const virtualModel = makeModel("virtual", "coding-main");
	const primary = makeModel("anthropic", "claude-opus-4-6", 200_000);
	const secondary = makeModel("openai", "gpt-5", 128_000);

	test("throws an explicit error when models list is empty under blocked failover", () => {
		const def = createFallbackVirtualModel({
			chainKey: "coding-main",
			config: { models: [] },
			registry: makeRegistry([primary], new Set(["anthropic/claude-opus-4-6"])),
			env: { NYCODE_BENCH: "1" },
		});

		expect(() =>
			def.route({
				model: virtualModel,
				thinkingLevel: "medium",
				reason: "user",
				messages: [],
			}),
		).toThrow(/has no configured models/);
	});

	test("pins to primary model under NYCODE_MODEL_LOCK without failing over", () => {
		const def = createFallbackVirtualModel({
			chainKey: "coding-main",
			config: { models: ["anthropic/claude-opus-4-6", "openai/gpt-5"] },
			registry: makeRegistry([primary, secondary], new Set(["anthropic/claude-opus-4-6", "openai/gpt-5"])),
			env: { NYCODE_MODEL_LOCK: "anthropic/claude-opus-4-6" },
		});

		const route = def.route({
			model: virtualModel,
			thinkingLevel: "high",
			reason: "retry",
			failed: {
				model: primary,
				message: fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
			},
			messages: [],
		});
		assert.ok(!(route instanceof Promise));
		expect(route.model).toBe(primary);
		expect(route.state).toBeUndefined();
	});

	test("fails over on transient error, cools down failed model, and falls back to firstAvailable if all are in cooldown", () => {
		let now = 1_000;
		const def = createFallbackVirtualModel({
			chainKey: "coding-main",
			config: { models: ["anthropic/claude-opus-4-6", "openai/gpt-5"], cooldownMs: 10_000 },
			registry: makeRegistry([primary, secondary], new Set(["anthropic/claude-opus-4-6", "openai/gpt-5"])),
			env: {},
			now: () => now,
		});

		const firstRetry = def.route({
			model: virtualModel,
			thinkingLevel: "medium",
			reason: "retry",
			failed: {
				model: primary,
				message: fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 unavailable" }),
			},
			messages: [],
		});
		assert.ok(!(firstRetry instanceof Promise));
		expect(firstRetry.model).toBe(secondary);

		const secondRetry = def.route({
			model: virtualModel,
			thinkingLevel: "medium",
			reason: "retry",
			...(firstRetry.state === undefined ? {} : { state: firstRetry.state }),
			failed: {
				model: secondary,
				message: fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limited" }),
			},
			messages: [],
		});
		assert.ok(!(secondRetry instanceof Promise));
		// Both models are in cooldown -> falls back to firstAvailable (primary)
		expect(secondRetry.model).toBe(primary);

		now += 15_000;
		const recovered = def.route({
			model: virtualModel,
			thinkingLevel: "medium",
			reason: "user",
			...(secondRetry.state === undefined ? {} : { state: secondRetry.state }),
			messages: [],
		});
		assert.ok(!(recovered instanceof Promise));
		expect(recovered.model).toBe(primary);
		expect(recovered.state?.cooldownUntil).toEqual({});
	});

	test("throws when no model in chain has configured auth", () => {
		const def = createFallbackVirtualModel({
			chainKey: "coding-main",
			config: { models: ["anthropic/claude-opus-4-6"] },
			registry: makeRegistry([primary], new Set()),
			env: {},
		});

		expect(() =>
			def.route({
				model: virtualModel,
				thinkingLevel: "off",
				reason: "user",
				messages: [],
			}),
		).toThrow(/No configured physical model with credentials/);
	});
});

describe("fallbackChainsExtension", () => {
	test("skips empty/colliding chains with a warning and still registers remaining valid chains", () => {
		type SessionStartHandler = (event: SessionStartEvent, ctx: FallbackExtensionContext) => void;
		let sessionStart: SessionStartHandler | undefined;

		const registered: Array<{ provider: string; id: string }> = [];
		const unregistered: Array<{ provider: string; id: string }> = [];
		const warnings: string[] = [];
		const maxInFlightCalls: Array<Record<string, number> | undefined> = [];

		const nycode: FallbackExtensionAPI = {
			getSettings: () => ({
				retry: {
					provider: { maxInFlightRequests: { anthropic: 2 } },
					fallbackChains: {
						"   ": ["anthropic/claude-opus-4-6"],
						"anthropic/collision": ["anthropic/claude-opus-4-6"],
						"coding-main": { models: ["anthropic/claude-opus-4-6", "openai/gpt-5"], cooldownMs: 5_000 },
					},
				},
			}),
			on: (_event, handler) => {
				sessionStart = handler;
			},
		};

		fallbackChainsExtension(nycode);
		assert.ok(sessionStart, "session_start handler must be registered");

		const ctx: FallbackExtensionContext = {
			hasUI: true,
			ui: {
				notify: (msg, level) => {
					if (level === "warning") warnings.push(msg);
				},
			},
			modelRegistry: {
				setMaxInFlightRequests: (limits) => {
					maxInFlightCalls.push(limits);
				},
				registerVirtualModel: (def: VirtualModelDefinition) => {
					if (def.provider === "anthropic" && def.id === "collision") {
						throw new Error("collides with physical model");
					}
					registered.push({ provider: def.provider, id: def.id });
				},
				unregisterVirtualModel: (provider, id) => {
					unregistered.push({ provider, id });
				},
				find: () => undefined,
				hasConfiguredAuth: () => false,
			},
		};

		sessionStart({ type: "session_start", reason: "startup" }, ctx);

		expect(maxInFlightCalls).toEqual([{ anthropic: 2 }]);
		expect(warnings.length).toBe(1);
		expect(warnings[0]).toContain("anthropic/collision");
		expect(registered.map((d) => `${d.provider}/${d.id}`)).toEqual(["virtual/coding-main"]);

		// Second session_start unregisters previous virtual models before registering again
		sessionStart({ type: "session_start", reason: "new" }, ctx);
		expect(unregistered).toEqual([{ provider: "virtual", id: "coding-main" }]);
	});
});
