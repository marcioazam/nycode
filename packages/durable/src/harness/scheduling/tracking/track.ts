/** Mirror of committed task records: brings the scheduler's sets in line with one record. */
import { countActive } from "../coordination/host-calls.ts";
import { addTo, deleteFrom, nodeOf, parentNode } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { cancellationIntent, withCheckpoint } from "../model/task-records.ts";
import type { AnyTaskRecord, Overlay, TaskNode } from "../model/types.ts";
import { dropIfUnneeded, isKnown, relistNode } from "../ownership/tree-index.ts";
import { nearestLiveAbove } from "../ownership/walks.ts";

/**
 * Bring the scheduler's sets in line with a task's committed record. A task that ended may free the nearest live task
 * above it: one holding its outcome finalizes, an abort-marked one runs its abort handler; its waiters may run.
 */
export function trackRecord(s: SchedulerState, previous: AnyTaskRecord | undefined, record: AnyTaskRecord): void {
	const id = record.id;
	const invocation = s.invocations.get(id);
	if (invocation !== undefined) invocation.record = withCheckpoint(record);
	if (record.state.status === "terminal") {
		if (previous !== undefined && !s.closing) countActive(s, -1, record.kind);
		s.resumed.delete(id);
	} else if (previous === undefined && !s.closing) {
		countActive(s, 1, record.kind);
	}
	if (previous?.state.status === "waiting") for (const on of previous.state.on) deleteFrom(s.waiters, on, id);
	if (record.state.status === "terminal") {
		const node = nodeOf(record);
		s.live.delete(id);
		s.sleeping.delete(id);
		s.gateWakes.delete(id);
		s.intent.delete(id);
		s.runnable.delete(id);
		s.finalizeChecks.delete(id);
		s.tree.settled.set(id, node);
		// Before anything is forgotten: the walk up to the task it held passes the ended tasks between them. Its chain is
		// loaded, as every commit that ends a task loads the chains of `unloaded` first.
		releaseAbove(s, node);
		for (const waiter of s.waiters.get(id) ?? []) s.runnable.add(waiter);
		relistNode(s, id);
		dropIfUnneeded(s, id);
		return;
	}
	s.live.set(id, record);
	if (previous === undefined) {
		if (!isKnown(s, parentNode(record))) s.tree.unloaded.add(id);
		relistNode(s, id);
	}
	if (cancellationIntent(record)) s.intent.add(id);
	else s.intent.delete(id);
	if (record.state.status === "completing") {
		s.runnable.delete(id);
		s.finalizeChecks.add(id);
	} else {
		s.runnable.add(id);
	}
	if (record.state.status === "waiting") for (const on of record.state.on) addTo(s.waiters, on, id);
	if (record.state.status === "sleeping") s.sleeping.add(id);
	else {
		s.sleeping.delete(id);
		s.gateWakes.delete(id);
	}
}

/** The nearest live task above ended ordinary work may be free now: one holding its outcome, or an aborting one. */
function releaseAbove(s: SchedulerState, node: TaskNode, overlay?: Overlay): AnyTaskRecord | undefined {
	const above = nearestLiveAbove(s, node, overlay);
	if (above?.state.status === "completing") s.finalizeChecks.add(above.id);
	else if (above?.abortRequested === true) s.runnable.add(above.id);
	return above;
}
