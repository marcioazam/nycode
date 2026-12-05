// Prompt cache warming policy shared by Nycode's hosts: when a refresh is due, whether a request can be replayed, and
// whether a refresh pays for itself. Hosts own the scheduling; this module owns the numbers.
import { calculateCost } from "../model-runtime/model-cost.ts";
import { hasApi } from "../model-runtime/model-identity.ts";
import type { Usage } from "../types/messages.ts";
import type { Api, Model } from "../types/model-types.ts";
import type { SimpleStreamOptions } from "../types/request-options.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";

/** Whether a refresh is sent ("warm") or warming ends until the next real request ("stop"). */
export type CacheWarmingAction = "warm" | "stop";

/** "streaming" while the agent run that sent the request is still active; "idle" after it settled. */
export type CacheWarmingPhase = "streaming" | "idle";

/** Inputs and outcome of one warm-or-stop decision. */
export interface CacheWarmingDecision {
	phase: CacheWarmingPhase;
	/** Price of this refresh: a cache read of the prompt plus one output token. */
	warmCost: number;
	/** Extra price of the next real request if the cache entry is lost. */
	missCost: number;
	/** Estimated chance that a real request arrives before the entry expires. */
	continuationProbability: number;
	/** `continuationProbability * missCost - warmCost`. */
	expectedSavings: number;
	/** False when the prompt size or the model's prices are unknown. */
	economicsAvailable: boolean;
	/** "warm" when `expectedSavings` is at least `CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS`. */
	action: CacheWarmingAction;
}

/** Streaming warming never continues past this long after the real request that started it. */
export const CACHE_WARMING_MAX_AGE_MS = 60 * 60_000;

/** Idle warming uses a shorter horizon because continuation estimates become less reliable with age. */
export const CACHE_WARMING_MAX_IDLE_AGE_MS = 30 * 60_000;

/** A refresh is sent only when it is expected to save at least this many dollars. */
export const CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS = 0.05;

/**
 * Chance that a real request arrives before the cache entry expires while the agent sits idle. Measured from our own
 * usage; per-session estimates were not better than this constant.
 */
export const CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY = 0.15;

/**
 * nycode: the idle chance by time since the last real request. Measured on 14 days of settled Anthropic turns
 * (docs/audits/economia-contexto-2026-12-01/implementacao.md, A6.1): 0.33 at the first refresh (4.5 min), 0.21 at
 * the second (9 min), then 0.14 and about 0.08. Later refreshes keep the constant: at the measured value they still
 * have a positive expected value at Opus prices, and lowering it would stop them.
 */
export function getIdleContinuationProbability(sinceRequestMs: number): number {
	if (sinceRequestMs < 7 * 60_000) return 0.3;
	if (sinceRequestMs < 11.5 * 60_000) return 0.2;
	return CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY;
}

/** Refresh at 90% of the TTL while preserving at least ten seconds of margin. */
export function getCacheWarmingDelayMs(ttlMs: number): number | undefined {
	if (ttlMs <= 10_000) return undefined;
	return Math.max(1, Math.floor(Math.min(ttlMs * 0.9, ttlMs - 10_000)));
}

/**
 * Lifetime of the prompt cache entry a request writes, from the model's `promptCache` tier for the retention the
 * request used. Undefined when the model has no lifetime for that tier or caching is off.
 */
export function getPromptCacheTtlMs(model: Model<Api>, options: SimpleStreamOptions | undefined): number | undefined {
	const retention =
		options?.cacheRetention ??
		(getProviderEnvValue("NYCODE_CACHE_RETENTION", options?.env) === "long" ? "long" : "short");
	if (retention === "none") return undefined;
	const seconds = model.promptCache?.[retention];
	return seconds === undefined ? undefined : seconds * 1000;
}

/**
 * Whether replaying the request with a one-token output cap leaves its cache entry untouched. Anthropic's budget-based
 * thinking (Claude models without adaptive thinking) derives `budget_tokens` from `max_tokens`; the replay would get a
 * different budget, which Anthropic keys the message cache on, and the model could still think for thousands of tokens.
 */
export function isCacheWarmingReplayable(model: Model<Api>, options: SimpleStreamOptions | undefined): boolean {
	if (!options?.reasoning || !hasApi(model, "anthropic-messages")) return true;
	return model.compat?.forceAdaptiveThinking === true;
}

/**
 * The options of a refresh: the request's own, capped at `maxTokens` (default 1, or 0 for zero-output prewarm on
 * endpoints that accept it), without retries, and without replacing the conversation's provider thread state.
 */
export function getCacheWarmingRequestOptions<T extends SimpleStreamOptions>(
	options: T,
	signal: AbortSignal,
	maxTokens = 1,
): T {
	return { ...options, maxTokens, disableContinuation: true, maxRetries: 0, signal };
}

/**
 * Decide whether refreshing the cache entry of a `promptTokens`-token request pays for itself in `phase`.
 * `sinceRequestMs` is the time since the last real request; without it the idle estimate is the constant.
 */
export function evaluateCacheWarming(
	model: Model<Api>,
	promptTokens: number,
	phase: CacheWarmingPhase,
	sinceRequestMs = Number.POSITIVE_INFINITY,
): CacheWarmingDecision {
	const cacheHitCost = price(model, { cacheRead: promptTokens });
	const cacheMissCost = price(
		model,
		model.cost.cacheWrite > 0 ? { cacheWrite: promptTokens } : { input: promptTokens },
	);
	const warmCost = price(model, { cacheRead: promptTokens, output: 1 });
	const missCost = Math.max(0, cacheMissCost - cacheHitCost);
	const continuationProbability = phase === "idle" ? getIdleContinuationProbability(sinceRequestMs) : 1;
	const economicsAvailable = promptTokens > 0 && (cacheHitCost > 0 || cacheMissCost > 0);
	const expectedSavings = continuationProbability * missCost - warmCost;
	return {
		phase,
		warmCost,
		missCost,
		continuationProbability,
		expectedSavings,
		economicsAvailable,
		action: expectedSavings >= CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS ? "warm" : "stop",
	};
}

function price(
	model: Model<Api>,
	tokens: Partial<Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">>,
): number {
	const usage: Usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...tokens,
	};
	return calculateCost(model, usage).total;
}
