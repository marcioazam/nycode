import { type AssistantMessage, type Context, normalizeContext, type Tool } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import {
	CACHE_TTL_MS,
	cacheMissComponentLabel,
	collectCacheMisses,
	computeCacheWaste,
	computePromptCacheSummary,
	detectCacheMiss,
	diffRequestFingerprints,
	type ModelPriceSource,
	modelSwitchCacheLoss,
	RequestFingerprintTracker,
} from "../../../src/core/prompt-cache/cache-stats.ts";
import type { SessionEntry } from "../../../src/core/session/session-manager.ts";

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

const models: ModelPriceSource = {
	// $/million tokens; used as cache-read price fallback on full-miss turns
	getModel: () => ({ cost: { cacheRead: 0.3 } }),
};

function assistant(options: {
	input?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: Partial<typeof zeroCost>;
	model?: string;
	timestamp?: number;
}): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "anthropic-messages",
		provider: "test",
		model: options.model ?? "test-model",
		usage: {
			input: options.input ?? 0,
			output: 10,
			cacheRead: options.cacheRead ?? 0,
			cacheWrite: options.cacheWrite ?? 0,
			totalTokens: 0,
			cost: { ...zeroCost, ...options.cost },
		},
		stopReason: "stop",
		timestamp: options.timestamp ?? 0,
	} as AssistantMessage;
}

function entry(message: AssistantMessage): SessionEntry {
	return { type: "message", id: "x", parentId: null, timestamp: "", message } as SessionEntry;
}

function usageEntry(kind: string, timestamp: number): SessionEntry {
	return {
		type: "usage",
		id: `usage-${kind}`,
		parentId: null,
		timestamp: new Date(timestamp).toISOString(),
		kind,
		provider: "test",
		model: "test-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 100_000,
			cacheWrite: 0,
			totalTokens: 100_000,
			cost: zeroCost,
		},
	};
}

// Turn 1: fresh 100k cache write at $3.75/M
const turn1 = assistant({ cacheWrite: 100_000, cost: { cacheWrite: 0.375 }, timestamp: 0 });
// Turn 2: healthy, everything read back at $0.30/M
const turn2 = assistant({
	cacheRead: 100_000,
	cacheWrite: 5_000,
	cost: { cacheRead: 0.03, cacheWrite: 0.019 },
	timestamp: 60_000,
});

describe("computeCacheWaste", () => {
	it("accumulates missed tokens and cost across turns", () => {
		// Turn 3: full miss, previous 105k prompt re-billed at $3.75/M write
		const turn3 = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 120_000 });
		const totals = computeCacheWaste([entry(turn1), entry(turn2), entry(turn3)], models);
		expect(totals.missedTokens).toBe(105_000);
		// 105k at ($3.75 - $0.30)/M
		expect(totals.missedCost).toBeCloseTo(0.36225, 5);
	});

	it("counts nothing for healthy sessions", () => {
		const totals = computeCacheWaste([entry(turn1), entry(turn2)], models);
		expect(totals.missedTokens).toBe(0);
		expect(totals.missedCost).toBe(0);
	});

	it("skips the turn after a compaction reset", () => {
		const reset = { type: "compaction", id: "c", parentId: null, timestamp: "" } as SessionEntry;
		const afterReset = assistant({ cacheWrite: 20_000, cost: { cacheWrite: 0.075 } });
		const totals = computeCacheWaste([entry(turn1), reset, entry(afterReset)], models);
		expect(totals.missedTokens).toBe(0);
	});

	it("counts misses caused by model switches", () => {
		const otherModel = assistant({ cacheWrite: 100_000, cost: { cacheWrite: 0.375 }, model: "other-model" });
		const totals = computeCacheWaste([entry(turn1), entry(otherModel)], models);
		expect(totals.missedTokens).toBe(100_000);
		expect(totals.missCount).toBe(1);
	});

	it("skips providers that report no cache activity", () => {
		const a = assistant({ input: 100_000 });
		const b = assistant({ input: 110_000 });
		const totals = computeCacheWaste([entry(a), entry(b)], models);
		expect(totals.missedTokens).toBe(0);
	});
});

describe("collectCacheMisses", () => {
	it("maps counted misses to their assistant messages by reference", () => {
		const missTurn = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 120_000 });
		const misses = collectCacheMisses([entry(turn1), entry(turn2), entry(missTurn)], models);
		expect(misses.size).toBe(1);
		expect(misses.get(missTurn)?.missedTokens).toBe(105_000);
	});
});

describe("detectCacheMiss", () => {
	it("detects a miss on a just-completed message with idle time", () => {
		const missMessage = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 600_000 });
		const miss = detectCacheMiss([entry(turn1), entry(turn2)], missMessage, models);
		expect(miss).toBeDefined();
		expect(miss?.missedTokens).toBe(105_000);
		expect(miss?.missedCost).toBeCloseTo(0.36225, 5);
		// 600s - 60s since the previous request
		expect(miss?.idleMs).toBe(540_000);
		expect(miss?.modelChanged).toBe(false);
	});

	it("flags model switches on detected misses", () => {
		const otherModel = assistant({
			cacheWrite: 110_000,
			cost: { cacheWrite: 0.4125 },
			model: "other-model",
			timestamp: 120_000,
		});
		const miss = detectCacheMiss([entry(turn1), entry(turn2)], otherModel, models);
		expect(miss?.missedTokens).toBe(105_000);
		expect(miss?.modelChanged).toBe(true);
	});

	it("uses only cache-warm usage entries as cache refreshes", () => {
		const missMessage = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 600_000 });

		const afterCacheWarm = detectCacheMiss([entry(turn1), usageEntry("cache_warm", 500_000)], missMessage, models);
		const afterOtherUsage = detectCacheMiss(
			[entry(turn1), usageEntry("custom_operation", 500_000)],
			missMessage,
			models,
		);

		expect(afterCacheWarm?.idleMs).toBe(100_000);
		expect(afterOtherUsage?.idleMs).toBe(600_000);
	});

	it("returns undefined for healthy turns", () => {
		const healthy = assistant({
			cacheRead: 105_000,
			cacheWrite: 2_000,
			cost: { cacheRead: 0.0315, cacheWrite: 0.0075 },
			timestamp: 120_000,
		});
		expect(detectCacheMiss([entry(turn1), entry(turn2)], healthy, models)).toBeUndefined();
	});

	it("returns undefined for the first turn of a session", () => {
		expect(detectCacheMiss([], turn1, models)).toBeUndefined();
	});
});

describe("computePromptCacheSummary", () => {
	it("computes hitRate and classifies model_changed, ttl_expired, and prefix_mutated causes", () => {
		expect(computePromptCacheSummary([], models).hitRate).toBeUndefined();

		const ttlMiss = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 600_000 });
		const ttlSummary = computePromptCacheSummary([entry(turn1), entry(turn2), entry(ttlMiss)], models);
		expect(ttlSummary.missCount).toBe(1);
		expect(ttlSummary.lastMissCause).toBe("ttl_expired");
		expect(ttlSummary.hitRate).toBeCloseTo(100_000 / (100_000 + 105_000 + 110_000), 5);

		const modelMiss = assistant({
			cacheWrite: 110_000,
			cost: { cacheWrite: 0.4125 },
			model: "other-model",
			timestamp: 90_000,
		});
		expect(computePromptCacheSummary([entry(turn1), entry(turn2), entry(modelMiss)], models).lastMissCause).toBe(
			"model_changed",
		);

		const prefixMiss = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 90_000 });
		expect(computePromptCacheSummary([entry(turn1), entry(turn2), entry(prefixMiss)], models).lastMissCause).toBe(
			"prefix_mutated",
		);
	});
});

describe("cache-break component (K11)", () => {
	const tool = (name: string): Tool => ({
		name,
		description: name,
		parameters: { type: "object", properties: {} } as unknown as Tool["parameters"],
	});
	const user = (text: string): Context["messages"][number] => ({ role: "user", content: text, timestamp: 1 });
	const base = (): Context => ({
		systemPrompt: "system v1",
		tools: [tool("read")],
		messages: [user("a"), user("b")],
	});
	const missMessage = assistant({ cacheWrite: 110_000, cost: { cacheWrite: 0.4125 }, timestamp: 120_000 });
	const entries = [entry(turn1), entry(turn2)];

	function missAfter(next: Context) {
		const tracker = new RequestFingerprintTracker();
		tracker.record(normalizeContext(base()));
		tracker.record(normalizeContext(next));
		return detectCacheMiss(entries, missMessage, models, tracker.snapshot());
	}

	it("points at tools when the tool set changes between requests", () => {
		expect(missAfter({ ...base(), tools: [tool("read"), tool("bash")] })?.component).toBe("tools");
	});

	it("points at system when the system prompt changes", () => {
		expect(missAfter({ ...base(), systemPrompt: "system v2" })?.component).toBe("system");
	});

	it("points at messages with the first divergent transcript index", () => {
		const miss = missAfter({ ...base(), messages: [user("a"), user("B"), user("c")] });
		expect(miss?.component).toBe("messages");
		// index 0 is the leading system message of the transcript
		expect(miss?.firstDivergentIndex).toBe(2);
	});

	it("reports a shrunken history at the new length", () => {
		expect(missAfter({ ...base(), messages: [user("a")] })?.firstDivergentIndex).toBe(2);
	});

	it("names no component for an append-only prefix or without fingerprints", () => {
		const appended = missAfter({ ...base(), messages: [user("a"), user("b"), user("c")] });
		expect(appended).toBeDefined();
		expect(appended?.component).toBeUndefined();
		expect(detectCacheMiss(entries, missMessage, models)?.component).toBeUndefined();
	});

	it("never mutates the request context it fingerprints", () => {
		const context = base();
		const before = structuredClone(context);
		const transcript = normalizeContext(context);
		const frozen = Object.freeze({ messages: Object.freeze(transcript.messages) }) as unknown as typeof transcript;
		new RequestFingerprintTracker().record(frozen);
		expect(context).toEqual(before);
	});
});

describe("cache miss component label", () => {
	const miss = { missedTokens: 1, missedCost: 0, idleMs: 0, modelChanged: false, cause: "prefix_mutated" } as const;

	it("names the changed component", () => {
		expect(cacheMissComponentLabel({ ...miss, component: "tools" })).toBe(" (tools changed)");
		expect(cacheMissComponentLabel({ ...miss, component: "system" })).toBe(" (system changed)");
		expect(cacheMissComponentLabel({ ...miss, component: "messages", firstDivergentIndex: 4 })).toBe(
			" (message #4 changed)",
		);
	});

	it("is empty when no component is known", () => {
		expect(cacheMissComponentLabel(miss)).toBe("");
		expect(cacheMissComponentLabel({ ...miss, component: "messages" })).toBe("");
	});
});

describe("RequestFingerprintTracker retries", () => {
	// A retry resends the same request; it must not replace the request the cache miss is compared against.
	it("keeps the earlier request as previous when the same request is recorded again", () => {
		const ctx = (text: string) =>
			normalizeContext({ systemPrompt: "s", messages: [{ role: "user", content: text, timestamp: 1 }] });
		const tracker = new RequestFingerprintTracker();
		tracker.record(ctx("a"));
		tracker.record(ctx("b"));
		tracker.record(ctx("b"));
		const { previous, current } = tracker.snapshot();
		expect(previous && current && diffRequestFingerprints(previous, current)?.component).toBe("messages");
	});
});

describe("modelSwitchCacheLoss", () => {
	const now = 1_000_000;
	const warm = { input: 2_000, cacheRead: 150_000, cacheWrite: 30_000, timestamp: now - 60_000 };

	it("returns the prompt tokens of the last assistant message for a warm cache and a different model", () => {
		const entries = [
			entry(assistant({ input: 50_000, cacheWrite: 1, timestamp: now - 90_000 })),
			entry(assistant(warm)),
		];
		expect(modelSwitchCacheLoss(entries, "test/other-model", now, models)).toBe(182_000);
	});

	it("returns undefined for the same model", () => {
		expect(modelSwitchCacheLoss([entry(assistant(warm))], "test/test-model", now, models)).toBeUndefined();
	});

	it("returns undefined once the cache TTL has expired", () => {
		const entries = [entry(assistant({ ...warm, timestamp: now - CACHE_TTL_MS }))];
		expect(modelSwitchCacheLoss(entries, "test/other-model", now, models)).toBeUndefined();
		const justInside = [entry(assistant({ ...warm, timestamp: now - CACHE_TTL_MS + 1 }))];
		expect(modelSwitchCacheLoss(justInside, "test/other-model", now, models)).toBe(182_000);
	});

	it("returns undefined when the message reported no cache activity", () => {
		const entries = [entry(assistant({ input: 182_000, timestamp: now - 60_000 }))];
		expect(modelSwitchCacheLoss(entries, "test/other-model", now, models)).toBeUndefined();
	});

	it("returns undefined at or below the noise floor", () => {
		const atFloor = [entry(assistant({ input: 24, cacheRead: 1_000, timestamp: now - 60_000 }))];
		expect(modelSwitchCacheLoss(atFloor, "test/other-model", now, models)).toBeUndefined();
		const above = [entry(assistant({ input: 25, cacheRead: 1_000, timestamp: now - 60_000 }))];
		expect(modelSwitchCacheLoss(above, "test/other-model", now, models)).toBe(1_025);
	});

	it("returns undefined for a branch with no assistant message", () => {
		expect(modelSwitchCacheLoss([], "test/other-model", now, models)).toBeUndefined();
	});

	// One rule with the miss scan: its previous request is what the next request would read from the cache.
	it("counts a cache_warm usage entry as the previous request", () => {
		expect(modelSwitchCacheLoss([usageEntry("cache_warm", now - 1_000)], "test/other-model", now, models)).toBe(
			100_000,
		);
		const keptWarm = [
			entry(assistant({ ...warm, timestamp: now - CACHE_TTL_MS - 60_000 })),
			usageEntry("cache_warm", now - 60_000),
		];
		expect(modelSwitchCacheLoss(keptWarm, "test/other-model", now, models)).toBe(100_000);
		expect(modelSwitchCacheLoss(keptWarm, "test/test-model", now, models)).toBeUndefined();
	});

	it("returns undefined after a compaction: the next request sends the compacted context", () => {
		const reset = { type: "compaction", id: "c", parentId: null, timestamp: "" } as SessionEntry;
		expect(modelSwitchCacheLoss([entry(assistant(warm)), reset], "test/other-model", now, models)).toBeUndefined();
	});

	it("looks past an assistant message with zero usage (an error) to the warm request before it", () => {
		const entries = [entry(assistant(warm)), entry(assistant({ timestamp: now - 1_000 }))];
		expect(modelSwitchCacheLoss(entries, "test/other-model", now, models)).toBe(182_000);
	});
});
