// Why a model call missed the prompt cache, for /diagnostico: the first call of a session is cold, then a miss is put
// down to a model switch, a compaction in between, an idle gap past the provider's cache TTL, or, failing those, a
// change in the prompt prefix. A call that read at least half its prompt from the cache is a hit.

export interface CacheCall {
	at: number;
	model: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	/** Whether the call wrote to the 1-hour cache (Anthropic), which sets the TTL used for the idle check. */
	longTtl?: boolean;
}

export type CacheMissAttribution =
	| { kind: "hit" }
	| { kind: "cold_start" }
	| { kind: "ttl_expired"; idleSeconds: number }
	| { kind: "model_switched"; fromModel: string; toModel: string }
	| { kind: "compaction_or_fold" }
	| { kind: "prefix_mutation" };

const SHORT_TTL_MS = 5 * 60_000;
const LONG_TTL_MS = 60 * 60_000;

/** The attribution of each call, in order; `compactions` are the times compactions finished. */
export function attributeCacheMisses(
	calls: readonly CacheCall[],
	compactions: readonly number[],
): CacheMissAttribution[] {
	return calls.map((call, i): CacheMissAttribution => {
		const prompt = call.input + call.cacheRead + call.cacheWrite;
		if (prompt > 0 && call.cacheRead * 2 >= prompt) return { kind: "hit" };
		const previous = calls[i - 1];
		if (!previous) return { kind: "cold_start" };
		if (previous.model !== call.model)
			return { kind: "model_switched", fromModel: previous.model, toModel: call.model };
		if (compactions.some((t) => t > previous.at && t <= call.at)) return { kind: "compaction_or_fold" };
		const idle = call.at - previous.at;
		if (idle > (previous.longTtl ? LONG_TTL_MS : SHORT_TTL_MS))
			return { kind: "ttl_expired", idleSeconds: Math.round(idle / 1000) };
		return { kind: "prefix_mutation" };
	});
}

/** Misses counted by cause (hits and the cold start left out). */
export function missCounts(attributions: readonly CacheMissAttribution[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const a of attributions) {
		if (a.kind === "hit" || a.kind === "cold_start") continue;
		counts[a.kind] = (counts[a.kind] ?? 0) + 1;
	}
	return counts;
}
