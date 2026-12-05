/**
 * Background compaction summary (OpenCode audit finding 06, `experimental.compactPrecompute`).
 *
 * Problem: the summary request blocks the end of the turn that crosses the threshold, and 30-60 s of
 * waiting is paid at the worst moment. Example: a 200k window with 16k reserve compacts at 183.6k;
 * the turn that ends at 184k then waits for the whole summary.
 * Solution: shortly before the threshold, while the prompt cache of the last response is still alive,
 * summarize the session through the cache-reuse request (the session's own prefix, read from cache)
 * in the background and hold the result. It is applied only when compaction is due, so extension
 * hooks and the visible compaction still happen at that point, and the held summary never rewrites
 * the prefix earlier. A summary is dropped when the branch moved or the tail grew past
 * TAIL_SHARE of its budget, and the caller falls back to the normal request.
 *
 * Wiring (`agent-session.ts`) supplies the host functions; the state machine lives here.
 */

import type { CompactionResult } from "../compaction.ts";

/** Start this many tokens before the threshold, capped by the share of the window below. */
export const PRECOMPUTE_LEAD_TOKENS = 60_000;
export const PRECOMPUTE_LEAD_WINDOW_SHARE = 0.25;
/** Margin kept under the cache lifetime: the request itself takes time to reach the provider. */
export const PRECOMPUTE_CACHE_MARGIN_MS = 30_000;
/** A held summary is stale once the tail grew by this share of the tail budget. */
export const PRECOMPUTE_TAIL_SHARE = 0.4;
/** Failures in a row that turn the feature off for the session. */
export const PRECOMPUTE_MAX_FAILURES = 2;

export interface PrecomputeClock {
	now(): number;
}

const DEFAULT_CLOCK: PrecomputeClock = { now: () => Date.now() };

/** Everything the state machine reads or does, injected so it needs no session. */
export interface CompactionPrecomputeHost {
	/** `experimental.compactPrecompute`. */
	isEnabled: () => boolean;
	/** A compaction or a precompute-blocking run (manual, threshold, overflow) is in progress. */
	isCompacting: () => boolean;
	/** The summary request may be routed elsewhere for a virtual model: no cache to read. */
	isVirtualModel: () => boolean;
	/** An extension handles `session_before_compact`; that hook must only fire when the summary is applied. */
	hasBeforeCompactHandler: () => boolean;
	getContextTokens: () => number | null | undefined;
	getContextWindow: () => number | undefined;
	getReserveTokens: () => number;
	/** Tokens the compaction keeps verbatim (`keepRecentTokens`); the tail validity budget. */
	getTailBudgetTokens: () => number;
	/** Timestamp (ms) of the last assistant response, whose request wrote or read the cache. */
	getLastAssistantAt: () => number | undefined;
	/** Lifetime of the cache entry that response wrote; undefined when caching is off. */
	getCacheTtlMs: () => number | undefined;
	getLeafId: () => string | null;
	/** Identifies the session model; a switch rebuilds the cache, so a held summary is dropped. */
	getModelKey: () => string;
	/** Whether the entry is on the session's current branch. */
	isOnBranch: (entryId: string) => boolean;
	/** Summarize the session through the cache-reuse request; must honor `signal` and never touch the UI. */
	run: (signal: AbortSignal) => Promise<CompactionResult>;
	onError?: (error: Error) => void;
	clock?: PrecomputeClock;
}

export type PrecomputeState =
	| { kind: "idle" }
	| { kind: "running"; generation: number }
	| { kind: "ready"; result: CompactionResult; leafId: string; tokensAtStart: number; modelKey: string }
	| { kind: "disabled" };

/** Holds at most one background summary per session branch. */
export class CompactionPrecompute {
	private current: PrecomputeState = { kind: "idle" };
	private controller: AbortController | undefined;
	private generation = 0;
	private failures = 0;
	private disposed = false;

	get state(): PrecomputeState {
		return this.current;
	}

	/** Start a background summary when every condition holds; returns whether one started. */
	maybeStart(host: CompactionPrecomputeHost): boolean {
		if (this.disposed || this.current.kind !== "idle" || !host.isEnabled()) return false;
		if (host.isCompacting() || host.isVirtualModel() || host.hasBeforeCompactHandler()) return false;
		const leafId = host.getLeafId();
		const tokens = host.getContextTokens();
		const window = host.getContextWindow();
		if (!leafId || tokens == null || window === undefined || window <= 0) return false;
		const threshold = window - host.getReserveTokens();
		if (threshold <= 0) return false;
		const lead = Math.min(PRECOMPUTE_LEAD_TOKENS, window * PRECOMPUTE_LEAD_WINDOW_SHARE);
		// At or past the threshold compaction is due now: a held summary would arrive too late.
		if (tokens <= threshold - lead || tokens > threshold) return false;
		const lastAt = host.getLastAssistantAt();
		const ttl = host.getCacheTtlMs();
		const clock = host.clock ?? DEFAULT_CLOCK;
		// Without a live cache the request would write the whole prefix again.
		if (lastAt === undefined || ttl === undefined || clock.now() - lastAt >= ttl - PRECOMPUTE_CACHE_MARGIN_MS) {
			return false;
		}
		this.begin(host, leafId, tokens);
		return true;
	}

	/** Consume the held summary when it is still valid; undefined otherwise. A running one is dropped. */
	take(host: CompactionPrecomputeHost): CompactionResult | undefined {
		const held = this.current;
		if (held.kind === "running") {
			this.invalidate();
			return undefined;
		}
		if (held.kind !== "ready") return undefined;
		this.current = { kind: "idle" };
		if (held.modelKey !== host.getModelKey()) return undefined;
		if (!host.isOnBranch(held.leafId) || !host.isOnBranch(held.result.firstKeptEntryId)) return undefined;
		const tokens = host.getContextTokens();
		const grown = tokens == null ? Number.POSITIVE_INFINITY : Math.max(0, tokens - held.tokensAtStart);
		return grown < host.getTailBudgetTokens() * PRECOMPUTE_TAIL_SHARE ? held.result : undefined;
	}

	/** Drop the held or running summary (tree move, session or model switch, rewind, microcompaction). */
	invalidate(): void {
		this.generation += 1;
		this.controller?.abort();
		this.controller = undefined;
		if (this.current.kind !== "disabled") this.current = { kind: "idle" };
	}

	/** A new session starts clean, failures included. */
	onSessionSwitch(): void {
		this.invalidate();
		this.failures = 0;
		this.current = { kind: "idle" };
	}

	dispose(): void {
		this.disposed = true;
		this.invalidate();
	}

	private begin(host: CompactionPrecomputeHost, leafId: string, tokensAtStart: number): void {
		const generation = ++this.generation;
		const controller = new AbortController();
		this.controller = controller;
		this.current = { kind: "running", generation };
		const modelKey = host.getModelKey();
		host.run(controller.signal).then(
			(result) => {
				// A newer generation means invalidate() ran meanwhile: this result belongs to a dead branch.
				if (generation !== this.generation) return;
				this.controller = undefined;
				this.failures = 0;
				this.current = { kind: "ready", result, leafId, tokensAtStart, modelKey };
			},
			(error: unknown) => {
				if (generation !== this.generation) return;
				this.controller = undefined;
				this.failures += 1;
				this.current = this.failures >= PRECOMPUTE_MAX_FAILURES ? { kind: "disabled" } : { kind: "idle" };
				host.onError?.(error instanceof Error ? error : new Error(String(error)));
			},
		);
	}
}
