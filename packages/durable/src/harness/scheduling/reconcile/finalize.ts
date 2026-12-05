/** Final terminal records of `completing` tasks whose ordinary owned work is gone. */
import type { JsonValue } from "@nycode/chord/json";
import type { Transaction } from "../../../session/transaction.ts";
import type { TaskId, TaskOutcome } from "../../../types.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { overlayOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { withState } from "../model/task-records.ts";
import type { AnyTaskRecord, StagedOverlay } from "../model/types.ts";
import { reloadScopes } from "../ownership/chain-loading.ts";
import { hasOwnedLive, nearestLiveAbove } from "../ownership/walks.ts";

/**
 * Write the terminal record of every `completing` task without live ordinary owned work. Finalizing one can free its
 * owner, so this repeats over the commit's candidates until nothing changes. A held scheduler outcome gets its
 * Harness cleanup here. In rounds, one decision region each: the holders the tasks of one round free are checked once,
 * in the next, so a holder of many tasks that end together is walked once, not once per task. The first round takes
 * the `completing` tasks to check once its decision stands.
 */
export async function finalizeCompleting(s: SchedulerState, tx: Transaction): Promise<void> {
	const done = new Set<TaskId>();
	// The commit's candidates, kept in step with the terminal records each round stages.
	const overlay = overlayOf(tx);
	let round: readonly TaskId[] = [...s.finalizeChecks];
	s.finalizeChecks.clear();
	for (;;) {
		const ids = round;
		const plan = await decisionRegion(s, () => planFinalizeRound(s, ids, overlay, done), reloadScopes(s));
		for (const { record, terminal, outcome } of plan.finalized) {
			tx.setTask(terminal);
			overlay.tasks.set(record.id, terminal);
			done.add(record.id);
			// REMINDER: only the scheduler writes `faulted` and `orphaned` (spec §5.4); their cleanup waits for this commit.
			if (outcome.status === "faulted" || outcome.status === "orphaned") {
				await s.settleOutcome(tx, record, outcome);
			}
		}
		if (plan.next.length === 0) return;
		round = plan.next;
	}
}

/**
 * One finalize round's decision: which of `ids` are `completing` without live ordinary owned work below them, in the
 * commit's candidates with the round's own finalizations applied in order, and the holders above them to check next.
 * Tasks finalized have no live work below them, so walks down skip them. It applies the round's terminal records to
 * `overlay` while it decides and takes them back before it returns, so a run again starts from the same candidates.
 */
function planFinalizeRound(
	s: SchedulerState,
	ids: readonly TaskId[],
	overlay: StagedOverlay,
	finalized: ReadonlySet<TaskId>,
): {
	readonly finalized: readonly {
		readonly record: AnyTaskRecord;
		readonly terminal: AnyTaskRecord;
		readonly outcome: TaskOutcome<JsonValue>;
	}[];
	readonly next: readonly TaskId[];
} {
	const tasks = overlay.tasks;
	// The tasks finalized so far, earlier rounds' and this one's, without copying the former.
	const round = new Set<TaskId>();
	const done = { has: (id: TaskId) => round.has(id) || finalized.has(id) };
	const ended: {
		readonly record: AnyTaskRecord;
		readonly terminal: AnyTaskRecord;
		readonly outcome: TaskOutcome<JsonValue>;
		readonly staged: boolean;
	}[] = [];
	const next = new Set<TaskId>();
	try {
		for (const id of ids) {
			const staged = tasks.get(id);
			const record = staged ?? readLiveRecord(s, id);
			if (record?.state.status !== "completing" || done.has(id)) continue;
			if (hasOwnedLive(s, id, overlay, done)) continue;
			const terminal = withState(record, { status: "terminal", outcome: record.state.outcome });
			tasks.set(id, terminal);
			round.add(id);
			ended.push({ record, terminal, outcome: record.state.outcome, staged: staged !== undefined });
			const above = nearestLiveAbove(s, record, overlay);
			if (above?.state.status === "completing") next.add(above.id);
		}
	} finally {
		for (const { record, staged } of ended) {
			if (staged) tasks.set(record.id, record);
			else tasks.delete(record.id);
		}
	}
	return { finalized: ended, next: [...next] };
}
