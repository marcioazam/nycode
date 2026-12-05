/** Idleness of a conversation scope and of the whole Harness. */
import { ROOTS_KEY } from "../../../session/keys.ts";
import type { ConversationId } from "../../../types.ts";
import { recordRead } from "../coordination/decision-region.ts";
import { conversationNode, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { parked } from "../model/task-records.ts";
import type { AnyTaskRecord, Scope } from "../model/types.ts";
import { inScope } from "./cancellation.ts";
import { walkDown } from "./walks.ts";

/** No live non-background task in the scope; a task whose owner edges are not loaded yet counts as inside. */
export function isIdle(s: SchedulerState, conversationId: ConversationId | undefined): boolean {
	return isQuiet(s, conversationId, () => true);
}

/**
 * Whether a kept context's conversation is inactive (spec suspendable §8): idle, or with all its live work parked
 * (`parked()`), which holds no invocation however long it waits.
 */
export function isInactive(s: SchedulerState, conversationId: ConversationId): boolean {
	return isQuiet(s, conversationId, (record) => !parked(record));
}

/** No live non-background task in the scope that `counts`; one whose owner edges are not loaded yet counts as inside. */
function isQuiet(
	s: SchedulerState,
	conversationId: ConversationId | undefined,
	counts: (record: AnyTaskRecord) => boolean,
): boolean {
	const scope: Scope =
		conversationId === undefined ? { kind: "roots" } : { kind: "conversation", conversation: conversationId };
	// In a decision region, global idle reads the roots it starts from.
	if (conversationId === undefined) recordRead(s, ROOTS_KEY);
	// Tasks whose chain is not loaded are not listed below their scope yet; one counts as inside unless its walk up
	// decides otherwise.
	for (const id of s.tree.unloaded) {
		const record = s.live.get(id);
		if (
			record !== undefined &&
			!record.background &&
			counts(record) &&
			inScope(s, parentOf(record), scope) !== false
		) {
			return false;
		}
	}
	const starts = conversationId === undefined ? s.tree.roots : [conversationId];
	for (const start of starts) {
		for (const { node, live } of walkDown(s, conversationNode(start))) {
			if (live !== undefined && !node.background && counts(live)) return false;
		}
	}
	return true;
}
