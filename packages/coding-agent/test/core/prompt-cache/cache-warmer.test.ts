import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	evaluateCacheWarming,
	getCacheWarmingDelayMs,
	getIdleContinuationProbability,
	getPromptCacheTtlMs,
	isCacheWarmingReplayable,
	type Model,
	type ModelsSimpleStreamOptions,
	normalizeContext,
	type Usage,
} from "@nycode/ai";
import { getBuiltinModel } from "@nycode/ai/providers/all";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../../../src/core/auth/auth-storage.ts";
import { createEventBus } from "../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../src/core/extensions/runner.ts";
import type { ExtensionFactory } from "../../../src/core/extensions/types.ts";
import {
	CacheWarmer,
	type CacheWarmingAction,
	type CacheWarmingDecision,
	type CacheWarmingDecisionEvent,
	type CacheWarmRequest,
	formatCacheWarmingStatus,
	formatCacheWarmingUsage,
} from "../../../src/core/prompt-cache/cache-warmer.ts";
import { type SessionEntry, SessionManager, type UsageEntry } from "../../../src/core/session/session-manager.ts";
import type { CacheWarmingMode } from "../../../src/core/settings/settings-manager.ts";
import { createInMemoryModelRegistry } from "../../session-builders/in-memory-model-registry.ts";

const adaptiveModel: Model<Api> = {
	...getBuiltinModel("anthropic", "claude-opus-4-6"),
	promptCache: { short: 300, long: 3600 },
};
const budgetModel: Model<Api> = {
	...getBuiltinModel("anthropic", "claude-haiku-4-5"),
	promptCache: { short: 300, long: 3600 },
};
const openaiModel: Model<Api> = {
	...getBuiltinModel("openai", "gpt-5"),
	promptCache: { short: 300, long: 86_400 },
};
const { promptCache: _omittedPromptCache, ...unknownModelBase } = adaptiveModel;
const unknownModel: Model<Api> = unknownModelBase;

const warmUsage: Usage = {
	input: 0,
	output: 1,
	cacheRead: 100,
	cacheWrite: 0,
	totalTokens: 101,
	cost: { input: 0, output: 0, cacheRead: 0.01, cacheWrite: 0, total: 0.01 },
};

function response(model: Model<Api>, stopReason: AssistantMessage["stopReason"] = "length"): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: warmUsage,
		stopReason,
		timestamp: 0,
	};
}

function branchWithPrompt(promptTokens: number): SessionEntry[] {
	return [
		{
			type: "message",
			id: "a",
			parentId: null,
			timestamp: new Date(0).toISOString(),
			message: {
				...response(adaptiveModel),
				usage: { ...warmUsage, output: 10, cacheRead: promptTokens, totalTokens: promptTokens + 10 },
			},
		},
	];
}

function fakeRuntime(
	options: {
		result?: (model: Model<Api>) => Promise<AssistantMessage>;
		decide?: (event: CacheWarmingDecisionEvent) => CacheWarmingAction | Promise<CacheWarmingAction>;
		mode?: CacheWarmingMode;
		branch?: SessionEntry[];
	} = {},
) {
	const calls: Array<{ model: Model<Api>; options: ModelsSimpleStreamOptions | undefined }> = [];
	const events: CacheWarmingDecisionEvent[] = [];
	const warmedEntries: UsageEntry[] = [];
	const usageManager = SessionManager.inMemory();
	const appendUsage = vi.fn(usageManager.appendUsage.bind(usageManager));
	const state = { mode: options.mode ?? "idle", branch: options.branch ?? branchWithPrompt(100_000) };
	const warmer = new CacheWarmer(
		{
			streamSimple: (model, _context, streamOptions) => {
				calls.push({ model, options: streamOptions });
				return {
					result: () => (options.result ?? (async (m: Model<Api>) => response(m)))(model),
				} as unknown as AssistantMessageEventStream;
			},
		},
		{ appendUsage, getBranch: () => state.branch },
		() => state.mode,
		async (event) => {
			events.push(event);
			return options.decide?.(event) ?? event.action;
		},
	);
	warmer.onWarmed = (entry) => warmedEntries.push(entry);
	return { warmer, calls, events, warmedEntries, appendUsage, state };
}

function request(model: Model<Api> = adaptiveModel, options: ModelsSimpleStreamOptions = {}): CacheWarmRequest {
	return { model, context: normalizeContext({ messages: [] }), options };
}

const current = () => true;

afterEach(() => vi.useRealTimers());

describe("cache warming", () => {
	it("derives eligibility and timing from retention and provider behavior", () => {
		expect([
			getPromptCacheTtlMs(adaptiveModel, undefined),
			getPromptCacheTtlMs(adaptiveModel, { cacheRetention: "long" }),
			getPromptCacheTtlMs(adaptiveModel, { cacheRetention: "none" }),
			getPromptCacheTtlMs(adaptiveModel, { env: { NYCODE_CACHE_RETENTION: "long" } }),
			getPromptCacheTtlMs(openaiModel, { cacheRetention: "long" }),
			getPromptCacheTtlMs(unknownModel, undefined),
		]).toEqual([300_000, 3_600_000, undefined, 3_600_000, 86_400_000, undefined]);
		expect([getCacheWarmingDelayMs(300_000), getCacheWarmingDelayMs(60_000), getCacheWarmingDelayMs(10_000)]).toEqual(
			[270_000, 50_000, undefined],
		);
		expect([
			isCacheWarmingReplayable(budgetModel, { reasoning: "medium" }),
			isCacheWarmingReplayable(budgetModel, undefined),
			isCacheWarmingReplayable(adaptiveModel, { reasoning: "medium" }),
			isCacheWarmingReplayable(openaiModel, { reasoning: "medium" }),
		]).toEqual([false, true, true, true]);
	});

	it("replays profitable requests and preserves options across repeated refreshes", async () => {
		vi.useFakeTimers();
		const { warmer, calls, events, appendUsage, warmedEntries } = fakeRuntime();
		const signal = new AbortController().signal;
		const transformHeaders = async () => ({});

		warmer.start(request(adaptiveModel, { reasoning: "high", signal, sessionId: "s", transformHeaders }), current);
		await vi.advanceTimersByTimeAsync(270_000);

		const firstCall = calls[0];
		expect(firstCall).toMatchObject({
			model: adaptiveModel,
			options: {
				reasoning: "high",
				sessionId: "s",
				transformHeaders,
				maxTokens: 1,
				maxRetries: 0,
				disableContinuation: true,
			},
		});
		expect(firstCall?.options?.signal).not.toBe(signal);
		const firstEvent = events[0];
		expect(firstEvent).toMatchObject({
			type: "cache_warming_decision",
			continuationProbability: 1,
			action: "warm",
		});
		expect(firstEvent?.missCost).toBeCloseTo(0.575);
		expect(firstEvent?.warmCost).toBeCloseTo(0.050025);
		expect(appendUsage).toHaveBeenCalledWith(
			"cache_warm",
			adaptiveModel.provider,
			adaptiveModel.id,
			warmUsage,
			undefined,
		);
		expect(warmedEntries).toEqual([appendUsage.mock.results[0]?.value]);

		await vi.advanceTimersByTimeAsync(270_000);
		expect(calls).toHaveLength(2);
		warmer.cancel();
	});

	it("does not issue refreshes after their safe deadline", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const { warmer, calls } = fakeRuntime();
		warmer.start(request(), current);

		// A five-minute cache is scheduled for 4m30s and retains 15 seconds of
		// the 30-second expiry margin. Simulate a timer delayed by sleep.
		vi.setSystemTime(285_001);
		vi.clearAllTimers();
		const internal = warmer as unknown as { run: object | undefined; refresh: (run: object) => Promise<void> };
		if (!internal.run) throw new Error("expected an active cache-warming run");
		await internal.refresh(internal.run);

		expect(calls).toHaveLength(0);
		expect(warmer.status).toMatchObject({ state: "inactive", reason: "cache refresh deadline missed" });
	});

	it("rechecks the deadline after an extension decision", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const { warmer, calls } = fakeRuntime({
			decide: async () => {
				await Promise.resolve();
				vi.setSystemTime(285_001);
				return "warm" as const;
			},
		});
		warmer.start(request(), current);
		vi.clearAllTimers();
		const internal = warmer as unknown as { run: object | undefined; refresh: (run: object) => Promise<void> };
		if (!internal.run) throw new Error("expected an active cache-warming run");
		await internal.refresh(internal.run);

		expect(calls).toHaveLength(0);
		expect(warmer.status).toMatchObject({ state: "inactive", reason: "cache refresh deadline missed" });
	});

	it("applies economic decisions and extension overrides", async () => {
		vi.useFakeTimers();
		const unprofitable = fakeRuntime({ branch: branchWithPrompt(5_000) });
		unprofitable.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(unprofitable.calls).toHaveLength(0);
		expect(unprofitable.warmer.status).toMatchObject({
			state: "inactive",
			decision: { action: "stop", economicsAvailable: true },
			extensionOverride: false,
		});

		const forced = fakeRuntime({ branch: branchWithPrompt(5_000), decide: () => "warm" });
		forced.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(forced.calls).toHaveLength(1);
		expect(forced.warmedEntries[0]?.note).toBe("extension override");
		forced.warmer.cancel();

		const vetoed = fakeRuntime({ decide: () => "stop" });
		vetoed.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(vetoed.calls).toHaveLength(0);
		expect(vetoed.warmer.status).toMatchObject({ state: "inactive", extensionOverride: true });

		const unavailable = fakeRuntime({ branch: branchWithPrompt(0) });
		unavailable.warmer.start(request(), current);
		expect(unavailable.warmer.status).toMatchObject({
			state: "inactive",
			reason: "cache economics unavailable",
		});
		await vi.advanceTimersByTimeAsync(270_000);
		expect(unavailable.calls).toHaveLength(0);
	});

	it("skips trailing error and aborted assistant entries when reading last prompt tokens", async () => {
		vi.useFakeTimers();
		const zeroUsage: Usage = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		const branch: SessionEntry[] = [
			...branchWithPrompt(100_000),
			{
				type: "message",
				id: "b",
				parentId: "a",
				timestamp: new Date(1000).toISOString(),
				message: { ...response(adaptiveModel, "error"), usage: zeroUsage },
			},
			{
				type: "message",
				id: "c",
				parentId: "b",
				timestamp: new Date(2000).toISOString(),
				message: { ...response(adaptiveModel, "aborted"), usage: zeroUsage },
			},
		];
		const runtime = fakeRuntime({ branch });
		runtime.warmer.start(request(), current);
		expect(runtime.warmer.status.state).toBe("scheduled");
		await vi.advanceTimersByTimeAsync(270_000);
		expect(runtime.calls).toHaveLength(1);
		runtime.warmer.cancel();
	});

	it("takes the idle chance of continuation from the time since the request", () => {
		expect([0, 270_000, 419_999].map(getIdleContinuationProbability)).toEqual([0.3, 0.3, 0.3]);
		expect([420_000, 540_000, 689_999].map(getIdleContinuationProbability)).toEqual([0.2, 0.2, 0.2]);
		expect([690_000, 810_000, 3_600_000].map(getIdleContinuationProbability)).toEqual([0.15, 0.15, 0.15]);
		const chance = (sinceRequestMs?: number) =>
			evaluateCacheWarming(adaptiveModel, 200_000, "idle", sinceRequestMs).continuationProbability;
		expect([chance(270_000), chance(540_000), chance(810_000)]).toEqual([0.3, 0.2, 0.15]);
		// A caller that does not say how long the session has been idle keeps the constant estimate.
		expect(chance()).toBe(0.15);
	});

	// Context-economy audit A6.1: measured on settled turns, a request follows the first idle refresh 33% of the
	// time and the second 21%, against the 15% the warmer assumed for every refresh.
	it("refreshes a mid-size prompt at the first two idle slots, where a request is likelier", async () => {
		vi.useFakeTimers();
		const { cacheRead, cacheWrite } = adaptiveModel.cost;
		const savingsPerToken = (probability: number) => (probability * (cacheWrite - cacheRead) - cacheRead) / 1e6;
		// Pays at a 20% chance of continuation, not at 15%.
		const promptTokens = Math.ceil(0.05 / savingsPerToken(0.2)) + 1_000;
		expect(promptTokens * savingsPerToken(0.15)).toBeLessThan(0.05);

		const runtime = fakeRuntime({ branch: branchWithPrompt(promptTokens) });
		runtime.warmer.start(request(), current);
		runtime.warmer.onAgentSettled();
		await vi.advanceTimersByTimeAsync(270_000);
		expect(runtime.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(runtime.calls).toHaveLength(2);
		// The third refresh, 13.5 minutes after the request, is back at the 15% estimate.
		await vi.advanceTimersByTimeAsync(270_000);
		expect(runtime.calls).toHaveLength(2);
		expect(runtime.warmer.status).toMatchObject({
			state: "inactive",
			reason: "expected savings below threshold",
			decision: { continuationProbability: 0.15 },
		});
	});

	it("stops for unsupported requests, context changes, and mode changes", async () => {
		vi.useFakeTimers();
		const unsupported = fakeRuntime();
		unsupported.state.mode = "off";
		unsupported.warmer.start(request(), current);
		expect(unsupported.warmer.status.reason).toBe("cache warming disabled");
		unsupported.state.mode = "idle";
		unsupported.warmer.start(request(unknownModel), current);
		expect(unsupported.warmer.status.reason).toBe("cache lifetime unavailable");
		unsupported.warmer.start(request(budgetModel, { reasoning: "high" }), current);
		expect(unsupported.warmer.status.reason).toBe("request cannot be replayed safely");

		let stillCurrent = true;
		unsupported.warmer.start(request(), () => stillCurrent);
		stillCurrent = false;
		expect(unsupported.warmer.status.reason).toBe("conversation context changed");
		await vi.advanceTimersByTimeAsync(270_000);
		expect(unsupported.calls).toHaveLength(0);

		unsupported.warmer.start(request(), current);
		unsupported.state.mode = "off";
		await vi.advanceTimersByTimeAsync(270_000);
		expect(unsupported.calls).toHaveLength(0);

		const streaming = fakeRuntime({ mode: "streaming", branch: branchWithPrompt(400_000) });
		streaming.warmer.start(request(), current);
		streaming.warmer.onAgentSettled();
		expect(streaming.warmer.status.reason).toBe("agent run settled");
	});

	it("aborts replaced requests and does not record failed refreshes", async () => {
		vi.useFakeTimers();
		let release!: () => void;
		const pending = fakeRuntime({
			result: (model) =>
				new Promise((resolve) => {
					release = () => resolve(response(model));
				}),
		});
		pending.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		pending.warmer.start(request(), current);
		expect(pending.calls[0]?.options?.signal?.aborted).toBe(true);
		release();
		pending.warmer.cancel();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(pending.calls).toHaveLength(1);

		const failed = fakeRuntime({ result: async (model) => response(model, "error") });
		failed.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(failed.appendUsage).not.toHaveBeenCalled();
		failed.warmer.cancel();
	});

	it("supports zero-token prewarm with automatic session fallback to 1-token replay and stops on uncached misses", async () => {
		vi.useFakeTimers();
		const calls: Array<{ maxTokens?: number }> = [];
		const usageManager = SessionManager.inMemory();
		const appendUsage = vi.fn(usageManager.appendUsage.bind(usageManager));
		let attempt = 0;
		const warmer = new CacheWarmer(
			{
				streamSimple: (model, _ctx, opts) => {
					calls.push(opts?.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {});
					attempt++;
					// First attempt (maxTokens: 0) rejected with error; fallback (maxTokens: 1) succeeds
					const msg =
						attempt === 1
							? response(model, "error")
							: {
									...response(model, "length"),
									usage: { ...warmUsage, output: opts?.maxTokens ?? 1 },
								};
					return { result: async () => msg } as unknown as AssistantMessageEventStream;
				},
			},
			{ appendUsage, getBranch: () => branchWithPrompt(100_000) },
			() => "idle",
			undefined,
			{ allowPrewarm: true },
		);

		warmer.start(request(adaptiveModel), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(calls).toEqual([{ maxTokens: 0 }, { maxTokens: 1 }]);
		expect(appendUsage).toHaveBeenCalledTimes(1);

		// Subsequent warm goes straight to maxTokens: 1 because prewarm refusal was memoized
		await vi.advanceTimersByTimeAsync(270_000);
		expect(calls).toEqual([{ maxTokens: 0 }, { maxTokens: 1 }, { maxTokens: 1 }]);
		warmer.cancel();

		// When a refresh reads and writes 0 cache tokens on non-empty input, stop further warms
		const missRuntime = fakeRuntime({
			result: async (model) => ({
				...response(model),
				usage: { ...warmUsage, input: 50_000, cacheRead: 0, cacheWrite: 0 },
			}),
		});
		missRuntime.warmer.start(request(), current);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(missRuntime.warmer.status).toMatchObject({
			state: "inactive",
			reason: "refresh missed the cache",
		});
	});

	it("formats status and usage entries", () => {
		const decision: CacheWarmingDecision = {
			phase: "idle",
			warmCost: 0.013,
			missCost: 0.621,
			continuationProbability: 0.6,
			expectedSavings: 0.36,
			economicsAvailable: true,
			action: "warm",
		};
		expect(formatCacheWarmingStatus({ state: "scheduled", nextWarmAt: 222_000, decision }, 0)).toBe(
			"Decision in 3m 42s (60% continuation probability, expected savings $0.360 >= $0.050 -> warm)",
		);
		const usage = {
			...warmUsage,
			cost: { input: 0.00004, output: 0.00005, cacheRead: 0.02940725, cacheWrite: 0, total: 0.02949725 },
		};
		const entry = SessionManager.inMemory().appendUsage(
			"cache_warm",
			adaptiveModel.provider,
			adaptiveModel.id,
			usage,
			"extension override",
		);
		expect(formatCacheWarmingUsage(entry.usage.cost.total, entry.note)).toBe(
			"Cache warmed (extension override): $0.029497",
		);
	});
});

describe("ExtensionRunner.emitCacheWarmingDecision", () => {
	it("uses the last extension override", async () => {
		const runtime = createExtensionRuntime();
		const eventBus = createEventBus();
		const factories: ExtensionFactory[] = [
			(nycode) => {
				nycode.on("cache_warming_decision", () => ({ action: "warm" }));
			},
			(nycode) => {
				nycode.on("cache_warming_decision", () => ({ action: "stop" }));
			},
		];
		const extensions = [];
		for (const factory of factories) {
			extensions.push(await loadExtensionFromFactory(factory, process.cwd(), eventBus, runtime));
		}
		const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
		const runner = new ExtensionRunner(extensions, runtime, process.cwd(), SessionManager.inMemory(), modelRegistry);
		const event: CacheWarmingDecisionEvent = {
			type: "cache_warming_decision",
			warmCost: 0.05,
			missCost: 0.5,
			continuationProbability: 0.15,
			action: "warm",
		};

		expect(await runner.emitCacheWarmingDecision(event)).toBe("stop");
	});
});
