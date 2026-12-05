/** Which definition takes a record: fit, migration, wait and wake decisions, blocked reasons. */
import { copyJson } from "@nycode/chord/json";
import { sleepWake } from "../../../definitions/signals.ts";
import { nonObjectCheckpoint } from "../../../definitions/tasks.ts";
import type { TaskId } from "../../../types.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { AnyTask } from "../../types.ts";
import { readLiveRecord } from "../coordination/decision-region.ts";
import { notifyBlocked } from "../coordination/host-calls.ts";
import { scheduleWake } from "../coordination/triggers.ts";
import { REGISTRY } from "../model/constants.ts";
import type { SchedulerState } from "../model/state.ts";
import { erased, installerOf, missingMigration } from "../model/task-definitions.ts";
import { aboutTask, recordTask } from "../model/task-records.ts";
import type {
	AnyTaskRecord,
	BlockedReason,
	BlockedSubject,
	Fit,
	Resolution,
	RunnableTaskRecord,
	Woke,
} from "../model/types.ts";
import { ownedLive } from "../ownership/walks.ts";

/**
 * Why a live task cannot run here, if it cannot: its definition is missing, too old, or failed to migrate. A running
 * task, an abort-marked one, and one holding its outcome are never blocked.
 */
export function blockedReasonOf(s: SchedulerState, record: BlockedSubject): BlockedReason | undefined {
	const status = record.status;
	if (status === "running" || status === "completing" || status === "terminal") return undefined;
	// An abort request runs its handler or orphans the task; a `restart` mark waits for the definition, blocked.
	if (record.abortRequested && record.abortReason === undefined) return undefined;
	let snapshot: RegistrySnapshot;
	try {
		snapshot = s.registry.snapshot();
	} catch (error) {
		if (!s.snapshotReported) s.report(error, REGISTRY);
		s.snapshotReported = true;
		return undefined;
	}
	const fit = fitDefinition(s, record, snapshot.task(record.kind));
	if (fit.kind === "blocked") return fit.reason;
	return fit.migrates && fit.task.definition.migrate === undefined ? "migration_failed" : undefined;
}

/**
 * How a run-mode reservation ends a record's wait or sleep (spec suspendable §2.4): a wait's wake names the terminal
 * tasks of its `on` (all of them unless `any`), read as task records; a sleep's, the key that woke it, consumed, or
 * its deadline, with the keys that hold nothing expired. None for an abort, or for a record that neither waits nor
 * sleeps.
 */
export function wokeBy(s: SchedulerState, record: AnyTaskRecord, now: number): Woke | undefined {
	const state = record.state;
	if (record.abortRequested) return undefined;
	if (state.status === "waiting") {
		const ended = state.policy === "any" ? state.on.filter((id) => readLiveRecord(s, id) === undefined) : state.on;
		return { wake: { reason: "tasks", ended }, memos: {} };
	}
	// Not asleep: due, or woken at its gates, which needs no wake unless its deadline passed.
	return state.status === "sleeping" ? sleepWake(state, record.memos, now) : undefined;
}

/**
 * Live tasks a task waits for before its next invocation: its live ordinary owned work when abort-marked, since
 * abort runs bottom-up, otherwise the live part of the `on` of a wait; none for an `any` wait one of whose tasks ended.
 */
export function waitingOn(s: SchedulerState, record: AnyTaskRecord, first = false): readonly TaskId[] {
	if (record.abortRequested) return ownedLive(s, record.id, { first });
	if (record.state.status !== "waiting") return [];
	const on = record.state.on;
	if (record.state.policy === "any" && !on.every((id) => s.live.has(id))) return [];
	if (!first) return on.filter((id) => s.live.has(id));
	const live = on.find((id) => s.live.has(id));
	return live === undefined ? [] : [live];
}

/** Resolve the record's definition by kind, migrating an older stored version. */
export function resolveDefinition(
	s: SchedulerState,
	record: RunnableTaskRecord,
	snapshot: RegistrySnapshot,
): Resolution {
	const fit = fitDefinition(s, record, snapshot.task(record.kind));
	if (fit.kind === "blocked") return { kind: "blocked", reason: fit.reason };
	if (!fit.migrates) return { kind: "ready", task: fit.task, record };
	const definition = erased(fit.task);
	try {
		if (definition.migrate === undefined) throw missingMigration(record, definition);
		const migrated = definition.migrate(record.input, record.state.checkpoint, record.version);
		const unusable = nonObjectCheckpoint(migrated.checkpoint);
		if (unusable !== undefined) {
			throw new TypeError(`Task ${record.kind} migrate() returned a checkpoint that is not an object: ${unusable}`);
		}
		const state = { ...record.state, checkpoint: copyJson(migrated.checkpoint) };
		const migratedRecord = { ...record, version: definition.version, input: copyJson(migrated.input), state };
		// Cast: a spread of the union record, as in `withState`.
		return { kind: "ready", task: fit.task, record: migratedRecord as RunnableTaskRecord };
	} catch (error) {
		s.failedMigrations.set(record.id, { task: fit.task, error });
		// Blocked now without a commit: the graph and the host's wake must hear it.
		queueMicrotask(() => notifyBlocked(s));
		scheduleWake(s);
		const extension = installerOf(snapshot, fit.task);
		s.report(error, { kind: "migration_failed", ...aboutTask(recordTask(record), extension) });
		return { kind: "blocked", reason: "migration_failed" };
	}
}

export function fitDefinition(
	s: SchedulerState,
	record: Pick<AnyTaskRecord, "id" | "version">,
	task: AnyTask | undefined,
): Fit {
	if (task === undefined) return { kind: "blocked", reason: "missing_task" };
	const version = task.definition.version;
	if (version === record.version) return { kind: "fits", task, migrates: false };
	if (version < record.version) return { kind: "blocked", reason: "task_too_old" };
	const failed = s.failedMigrations.get(record.id);
	if (failed?.task === task) return { kind: "blocked", reason: "migration_failed", error: failed.error };
	return { kind: "fits", task, migrates: true };
}
