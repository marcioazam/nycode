// OpenCode audit finding 06: the background summary state machine, driven by a fake clock and a fake host.
import { describe, expect, it, vi } from "vitest";
import type { CompactionResult } from "../../../../src/core/compaction/compaction.ts";
import {
	CompactionPrecompute,
	type CompactionPrecomputeHost,
	PRECOMPUTE_CACHE_MARGIN_MS,
	PRECOMPUTE_LEAD_TOKENS,
	PRECOMPUTE_MAX_FAILURES,
} from "../../../../src/core/compaction/triggers/precompute.ts";

const WINDOW = 1_000_000;
const RESERVE = 16_384;
const THRESHOLD = WINDOW - RESERVE;
const TAIL_BUDGET = 20_000;
const TTL = 300_000;

const summary: CompactionResult = { summary: "s", firstKeptEntryId: "kept-1", tokensBefore: 900_000 };

interface Control {
	now: number;
	tokens: number | null;
	leafId: string | null;
	branch: Set<string>;
	modelKey: string;
	enabled: boolean;
	compacting: boolean;
	virtualModel: boolean;
	beforeCompactHandler: boolean;
	lastAssistantAt: number | undefined;
	ttl: number | undefined;
	window: number | undefined;
}

/** A host whose answers all come from `control`, and whose summary request is settled by the test. */
function setup(overrides: Partial<Control> = {}) {
	const control: Control = {
		now: 1_000_000,
		tokens: THRESHOLD - 10_000,
		leafId: "leaf-1",
		branch: new Set(["leaf-1", "kept-1"]),
		modelKey: "model-a",
		enabled: true,
		compacting: false,
		virtualModel: false,
		beforeCompactHandler: false,
		lastAssistantAt: 1_000_000 - 1_000,
		ttl: TTL,
		window: WINDOW,
		...overrides,
	};
	const runs: Array<{
		signal: AbortSignal;
		resolve: (result: CompactionResult) => void;
		reject: (error: Error) => void;
	}> = [];
	const onError = vi.fn();
	const host: CompactionPrecomputeHost = {
		isEnabled: () => control.enabled,
		isCompacting: () => control.compacting,
		isVirtualModel: () => control.virtualModel,
		hasBeforeCompactHandler: () => control.beforeCompactHandler,
		getContextTokens: () => control.tokens,
		getContextWindow: () => control.window,
		getReserveTokens: () => RESERVE,
		getTailBudgetTokens: () => TAIL_BUDGET,
		getLastAssistantAt: () => control.lastAssistantAt,
		getCacheTtlMs: () => control.ttl,
		getLeafId: () => control.leafId,
		getModelKey: () => control.modelKey,
		isOnBranch: (id) => control.branch.has(id),
		run: (signal) => new Promise((resolve, reject) => runs.push({ signal, resolve, reject })),
		onError,
		clock: { now: () => control.now },
	};
	return { control, host, runs, onError, precompute: new CompactionPrecompute() };
}

/** Let the promise callbacks of a settled run execute. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function runAt<T>(runs: readonly T[], index: number): T {
	const run = runs[index];
	if (!run) throw new Error(`expected run at index ${index}`);
	return run;
}

async function readyPrecompute(overrides: Partial<Control> = {}) {
	const ctx = setup(overrides);
	expect(ctx.precompute.maybeStart(ctx.host)).toBe(true);
	runAt(ctx.runs, 0).resolve(summary);
	await flush();
	return ctx;
}

describe("CompactionPrecompute start conditions", () => {
	it("starts inside the lead window, with a live cache, and marks the state running", () => {
		const { precompute, host, runs } = setup();
		expect(precompute.state.kind).toBe("idle");
		expect(precompute.maybeStart(host)).toBe(true);
		expect(precompute.state.kind).toBe("running");
		expect(runs).toHaveLength(1);
	});

	it("starts once at most while a run is in flight or a summary is held", async () => {
		const { precompute, host, runs, control } = setup();
		precompute.maybeStart(host);
		expect(precompute.maybeStart(host)).toBe(false);
		runAt(runs, 0).resolve(summary);
		await flush();
		expect(precompute.state.kind).toBe("ready");
		expect(precompute.maybeStart(host)).toBe(false);
		expect(runs).toHaveLength(1);
		control.tokens = THRESHOLD - 1;
		expect(precompute.maybeStart(host)).toBe(false);
	});

	it("waits until the context is within the lead of the threshold", () => {
		const { precompute, host, control } = setup();
		control.tokens = THRESHOLD - PRECOMPUTE_LEAD_TOKENS;
		expect(precompute.maybeStart(host)).toBe(false);
		control.tokens = THRESHOLD - PRECOMPUTE_LEAD_TOKENS + 1;
		expect(precompute.maybeStart(host)).toBe(true);
	});

	it("caps the lead at a quarter of a small window", () => {
		const { precompute, host, control } = setup({ window: 100_000 });
		const threshold = 100_000 - RESERVE;
		control.tokens = threshold - 25_000;
		expect(precompute.maybeStart(host)).toBe(false);
		control.tokens = threshold - 24_999;
		expect(precompute.maybeStart(host)).toBe(true);
	});

	it("does not start when compaction is already due", () => {
		const { precompute, host } = setup({ tokens: THRESHOLD + 1 });
		expect(precompute.maybeStart(host)).toBe(false);
	});

	it("does not start without a live cache: expired, unknown age or caching off", () => {
		const expired = setup();
		expired.control.lastAssistantAt = expired.control.now - (TTL - PRECOMPUTE_CACHE_MARGIN_MS);
		expect(expired.precompute.maybeStart(expired.host)).toBe(false);
		expired.control.lastAssistantAt = expired.control.now - (TTL - PRECOMPUTE_CACHE_MARGIN_MS) + 1;
		expect(expired.precompute.maybeStart(expired.host)).toBe(true);
		const unknownAge = setup({ lastAssistantAt: undefined });
		expect(unknownAge.precompute.maybeStart(unknownAge.host)).toBe(false);
		const noCache = setup({ ttl: undefined });
		expect(noCache.precompute.maybeStart(noCache.host)).toBe(false);
	});

	it.each([
		["flag off", { enabled: false }],
		["compaction in progress", { compacting: true }],
		["virtual model", { virtualModel: true }],
		["a session_before_compact handler", { beforeCompactHandler: true }],
		["no leaf", { leafId: null }],
		["unknown context size", { tokens: null }],
		["unknown window", { window: undefined }],
		["a zero window", { window: 0 }],
		["a non-positive threshold (U01-CMP-015)", { window: RESERVE, tokens: 0 }],
	] as Array<[string, Partial<Control>]>)("does not start with %s", (_name, overrides) => {
		const { precompute, host, runs } = setup(overrides);
		expect(precompute.maybeStart(host)).toBe(false);
		expect(runs).toHaveLength(0);
	});
});

describe("CompactionPrecompute take", () => {
	it("hands over a valid summary once", async () => {
		const { precompute, host } = await readyPrecompute();
		expect(precompute.state.kind).toBe("ready");
		expect(precompute.take(host)).toBe(summary);
		expect(precompute.state.kind).toBe("idle");
		expect(precompute.take(host)).toBeUndefined();
	});

	it("returns nothing when idle, and drops a run that has not finished", () => {
		const { precompute, host, runs } = setup();
		expect(precompute.take(host)).toBeUndefined();
		precompute.maybeStart(host);
		expect(precompute.take(host)).toBeUndefined();
		expect(runAt(runs, 0).signal.aborted).toBe(true);
		expect(precompute.state.kind).toBe("idle");
	});

	it("keeps a summary while the tail grew less than 40% of its budget, drops it at 40%", async () => {
		const small = await readyPrecompute();
		small.control.tokens = (small.control.tokens ?? 0) + TAIL_BUDGET * 0.4 - 1;
		expect(small.precompute.take(small.host)).toBe(summary);
		const grown = await readyPrecompute();
		grown.control.tokens = (grown.control.tokens ?? 0) + TAIL_BUDGET * 0.4;
		expect(grown.precompute.take(grown.host)).toBeUndefined();
		expect(grown.precompute.state.kind).toBe("idle");
	});

	it("treats a shrunken context as no growth and an unknown one as stale", async () => {
		const shrunk = await readyPrecompute();
		shrunk.control.tokens = 1_000;
		expect(shrunk.precompute.take(shrunk.host)).toBe(summary);
		const unknown = await readyPrecompute();
		unknown.control.tokens = null;
		expect(unknown.precompute.take(unknown.host)).toBeUndefined();
	});

	it("drops a summary whose leaf, first kept entry or model is gone", async () => {
		const leafGone = await readyPrecompute();
		leafGone.control.branch.delete("leaf-1");
		expect(leafGone.precompute.take(leafGone.host)).toBeUndefined();
		const keptGone = await readyPrecompute();
		keptGone.control.branch.delete("kept-1");
		expect(keptGone.precompute.take(keptGone.host)).toBeUndefined();
		const modelSwitched = await readyPrecompute();
		modelSwitched.control.modelKey = "model-b";
		expect(modelSwitched.precompute.take(modelSwitched.host)).toBeUndefined();
	});
});

describe("CompactionPrecompute invalidation and failures", () => {
	it("invalidate aborts the run and ignores its late result", async () => {
		const { precompute, host, runs } = setup();
		precompute.maybeStart(host);
		precompute.invalidate();
		expect(runAt(runs, 0).signal.aborted).toBe(true);
		expect(precompute.state.kind).toBe("idle");
		runAt(runs, 0).resolve(summary);
		await flush();
		expect(precompute.state.kind).toBe("idle");
		expect(precompute.take(host)).toBeUndefined();
	});

	it("invalidate drops a held summary and lets a new run start", async () => {
		const { precompute, host, runs } = await readyPrecompute();
		precompute.invalidate();
		expect(precompute.state.kind).toBe("idle");
		expect(precompute.maybeStart(host)).toBe(true);
		expect(runs).toHaveLength(2);
	});

	it("a late failure of an invalidated run is not counted", async () => {
		const { precompute, host, runs, onError } = setup();
		precompute.maybeStart(host);
		precompute.invalidate();
		runAt(runs, 0).reject(new Error("aborted"));
		await flush();
		expect(onError).not.toHaveBeenCalled();
		expect(precompute.maybeStart(host)).toBe(true);
	});

	it("turns off after two failures in a row, reporting each", async () => {
		const { precompute, host, runs, onError } = setup();
		for (let attempt = 1; attempt <= PRECOMPUTE_MAX_FAILURES; attempt++) {
			expect(precompute.maybeStart(host)).toBe(true);
			runAt(runs, attempt - 1).reject(new Error(`boom ${attempt}`));
			await flush();
		}
		expect(precompute.state.kind).toBe("disabled");
		expect(onError).toHaveBeenCalledTimes(2);
		expect(precompute.maybeStart(host)).toBe(false);
		precompute.invalidate();
		expect(precompute.state.kind).toBe("disabled");
	});

	it("a success resets the failure count, and a non-Error rejection is wrapped", async () => {
		const { precompute, host, runs, onError } = setup();
		precompute.maybeStart(host);
		runAt(runs, 0).reject("plain string" as unknown as Error);
		await flush();
		expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
		expect(precompute.state.kind).toBe("idle");
		precompute.maybeStart(host);
		runAt(runs, 1).resolve(summary);
		await flush();
		precompute.take(host);
		precompute.maybeStart(host);
		runAt(runs, 2).reject(new Error("again"));
		await flush();
		expect(precompute.state.kind).toBe("idle");
	});

	it("a session switch clears a disabled state and a held summary", async () => {
		const { precompute, host, runs } = setup();
		for (let attempt = 0; attempt < PRECOMPUTE_MAX_FAILURES; attempt++) {
			precompute.maybeStart(host);
			runAt(runs, attempt).reject(new Error("boom"));
			await flush();
		}
		expect(precompute.state.kind).toBe("disabled");
		precompute.onSessionSwitch();
		expect(precompute.state.kind).toBe("idle");
		expect(precompute.maybeStart(host)).toBe(true);
	});

	it("dispose stops new runs and aborts the running one", () => {
		const { precompute, host, runs } = setup();
		precompute.maybeStart(host);
		precompute.dispose();
		expect(runAt(runs, 0).signal.aborted).toBe(true);
		expect(precompute.maybeStart(host)).toBe(false);
	});

	it("uses the real clock when the host gives none", () => {
		const { precompute, host, control } = setup();
		control.lastAssistantAt = Date.now() - 1_000;
		const { clock: _, ...hostWithoutClock } = host;
		expect(precompute.maybeStart(hostWithoutClock)).toBe(true);
	});
});
