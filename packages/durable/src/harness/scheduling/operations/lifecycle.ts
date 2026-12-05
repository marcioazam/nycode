/** Open, resume, close seal and join of the scheduler. */
import type { Context } from "@nycode/chord/context";
import { ReadOnlySession } from "../../../errors.ts";
import { closedError, scanAll } from "../../util.ts";
import { awaitPublished } from "../coordination/decision-region.ts";
import { countActive, notifyBlocked } from "../coordination/host-calls.ts";
import { kick, scheduleReconcile, scheduleWake } from "../coordination/triggers.ts";
import { wakeDue, wakeGate } from "../dispatch/wake.ts";
import { LIVE_STATUSES, REGISTRY, SCAN_PAGE_SIZE } from "../model/constants.ts";
import type { SchedulerState } from "../model/state.ts";
import { pendingAgain } from "../model/task-records.ts";
import type { AnyTaskRecord } from "../model/types.ts";
import { observeCommit } from "../tracking/observe.ts";
import { trackRecord } from "../tracking/track.ts";

/**
 * Load live tasks and change surviving `running` tasks back to `pending`, counting the restart. Dispatches nothing;
 * a task cut off `settings.restartLimit` times ends when it is next reserved. Read-only, it only loads them: a
 * `running` task stays as committed, running in another process.
 */
export async function openScheduler(s: SchedulerState, context: Context): Promise<void> {
	s.session.followCommits((publication) => observeCommit(s, publication));
	s.session.subscribeClose(() => sealScheduler(s));
	s.unsubscribeRegistry = s.registry.subscribe(() => {
		s.publications++;
		notifyBlocked(s);
		// Calls parked at a gate are asked again: the gates installed now decide (spec suspendable §5.2).
		// `sleeping` holds only live tasks (`trackRecord` keeps it in step with `live`).
		for (const id of s.sleeping) wakeGate(s, s.live.get(id)!);
		kick(s);
	});
	await s.session.commitWith(async (tx) => {
		await awaitPublished(s);
		// Every table read before the first write.
		const scans = [];
		for (const status of LIVE_STATUSES) {
			scans.push(await scanAll((cursor) => tx.scanTasks({ status }, SCAN_PAGE_SIZE, cursor)));
		}
		for (const records of scans) {
			for (const record of records) {
				trackRecord(s, undefined, record);
				s.resumed.add(record.id);
				if (s.readOnly) continue;
				// The registry may differ from the one a call parked at its gates under.
				wakeGate(s, record);
				if (record.abandonOnRestart === true) s.abandoned.add(record.id);
				if (record.state.status === "running") {
					const restarts = (record.restarts ?? 0) + 1;
					// Cast: a spread of the union record, as in `withState`.
					tx.setTask({ ...pendingAgain(record, record.state), restarts } as AnyTaskRecord);
				}
				if (record.state.status === "waiting" && record.state.policy === "failFast") {
					s.failFastChecks.add(record.id);
				}
			}
		}
	}, context);
	if (s.readOnly) return;
	// Derive abort marks a crash left unapplied below cancelled owners, and finalize held outcomes.
	s.cascadePending = true;
	scheduleReconcile(s);
	scheduleWake(s);
}

/**
 * Enable scheduling, and make sleeping tasks that are due runnable: a host wakeup, such as an alarm, calls this.
 * Idempotent; the kick does nothing once closing.
 */
export function resumeScheduling(s: SchedulerState): void {
	if (s.readOnly) throw new ReadOnlySession("running tasks");
	s.enabled = true;
	wakeDue(s);
	kick(s);
}

/**
 * Signal every invocation and wait for them, then write the tasks they ran back as `pending` (`writeAtClose`), as a
 * close is not a crash. Close calls this after every close listener has run, so waits, watches, and streams a task
 * holds end with the Session's reason, not as cancelled by its signal.
 */
export async function joinInvocations(s: SchedulerState): Promise<void> {
	const stopped = [...s.invocations.values()];
	for (const invocation of stopped) invocation.controller.abort();
	await Promise.allSettled(stopped.map((invocation) => invocation.done));
	if (stopped.length === 0) return;
	// A close is not a crash: a task it stopped is `pending` again, so the next open counts no restart for it. Read
	// on the line after commits admitted before the seal, such as an abort mark, so the write keeps them. A failure
	// leaves them `running`, counted as if cut off; the Storage guard fails the Session and reports it.
	await s
		.writeAtClose(() =>
			stopped.flatMap((invocation) => {
				const record = s.live.get(invocation.taskId);
				if (record?.state.status !== "running") return [];
				return [{ type: "task", value: pendingAgain(record, record.state) } as const];
			}),
		)
		.catch(() => {});
}

/** Close listener: runs synchronously once admission is sealed, before `join()`, or when the Session fails. */
function sealScheduler(s: SchedulerState): void {
	for (const record of s.live.values()) countActive(s, -1, record.kind);
	s.resumed.clear();
	s.closing = true;
	s.closed.abort(closedError(s.session));
	try {
		s.unsubscribeRegistry();
	} catch (error) {
		s.report(error, REGISTRY);
	}
	const error = closedError(s.session);
	s.taskWaiters.rejectAll(error);
	s.idleWaiters.rejectAll(error);
	s.kept.contexts.clear();
	s.kept.idleOrder.clear();
	s.kept.expiry?.disarm();
	s.kept.expiry = undefined;
	s.wakeup.timer?.disarm();
	s.wakeup.timer = undefined;
}
