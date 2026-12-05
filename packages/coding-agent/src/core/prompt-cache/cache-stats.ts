import { createHash } from "node:crypto";
import type { AnthropicContextManagementDiagnostic, AssistantMessage, Message, TranscriptContext } from "@nycode/ai";
import { getInitialSystemMessage } from "@nycode/ai";
import type { SessionEntry } from "../session/session-manager.ts";

/**
 * Prompt-cache TTL: idle gaps longer than this are worth mentioning as the
 * likely cause of a miss. Anthropic's default cache TTL is 5 minutes.
 */
export const CACHE_TTL_MS = 5 * 60 * 1000;

/** Per-turn misses at or below this are cache breakpoint granularity noise. */
const NOISE_FLOOR_TOKENS = 1024;

/** Probable cause of a prompt-cache miss on a turn. */
export type CacheMissCause =
	| "ttl_expired"
	| "model_changed"
	| "system_prompt_changed"
	| "tools_changed"
	| "thinking_changed"
	| "prefix_mutated";

/** A counted cache miss on a single assistant message. */
export interface CacheMiss {
	/** Prompt tokens that were in the previous turn's prompt but not read from cache. */
	missedTokens: number;
	/** Extra dollars paid vs. a full cache hit; 0 when pricing is unknown. */
	missedCost: number;
	/** Milliseconds since the previous request (which last refreshed the cache). */
	idleMs: number;
	/** True when the model changed relative to the previous request. */
	modelChanged: boolean;
	/** Classified cause of this cache miss. */
	cause: CacheMissCause;
	/** Request component whose content differed from the previous request; absent when no fingerprints were available or nothing differed. */
	component?: CacheBreakComponent;
	/** For `component: "messages"`: transcript index of the first message that differs (0 is the leading system message) (or the new length when the history shrank). */
	firstDivergentIndex?: number;
}

/** Which part of the prompt prefix changed between two consecutive session requests. */
export type CacheBreakComponent = "system" | "tools" | "messages";

/**
 * SHA-256 fingerprint of one session request. Computed from the `TranscriptContext` the agent hands to the model
 * runtime (leading system message = prompt + tool declarations, then the history), not from the final provider
 * payload: that payload is built per API behind the runtime and is a pure function of the transcript, so a change
 * here is a change on the wire.
 */
export interface RequestFingerprint {
	/** Prompt text and sections of the leading system message. */
	systemHash: string;
	/** Tool declarations of the leading system message. */
	toolsHash: string;
	/** One hash per transcript message (the leading system message included), in order. */
	messagePrefixHashes: string[];
}

/** The last two session requests, oldest first; `current` is the request the message being checked answered. */
export interface RequestFingerprintPair {
	previous?: RequestFingerprint;
	current?: RequestFingerprint;
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

// Completed messages are immutable in a request context, so one hash per object is enough.
const messageHashes = new WeakMap<object, string>();

function hashMessage(message: Message): string {
	const cached = messageHashes.get(message);
	if (cached !== undefined) return cached;
	// Only fields that reach the wire: timestamps and usage never do.
	let wire: unknown;
	switch (message.role) {
		case "system":
			wire = {
				role: message.role,
				content: message.content,
				sections: message.sections,
				sectionUpdates: message.sectionUpdates,
				toolsAdded: message.toolsAdded,
				toolsRemoved: message.toolsRemoved,
			};
			break;
		case "user":
		case "assistant":
			wire = { role: message.role, content: message.content };
			break;
		case "toolResult":
			wire = {
				role: message.role,
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				content: message.content,
				isError: message.isError,
			};
			break;
	}
	const hash = sha256(JSON.stringify(wire));
	messageHashes.set(message, hash);
	return hash;
}

export function fingerprintRequest(context: TranscriptContext): RequestFingerprint {
	const lead = getInitialSystemMessage(context.messages);
	return {
		systemHash: sha256(JSON.stringify([lead?.content ?? "", lead?.sections ?? {}])),
		toolsHash: sha256(JSON.stringify(lead?.toolsAdded ?? [])),
		messagePrefixHashes: context.messages.map(hashMessage),
	};
}

/** First component that differs between two requests, or undefined when the prefix is intact (appends are fine). */
export function diffRequestFingerprints(
	previous: RequestFingerprint,
	current: RequestFingerprint,
): { component: CacheBreakComponent; firstDivergentIndex?: number } | undefined {
	if (previous.toolsHash !== current.toolsHash) return { component: "tools" };
	if (previous.systemHash !== current.systemHash) return { component: "system" };
	const prev = previous.messagePrefixHashes;
	const cur = current.messagePrefixHashes;
	const shared = Math.min(prev.length, cur.length);
	for (let i = 0; i < shared; i++) {
		if (prev[i] !== cur[i]) return { component: "messages", firstDivergentIndex: i };
	}
	return cur.length < prev.length ? { component: "messages", firstDivergentIndex: cur.length } : undefined;
}

/** Short suffix naming the request component that changed, or "" when unknown (for the transcript notice). */
export function cacheMissComponentLabel(miss: CacheMiss): string {
	if (miss.component === "messages") {
		return miss.firstDivergentIndex === undefined ? "" : ` (message #${miss.firstDivergentIndex} changed)`;
	}
	return miss.component ? ` (${miss.component} changed)` : "";
}

/** Remembers the fingerprints of the last two session requests. */
export class RequestFingerprintTracker {
	private pair: RequestFingerprintPair = {};

	record(context: TranscriptContext): void {
		const current = fingerprintRequest(context);
		// A retry resends the same request: replacing `previous` with it would hide the diff against the request
		// the cache was actually built from.
		const last = this.pair.current;
		if (
			last &&
			diffRequestFingerprints(last, current) === undefined &&
			last.messagePrefixHashes.length === current.messagePrefixHashes.length
		) {
			return;
		}
		this.pair = { ...(last !== undefined ? { previous: last } : {}), current };
	}

	snapshot(): RequestFingerprintPair {
		return this.pair;
	}
}

export interface CacheWasteTotals {
	missedTokens: number;
	missedCost: number;
	/** Number of counted misses (turns above the noise floor). */
	missCount: number;
	/** Number of intentional context rewrites (compaction, branch summary, context_edit, or server context_management edits). */
	expectedRebuilds: number;
	/** Cause of the most recent counted miss, if any. */
	lastMissCause?: CacheMissCause;
}

export interface PromptCacheSummary extends CacheWasteTotals {
	/** Cumulative cache hit rate across assistant turns (0..1), or undefined when no cacheable tokens were seen. */
	hitRate?: number;
}

/** Minimal pricing lookup, satisfied by ModelRuntime. Cost is $/million tokens. */
export interface ModelPriceSource {
	getModel(provider: string, modelId: string): { cost: { cacheRead: number } } | undefined;
}

/** The last request seen by the scan; everything in its prompt should be cached. */
interface PreviousRequest {
	promptTokens: number;
	modelKey: string;
	timestamp: number;
	/**
	 * Sticky: some earlier request in this scan segment reported cache activity.
	 * Distinguishes a total miss on a cache-read-only provider (OpenAI-style,
	 * writes unreported) from a provider that never reports caching at all.
	 */
	reportedCache: boolean;
}

/**
 * Compute the cache miss for one assistant message relative to the previous
 * request. Returns undefined when nothing is counted: first turn, after a
 * reset, no cache activity ever reported (provider without cache support), or
 * miss below the noise floor.
 */
function detectMiss(
	prev: PreviousRequest | undefined,
	message: AssistantMessage,
	models: ModelPriceSource,
	fingerprints?: RequestFingerprintPair,
): CacheMiss | undefined {
	const usage = message.usage;
	const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
	// A zero-cache turn only counts when cache activity was reported before:
	// on cache-read-only providers that is a total miss, while on providers
	// that never report caching it means nothing.
	if (!prev || promptTokens <= 0 || (usage.cacheRead + usage.cacheWrite === 0 && !prev.reportedCache)) {
		return undefined;
	}

	const missedTokens = Math.min(prev.promptTokens, promptTokens) - usage.cacheRead;
	if (missedTokens <= NOISE_FLOOR_TOKENS) return undefined;

	// Extra cost = missed tokens billed at the actual paid rate (input/cacheWrite,
	// incl. write premium) instead of the cache-read rate. Missed tokens can only
	// land in the input or cacheWrite buckets, so the paid rate comes straight
	// from this message's own cost breakdown.
	const paidTokens = usage.input + usage.cacheWrite;
	const paidPerToken = paidTokens > 0 ? (usage.cost.input + usage.cost.cacheWrite) / paidTokens : 0;
	const readPerToken =
		usage.cacheRead > 0
			? usage.cost.cacheRead / usage.cacheRead
			: (models.getModel(message.provider, message.model)?.cost.cacheRead ?? 0) / 1_000_000;

	const idleMs = Math.max(0, message.timestamp - prev.timestamp);
	const modelChanged = `${message.provider}/${message.model}` !== prev.modelKey;
	const cause: CacheMissCause = modelChanged
		? "model_changed"
		: idleMs >= CACHE_TTL_MS
			? "ttl_expired"
			: "prefix_mutated";

	const diff =
		fingerprints?.previous && fingerprints.current
			? diffRequestFingerprints(fingerprints.previous, fingerprints.current)
			: undefined;

	return {
		missedTokens,
		missedCost: missedTokens * Math.max(0, paidPerToken - readPerToken),
		idleMs,
		modelChanged,
		cause,
		...diff,
	};
}

function asPreviousRequest(message: AssistantMessage, reportedCache: boolean): PreviousRequest | undefined {
	const usage = message.usage;
	const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
	if (promptTokens <= 0) return undefined;
	return {
		promptTokens,
		modelKey: `${message.provider}/${message.model}`,
		timestamp: message.timestamp,
		reportedCache: reportedCache || usage.cacheRead + usage.cacheWrite > 0,
	};
}

/** Whether an assistant message had server-side Anthropic context_management edits applied. */
function hasAppliedContextManagementEdits(message: AssistantMessage): boolean {
	if (!message.diagnostics || message.diagnostics.length === 0) return false;
	for (const diagnostic of message.diagnostics) {
		if (diagnostic.type !== "anthropic_context_management") continue;
		const typed = diagnostic as AnthropicContextManagementDiagnostic;
		if (Array.isArray(typed.appliedEdits) && typed.appliedEdits.length > 0) return true;
		const detailsEdits = diagnostic.details?.appliedEdits;
		if (Array.isArray(detailsEdits) && detailsEdits.length > 0) return true;
	}
	return false;
}

function scan(
	entries: readonly SessionEntry[],
	models: ModelPriceSource,
): {
	prev: PreviousRequest | undefined;
	totals: CacheWasteTotals;
	misses: Map<AssistantMessage, CacheMiss>;
	promptTokensTotal: number;
	cacheReadTotal: number;
} {
	let prev: PreviousRequest | undefined;
	const totals: CacheWasteTotals = { missedTokens: 0, missedCost: 0, missCount: 0, expectedRebuilds: 0 };
	const misses = new Map<AssistantMessage, CacheMiss>();
	let promptTokensTotal = 0;
	let cacheReadTotal = 0;

	for (const entry of entries) {
		if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "context_edit") {
			// The context legitimately changed (compaction, branch summary, or local microcompact);
			// the next turn's prompt is intentionally rewritten rather than an unexpected miss.
			// Model switches are NOT exempt: they re-bill the full prompt and should be counted.
			if (prev !== undefined) {
				totals.expectedRebuilds += 1;
				prev = undefined;
			}
			continue;
		}
		if (entry.type === "usage" && entry.kind === "cache_warm") {
			const promptTokens = entry.usage.input + entry.usage.cacheRead + entry.usage.cacheWrite;
			const parsedTs = Date.parse(entry.timestamp);
			if (promptTokens > 0 && Number.isFinite(parsedTs)) {
				prev = {
					promptTokens,
					modelKey: `${entry.provider}/${entry.model}`,
					timestamp: parsedTs,
					reportedCache: true,
				};
			}
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			const u = entry.message.usage;
			const turnPrompt = u.input + u.cacheRead + u.cacheWrite;
			if (turnPrompt > 0) {
				promptTokensTotal += turnPrompt;
				cacheReadTotal += u.cacheRead;
			}
			const reportedCacheBefore = prev?.reportedCache ?? false;
			if (hasAppliedContextManagementEdits(entry.message)) {
				if (prev !== undefined) {
					totals.expectedRebuilds += 1;
					prev = undefined;
				}
			}
			const miss = detectMiss(prev, entry.message, models);
			if (miss) {
				totals.missedTokens += miss.missedTokens;
				totals.missedCost += miss.missedCost;
				totals.missCount += 1;
				totals.lastMissCause = miss.cause;
				misses.set(entry.message, miss);
			}
			prev = asPreviousRequest(entry.message, reportedCacheBefore) ?? prev;
		}
	}
	return { prev, totals, misses, promptTokensTotal, cacheReadTotal };
}

/**
 * Cumulative cache waste across a session: prompt tokens that should have been
 * cache reads (they were in the previous turn's prompt) but were re-billed.
 */
export function computeCacheWaste(entries: readonly SessionEntry[], models: ModelPriceSource): CacheWasteTotals {
	return scan(entries, models).totals;
}

/** Cumulative prompt-cache hit rate, waste totals, and most recent miss cause. */
export function computePromptCacheSummary(
	entries: readonly SessionEntry[],
	models: ModelPriceSource,
): PromptCacheSummary {
	const scanned = scan(entries, models);
	return {
		...scanned.totals,
		...(scanned.promptTokensTotal > 0 ? { hitRate: scanned.cacheReadTotal / scanned.promptTokensTotal } : {}),
	};
}

/**
 * All counted cache misses across a session, keyed by the assistant message
 * (by reference) that paid for them. Used to re-derive transcript notices when
 * rebuilding the chat from entries (resume, post-compaction rebuild).
 */
export function collectCacheMisses(
	entries: SessionEntry[],
	models: ModelPriceSource,
): Map<AssistantMessage, CacheMiss> {
	return scan(entries, models).misses;
}

/**
 * Detect a cache miss on a just-completed assistant message.
 * `entries` must not yet contain `message` (message_end fires before persistence).
 * `fingerprints` (the last two session requests) names the component that changed.
 */
export function detectCacheMiss(
	entries: SessionEntry[],
	message: AssistantMessage,
	models: ModelPriceSource,
	fingerprints?: RequestFingerprintPair,
): CacheMiss | undefined {
	if (hasAppliedContextManagementEdits(message)) return undefined;
	return detectMiss(scan(entries, models).prev, message, models, fingerprints);
}

/**
 * Prompt tokens the next request re-reads uncached if the user switches to `nextModelKey`
 * (`provider/model`) now, or undefined when the switch loses no warm cache. The prompt cache is per model.
 * The previous request is the miss scan's: after resets, zero-usage messages and cache_warm entries.
 */
export function modelSwitchCacheLoss(
	entries: readonly SessionEntry[],
	nextModelKey: string,
	now: number,
	models: ModelPriceSource,
): number | undefined {
	const prev = scan(entries, models).prev;
	// shortcut: assumes the 5 min TTL, so a cache the provider keeps for 1 h gets no notice after 5 idle minutes; take the TTL from the request's retention if that matters.
	if (!prev?.reportedCache || prev.modelKey === nextModelKey || now - prev.timestamp >= CACHE_TTL_MS) {
		return undefined;
	}
	return prev.promptTokens > NOISE_FLOOR_TOKENS ? prev.promptTokens : undefined;
}
