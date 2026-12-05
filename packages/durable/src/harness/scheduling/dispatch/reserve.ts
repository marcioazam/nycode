/** Reservation pass: reserve every eligible task in one commit. */
import type { TaskId } from "../../../types.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import { decisionRegion, readLiveRecord } from "../coordination/decision-region.ts";
import { aboutCurrentTask, restartLimit } from "../coordination/host-calls.ts";
import { scheduleReconcile } from "../coordination/triggers.ts";
import { createInvocation } from "../invocation/lifecycle.ts";
import { terminateTask } from "../invocation/step.ts";
import { parentOf } from "../model/ownership-nodes.ts";
import type { SchedulerState } from "../model/state.ts";
import { installerOf } from "../model/task-definitions.ts";
import { isRunnable, recordTask, reserved, withAbortMark } from "../model/task-records.ts";
import type { AnyTaskRecord, Reservation, ReservationPlan } from "../model/types.ts";
import { belowCancelled } from "../ownership/cancellation.ts";
import { loadScopes, reloadScopes } from "../ownership/chain-loading.ts";
import { resolveDefinition, waitingOn, wokeBy } from "./resolution.ts";
import { isAsleep, wakeDue } from "./wake.ts";

/**
 * Reserve every eligible task in one commit; orphan abort-marked tasks no definition can take, unless abandoned after
 * a restart. The first pass after open only abort-marks the abandoned tasks, so later passes see the marks.
 */
export async function reservePass(s: SchedulerState): Promise<Reservation[]> {
	const reservations: Reservation[] = [];
	const faulted: { readonly record: AnyTaskRecord; readonly message: string }[] = [];
	let abandoned: TaskId[] = [];
	try {
		await s.session.commitInternal(async (tx) => {
			if (!s.enabled || s.closing) return;
			if (s.abandoned.size > 0) {
				const ids = [...s.abandoned];
				const unmarked = await decisionRegion(s, () =>
					ids
						.map((id) => readLiveRecord(s, id))
						.filter((record): record is AnyTaskRecord => {
							if (record === undefined || record.abortRequested) return false;
							const owner = record.owner === undefined ? undefined : readLiveRecord(s, record.owner);
							return owner === undefined || !s.keepsAbandoned(owner);
						}),
				);
				for (const record of unmarked) tx.setTask(withAbortMark(record, "restart"));
				abandoned = ids;
				return;
			}
			await loadScopes(s, false);
			// Every pass picks up sleeps whose time has come: a pass started by any change may be the first to run after
			// a deadline, and the wake it schedules no longer keeps a timer for a due sleep.
			wakeDue(s);
			const plan = await planCandidates(s, s.now());
			// Work below an owner with cancellation intent waits for its cascade mark instead of running a phase; schedule
			// the cascade, which may not have run yet.
			if (plan.cascade) {
				s.cascadePending = true;
				scheduleReconcile(s);
			}
			// Taken once per pass, and only when some task is a candidate.
			let snapshot: RegistrySnapshot | undefined;
			let publication = 0;
			for (const { record, woke } of plan.ready) {
				const id = record.id;
				const mode = record.abortRequested ? "abort" : "run";
				// Work cut off `restartLimit` times in a row would run forever: an abort handler, or a phase of a kind that
				// does not end itself at the limit, ends the task `faulted` instead.
				// The settings are read only for a task that was cut off at all.
				const cutOff = record.restarts !== undefined && record.restarts >= restartLimit(s);
				if (cutOff && (mode === "abort" || !s.limitsRestarts(record.kind))) {
					const message =
						mode === "abort"
							? `Abort handler of task ${id} (${record.kind}) was cut off ${record.restarts} times`
							: `Task ${id} (${record.kind}) was cut off ${record.restarts} times without progress`;
					await terminateTask(s, tx, record, {
						status: "faulted",
						error: { message, detail: { reason: "restart_limit" } },
					});
					faulted.push({ record, message });
					continue;
				}
				if (snapshot === undefined) {
					publication = s.publications;
					snapshot = s.registry.snapshot();
				}
				const resolution = resolveDefinition(s, record, snapshot);
				if (resolution.kind === "blocked") {
					// An abandoned task waits for its definition, so its abort handler can clean up.
					if (mode === "abort" && record.abortReason === undefined) {
						await terminateTask(s, tx, record, { status: "orphaned", reason: resolution.reason });
					}
					continue;
				}
				if (resolution.record !== record || record.state.status !== "running") {
					tx.setTask(reserved(resolution.record, woke));
				}
				// Registered on the line, so marks and later reservations see it and close joins it; `endInvocation` makes it a
				// candidate again.
				s.runnable.delete(id);
				const invocation = createInvocation(s, record, mode, installerOf(snapshot, resolution.task));
				reservations.push({ invocation, task: resolution.task, snapshot, publication });
			}
		}, s.context);
	} catch (error) {
		for (const { invocation } of reservations) {
			s.invocations.delete(invocation.taskId);
			s.runnable.add(invocation.taskId);
			invocation.finish();
		}
		throw error;
	}
	for (const { record, message } of faulted) {
		s.report(new Error(message), {
			kind: "task_faulted",
			...aboutCurrentTask(s, recordTask(record)),
			reason: "restart_limit",
		});
	}
	// Marked, or already marked or gone: done with them. Reserve again, now seeing the marks.
	for (const id of abandoned) s.abandoned.delete(id);
	if (abandoned.length > 0) s.dirty = true;
	return reservations;
}

/**
 * Plan a reservation pass over the candidates, taken out of `runnable` while it plans: a task made a candidate
 * meanwhile, such as a waiter whose last task ended, lands in the fresh set, so the pass's decision to drop it cannot
 * erase that. The candidates not dropped go back in front of the fresh set, unless they ended or hold meanwhile.
 */
async function planCandidates(s: SchedulerState, now: number): Promise<ReservationPlan> {
	const candidates = s.runnable;
	s.runnable = new Set();
	let dropped: ReadonlySet<TaskId> = new Set();
	try {
		const plan = await decisionRegion(s, () => planReservation(s, candidates, now), reloadScopes(s));
		dropped = new Set(plan.dropped);
		return plan;
	} finally {
		const merged = new Set<TaskId>();
		for (const id of candidates) {
			const status = s.live.get(id)?.state.status;
			if (!dropped.has(id) && status !== undefined && status !== "completing") merged.add(id);
		}
		for (const id of s.runnable) merged.add(id);
		s.runnable = merged;
	}
}

/**
 * A reservation pass's decision region: the candidates it drops (gone, holding, waiting, asleep, or with an
 * invocation), whether one waits for a cascade, and the runnable records to resolve. Iterating the candidates is not
 * keyed: a pass that misses a task a pending commit makes runnable only delays it, as does skipping one with an
 * invocation without reading its record, or a waiter's check whether what it waits on is still live.
 */
export function planReservation(s: SchedulerState, candidates: ReadonlySet<TaskId>, now: number): ReservationPlan {
	const dropped: TaskId[] = [];
	const ready: ReservationPlan["ready"][number][] = [];
	let cascade = false;
	for (const id of candidates) {
		if (s.invocations.has(id)) {
			dropped.push(id);
			continue;
		}
		const record = readLiveRecord(s, id);
		// It returns once what it waits for ends, its record changes, or the work below it ends; a sleep at the first pass
		// after its time comes, which the timer, `resume()`, or any change starts.
		if (
			record === undefined ||
			!isRunnable(record) ||
			waitingOn(s, record, true).length > 0 ||
			isAsleep(s, record, now)
		) {
			dropped.push(id);
			continue;
		}
		if (!record.abortRequested && !record.background && belowCancelled(s, parentOf(record))) {
			cascade = true;
			continue;
		}
		ready.push({ record, woke: wokeBy(s, record, now) });
	}
	return { dropped, cascade, ready };
}
