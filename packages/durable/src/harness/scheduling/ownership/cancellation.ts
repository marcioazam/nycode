/** Scope membership and cancellation intent reaching a node through its owners. */
import { INTENT_KEY } from "../../../session/keys.ts";
import { recordRead } from "../coordination/decision-region.ts";
import type { SchedulerState } from "../model/state.ts";
import { cancellationIntent } from "../model/task-records.ts";
import type { AnyTaskRecord, Scope, Up } from "../model/types.ts";
import { walkUp } from "./walks.ts";

/**
 * Whether ordinary traversal from `scope` reaches `start`: walking up reaches the scope's conversation, or an
 * ownerless one for `roots`, without crossing a background owner, unless `crossBackground`. `undefined` while an
 * edge is not loaded.
 */
export function inScope(s: SchedulerState, start: Up, scope: Scope, crossBackground = false): boolean | undefined {
	recordRead(s, INTENT_KEY);
	for (const step of walkUp(s, start)) {
		if (step.kind === "unknown") return undefined;
		if (step.kind === "conversation") {
			if (scope.kind === "conversation" && step.conversation === scope.conversation) return true;
		} else if (step.node.background && !crossBackground) {
			return false;
		}
	}
	return scope.kind === "roots";
}

/**
 * Whether a live owner's cancellation intent reaches `start`: walking up finds an owner with intent before a
 * background owner without it. Terminal owners never cascade (spec §5.4).
 */
export function belowCancelled(s: SchedulerState, start: Up): boolean {
	return cancellingOwner(s, start) !== undefined;
}

/** The nearest live owner above `start` whose cancellation intent reaches it, if any; see `belowCancelled`. */
function cancellingOwner(s: SchedulerState, start: Up): AnyTaskRecord | undefined {
	recordRead(s, INTENT_KEY);
	// Nothing cancels, the common case: no walk.
	if (s.intent.size === 0) return undefined;
	for (const step of walkUp(s, start)) {
		if (step.kind === "unknown") return undefined;
		if (step.kind !== "task") continue;
		const live = s.live.get(step.task);
		if (live !== undefined && cancellationIntent(live)) return live;
		if (step.node.background) return undefined;
	}
	return undefined;
}
