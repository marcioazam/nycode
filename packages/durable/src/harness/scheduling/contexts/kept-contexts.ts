/** Kept context ranges: advance with commits, expire when idle past `contextRetentionMs`. */
import type { ObservedCommit } from "../../../session/publication/commit-publisher.ts";
import type { ConversationId, EntryRecord } from "../../../types.ts";
import { advanceRange } from "../../context.ts";
import { contextRetentionMs } from "../coordination/host-calls.ts";
import type { SchedulerState } from "../model/state.ts";

/**
 * Extend each kept context range with the entries a stored commit appended to its conversation, so a later read
 * needs no Storage scan. Entries are published in ID order.
 */
export function advanceContexts(
	s: SchedulerState,
	publication: Extract<ObservedCommit, { readonly kind: "stored" }>,
): void {
	if (s.kept.contexts.size === 0) return;
	let appended: Map<ConversationId, EntryRecord[]> | undefined;
	for (const change of publication.changes) {
		if (change.type !== "entry" || !s.kept.contexts.has(change.value.conversationId)) continue;
		appended ??= new Map();
		const entries = appended.get(change.value.conversationId);
		if (entries === undefined) appended.set(change.value.conversationId, [change.value]);
		else entries.push(change.value);
	}
	if (appended === undefined) return;
	for (const [conversationId, entries] of appended) {
		// `appended` keys were found in `contexts` above, and dropping one context leaves the others.
		const kept = s.kept.contexts.get(conversationId)!;
		// An idle range past its retention is dropped here too: entry-only commits do not run `settleIdle()`, and a
		// host may decline the expiry timer. `expiresAt` was fixed when it went idle, so no settings are read here.
		if (kept.idleSince !== undefined && kept.expiresAt !== undefined && kept.expiresAt <= s.now()) {
			dropContext(s, conversationId);
			continue;
		}
		const range = advanceRange(kept.range, entries);
		if (range === undefined) dropContext(s, conversationId);
		else kept.range = range;
	}
}

/**
 * Drop the kept contexts idle for at least `retention`, oldest first, with the retention setting of now; with no
 * retention, every idle one, also those whose idle period a clock that went back makes start after now.
 */
export function expireContexts(s: SchedulerState, now: number, retention: number): void {
	for (const [conversationId, idleSince] of s.kept.idleOrder) {
		if (retention > 0 && now - idleSince < retention) return;
		dropContext(s, conversationId);
	}
}

/**
 * Start the idle period of a kept context in the expiry order. An idle period older than the newest one kept, which
 * a clock that went back starts, sorts the order again, and the newest is taken from what is kept then.
 */
export function markIdle(s: SchedulerState, conversationId: ConversationId, idleSince: number): void {
	s.kept.idleOrder.delete(conversationId);
	s.kept.idleOrder.set(conversationId, idleSince);
	if (s.kept.idleOrder.size === 1 || idleSince >= s.kept.idleNewest) {
		s.kept.idleNewest = idleSince;
		return;
	}
	const sorted = [...s.kept.idleOrder].sort((a, b) => a[1] - b[1]);
	s.kept.idleOrder.clear();
	// Ascending, so the last one set is the newest.
	for (const [id, since] of sorted) {
		s.kept.idleOrder.set(id, since);
		s.kept.idleNewest = since;
	}
}

/** Forget a kept context, idle or not, and its place in the expiry order. */
export function dropContext(s: SchedulerState, conversationId: ConversationId): void {
	s.kept.contexts.delete(conversationId);
	s.kept.idleOrder.delete(conversationId);
}

/**
 * Drop the expired contexts when the earliest idle context expires, on a background timer, which never keeps the
 * process alive. Where the host declines it, as the default does in Cloudflare Workers, none is kept: a pending timer
 * could keep a Durable Object from being evicted, and eviction frees the contexts. There, task changes alone check
 * expiry.
 */
export function scheduleExpiry(s: SchedulerState): void {
	const oldest = s.kept.idleOrder.values().next();
	const at = oldest.done === true ? undefined : oldest.value + contextRetentionMs(s);
	if (s.kept.expiry !== undefined && s.kept.expiry.at === at) return;
	s.kept.expiry?.disarm();
	s.kept.expiry = undefined;
	if (at === undefined || s.closing) return;
	const disarm = s.timers.background(() => {
		s.kept.expiry = undefined;
		expireContexts(s, s.now(), contextRetentionMs(s));
		scheduleExpiry(s);
	}, at - s.now());
	if (disarm !== undefined) s.kept.expiry = { at, disarm };
}
