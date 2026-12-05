/** Replacing a running task's state with what it committed. */
import type { JsonValue } from "@nycode/chord/json";
import { nonObjectCheckpoint } from "../../../definitions/tasks.ts";
import type { Transaction } from "../../../session/transaction.ts";
import type { NextTaskState } from "../../../types.ts";
import { decisionRegion } from "../coordination/decision-region.ts";
import { overlayOf, parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { validateSleep } from "../model/task-definitions.ts";
import { jsonEqual, progressed, withState } from "../model/task-records.ts";
import type { Checkpoint, ErasedRunningTask, Invocation } from "../model/types.ts";
import { loadChain, loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { hasOwnedLive } from "../ownership/walks.ts";
import { validateWait } from "./wait-validation.ts";

/** `runtime.commit` declares a JSON object; task code may still commit any value (U08-P1A-009). */
function validateCheckpoint(current: ErasedRunningTask, checkpoint: unknown): void {
	const unusable = nonObjectCheckpoint(checkpoint);
	if (unusable !== undefined)
		throw new Error(`Task ${current.id} committed a checkpoint that is not an object: ${unusable}`);
}

/**
 * Replace a running task's state with what it committed. A terminal state holds as `completing` while ordinary owned
 * work is live, judged on the commit's candidates, so work the same commit creates below the task counts. A wait is
 * validated first.
 */
export async function commitTaskState(
	s: SchedulerState,
	tx: Transaction,
	invocation: Invocation,
	current: ErasedRunningTask,
	next: NextTaskState<Checkpoint, JsonValue>,
): Promise<void> {
	if (next.status !== "terminal") validateCheckpoint(current, next.checkpoint);
	if (next.status === "waiting") await validateWait(s, tx, invocation, current, next.on, next.policy);
	if (next.status === "sleeping") validateSleep(invocation, current, next);
	if (next.status === "terminal") {
		const overlay = overlayOf(tx);
		await loadScopes(s, false);
		for (const record of overlay.tasks.values()) await loadChain(s, parentOf(record), overlay);
		if (await decisionRegion(s, () => hasOwnedLive(s, current.id, overlayOf(tx)), reloadScopes(s))) {
			tx.setTask(withState(progressed(current), { status: "completing", outcome: next.outcome }));
			return;
		}
	}
	// A state the task committed that differs from its current one is progress: its restart count starts over. The
	// same checkpoint committed again, for example as intent before an effect, is not, and keeps the wake.
	const { wake: _wake, ...was } = current.state;
	// Cast: both are plain JSON states; their optional properties keep the types from being `JsonValue`.
	const same = jsonEqual(was as unknown as JsonValue, next as unknown as JsonValue);
	const state = same ? current.state : next;
	tx.setTask(withState(same ? current : progressed(current), state));
}
