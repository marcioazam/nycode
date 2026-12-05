/** After task changes: resolve idle waiters, then start or end the idle periods of kept contexts. */
import type { ConversationId } from "../../../types.ts";
import { contextRetentionMs } from "../coordination/host-calls.ts";
import type { SchedulerState } from "../model/state.ts";
import { isIdle, isInactive } from "../ownership/idle.ts";
import { dropContext, expireContexts, markIdle, scheduleExpiry } from "./kept-contexts.ts";

/**
 * After task changes below the conversations in `scopes` (every conversation when undefined): resolve their idle
 * waiters and the Harness-wide ones, drop the kept contexts whose idle period passed the retention, then start or end
 * the idle periods of the kept contexts in `scopes`. A task change can change the idleness only of the conversations
 * above it, so no check visits every conversation.
 */
export function settleIdle(s: SchedulerState, scopes: ReadonlySet<ConversationId> | undefined): void {
	const all = scopes === undefined || s.tree.unknownsChanged;
	s.tree.unknownsChanged = false;
	if (all) s.kept.fullIdleChecks++;
	resolveIdleWaiters(s, all ? undefined : scopes);
	const now = s.now();
	const retention = contextRetentionMs(s);
	// Expired first: a context past its retention is dropped even when the same commit makes it busy again.
	expireContexts(s, now, retention);
	for (const conversationId of all ? [...s.kept.contexts.keys()] : scopes) {
		const kept = s.kept.contexts.get(conversationId);
		if (kept === undefined) continue;
		if (!isInactive(s, conversationId)) {
			if (kept.idleSince === undefined) continue;
			kept.idleSince = undefined;
			s.kept.idleOrder.delete(conversationId);
		} else if (retention <= 0) {
			dropContext(s, conversationId);
		} else if (kept.idleSince === undefined) {
			kept.idleSince = now;
			kept.expiresAt = now + retention;
			markIdle(s, conversationId, now);
		}
	}
	scheduleExpiry(s);
}

/** Resolve the idle waiters of the conversations in `scopes` (all when undefined) and the Harness-wide ones. */
export function resolveIdleWaiters(s: SchedulerState, scopes: ReadonlySet<ConversationId> | undefined): void {
	for (const conversationId of s.idleWaiters.keys()) {
		if (conversationId !== undefined && scopes !== undefined && !scopes.has(conversationId)) continue;
		if (isIdle(s, conversationId)) s.idleWaiters.resolve(conversationId);
	}
}
