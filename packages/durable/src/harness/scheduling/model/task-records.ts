/** Pure helpers over task records: marks, intent, outcomes, states, memos and sleep status. */
import type { JsonValue } from "@nycode/chord/json";
import { sleepDue } from "../../../definitions/signals.ts";
import type { ConversationId, ReportTask, TaskId, TaskOutcomeError, TaskRecord, TaskState } from "../../../types.ts";
import type { SettledTask } from "../../types.ts";
import { optionalExtension } from "../../util.ts";
import type {
	AnyTaskRecord,
	BlockedSubject,
	Checkpoint,
	ErasedRunningTask,
	RunnableTaskRecord,
	Woke,
} from "./types.ts";

/** Whether the record is `running`, as the task a phase handler receives. */
export function isRunning(record: AnyTaskRecord): record is ErasedRunningTask {
	return record.state.status === "running";
}

/** Whether the record can still run code: pending, running, waiting, or sleeping. */
export function isRunnable(record: AnyTaskRecord): record is RunnableTaskRecord {
	const status = record.state.status;
	return status === "pending" || status === "running" || status === "waiting" || status === "sleeping";
}

/** Whether the record is terminal, as a waiter of the task receives it. */
export function isSettled(record: AnyTaskRecord): record is SettledTask<JsonValue> {
	return record.state.status === "terminal";
}

/**
 * The record with its checkpoint typed. A task's checkpoint is the `{ phase }` object it wrote, stored as JSON: the one
 * place the stored value is given the erased type (`invocation/run.ts` checks the phase it names before running it).
 */
export function withCheckpoint(record: AnyTaskRecord): TaskRecord<JsonValue, Checkpoint, JsonValue> {
	return record as TaskRecord<JsonValue, Checkpoint, JsonValue>;
}

/** The record with `memos`; one place for the cast, as a spread of the union record loses its `state` pairing. */
export function withMemos(record: AnyTaskRecord, memos: Readonly<Record<string, JsonValue>>): AnyTaskRecord {
	return { ...record, memos } as AnyTaskRecord;
}

/** The part of a record `blockedReason()` reads. */
export function blockedSubject(record: AnyTaskRecord): BlockedSubject {
	return {
		id: record.id,
		kind: record.kind,
		version: record.version,
		abortRequested: record.abortRequested,
		...(record.abortReason === undefined ? {} : { abortReason: record.abortReason }),
		status: record.state.status,
	};
}

/** The report info of a failure of a task. */
export function reportTask(task: {
	readonly taskId: TaskId;
	readonly kind: string;
	readonly conversationId: ConversationId;
}): ReportTask {
	return { id: task.taskId, kind: task.kind, conversationId: task.conversationId };
}

/** A stored task's identity, as an invocation names it. */
export function recordTask(record: Pick<AnyTaskRecord, "id" | "kind" | "conversationId">) {
	return { taskId: record.id, kind: record.kind, conversationId: record.conversationId };
}

/**
 * Terminal states a built-in task commits because it was cut off `settings.restartLimit` times, when their outcome does
 * not say so (a failure with detail `{ reason: "restart_limit" }` does), with the message the scheduler reports them
 * `task_interrupted` with. Keyed by the state object the task returns, so nothing is added to the stored state.
 */
export const endedByCrashesStates = new WeakMap<object, string>();

/** `state`, marked as ending its task for crashes (`task_interrupted` with `message`), whatever its outcome. */
export function endedByCrashes<T extends object>(state: T, message: string): T {
	endedByCrashesStates.set(state, message);
	return state;
}

/** Why a failed outcome's error says crashes ended the task (`detail.reason`), if it does. */
export function interruptionOf(error: TaskOutcomeError): "restart_limit" | "interrupted" | undefined {
	const detail = error.detail;
	// Stored JSON: an error's detail may be any value.
	if (typeof detail !== "object" || detail === null || Array.isArray(detail)) return undefined;
	return detail.reason === "restart_limit" || detail.reason === "interrupted" ? detail.reason : undefined;
}

/**
 * The record with an abort mark: `restart` for an abandonment; without a reason, a request, which replaces `restart`.
 * The restart count starts over: it now counts cut-offs of the abort handler.
 */
export function withAbortMark(record: AnyTaskRecord, reason?: "restart"): AnyTaskRecord {
	const { abortReason: _reason, restarts: _restarts, ...rest } = record;
	// Cast: the rest of a union record no longer pairs its `state` with `memos`.
	return { ...rest, abortRequested: true, ...(reason === undefined ? {} : { abortReason: reason }) } as AnyTaskRecord;
}

/** A live owner's durable cancellation intent: its abort mark, or a held outcome other than `completed`. */
export function cancellationIntent(record: AnyTaskRecord): boolean {
	return record.state.status !== "terminal" && (record.abortRequested || failedOutcome(record));
}

/**
 * Whether replacing `previous` (absent: a new task) with `next` changes the cancellation intent set or what it means: a
 * mark set, upgraded, or cleared, or a held or ended outcome other than `completed`.
 */
export function intentChanges(previous: AnyTaskRecord | undefined, next: AnyTaskRecord): boolean {
	return (
		(previous?.abortRequested ?? false) !== next.abortRequested ||
		previous?.abortReason !== next.abortReason ||
		(previous !== undefined && failedOutcome(previous)) !== failedOutcome(next) ||
		(previous !== undefined && cancellationIntent(previous)) !== cancellationIntent(next)
	);
}

/** Whether the record holds or ends with an outcome other than `completed`. */
export function failedOutcome(record: AnyTaskRecord): boolean {
	const state = record.state;
	return (state.status === "completing" || state.status === "terminal") && state.outcome.status !== "completed";
}

/** Own memo entry only; memo names such as `toString` must not resolve to inherited properties. */
export function memoOf(record: AnyTaskRecord | undefined, name: string): JsonValue | undefined {
	const memos = record?.memos;
	return memos !== undefined && Object.hasOwn(memos, name) ? memos[name] : undefined;
}

/** The record without its restart count, as after a state the task committed. */
export function progressed(record: AnyTaskRecord): AnyTaskRecord {
	if (record.restarts === undefined) return record;
	const { restarts: _restarts, ...rest } = record;
	// Cast: as in `withAbortMark`.
	return rest as AnyTaskRecord;
}

/** Replace a live record's state; memos and the restart count disappear once an outcome is decided. */
export function withState(record: AnyTaskRecord, state: TaskState<JsonValue, JsonValue>): AnyTaskRecord {
	// Cast: a spread of the union record, with a `state` that is not paired with its `memos` by the type.
	if (state.status !== "terminal" && state.status !== "completing") return { ...record, state } as AnyTaskRecord;
	const { memos: _memos, restarts: _restarts, ...rest } = record;
	return { ...rest, state };
}

/** A live task that holds no invocation while it waits: sleeping, waiting, or holding its outcome. */
export function parked(record: AnyTaskRecord): boolean {
	const status = record.state.status;
	return status === "sleeping" || status === "waiting" || status === "completing";
}

/** A sleeping record that cannot wake yet: no abort mark, no listed key with an unused value, `until` not reached. */
export function asleep(
	record: AnyTaskRecord,
	now: number,
): record is AnyTaskRecord & {
	readonly state: Extract<TaskState<JsonValue, JsonValue>, { readonly status: "sleeping" }>;
} {
	const state = record.state;
	return state.status === "sleeping" && !record.abortRequested && !sleepDue(state, record.memos, now);
}

/**
 * The record a reservation writes: `running` at the checkpoint, with the wake that ends its wait or sleep and the signal
 * memos it marks; a task written back as `pending` keeps the wake it woke with.
 */
export function reserved(record: RunnableTaskRecord, woke: Woke | undefined): AnyTaskRecord {
	const state = record.state;
	if (woke !== undefined) {
		const woken = withMemos(record, { ...record.memos, ...woke.memos });
		return withState(woken, { status: "running", checkpoint: state.checkpoint, wake: woke.wake });
	}
	if (state.status === "pending" || state.status === "running")
		return withState(record, { ...state, status: "running" });
	return withState(record, { status: "running", checkpoint: state.checkpoint });
}

/** The record written back as `pending` (open, close, handover): its checkpoint, and the wake it woke with, if any. */
export function pendingAgain(
	record: AnyTaskRecord,
	running: Extract<TaskState<JsonValue, JsonValue>, { readonly status: "running" }>,
): AnyTaskRecord {
	return withState(record, { ...running, status: "pending" });
}

/** Structural equality of two JSON values; object key order is ignored. */
export function jsonEqual(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
	if (left === right) return true;
	if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
	if (Array.isArray(left) || Array.isArray(right)) {
		if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
		return left.every((value, index) => jsonEqual(value, right[index]));
	}
	const keys = Object.keys(left);
	if (keys.length !== Object.keys(right).length) return false;
	return keys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
}

/** What a report about `task`'s code says of it: the task, and `extension`, which installed the definition that ran. */
export function aboutTask(
	task: Parameters<typeof reportTask>[0],
	extension: string | undefined,
): { readonly task: ReportTask; readonly extension?: string } {
	return { task: reportTask(task), ...optionalExtension(extension) };
}
