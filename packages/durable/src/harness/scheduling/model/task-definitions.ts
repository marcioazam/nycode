/** Pure helpers over task definitions: which definition can take a record, migrations, sleep validation. */
import type { JsonValue } from "@nycode/chord/json";
import { checkSleep } from "../../../definitions/signals.ts";
import type { TaskState } from "../../../types.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { AnyTask } from "../../types.ts";
import type { AnyTaskRecord, BlockedReason, ErasedDefinition, Invocation } from "./types.ts";

/** The extension that installed `task` in `snapshot`, the last one that lists it; none for a built-in task. */
export function installerOf(snapshot: RegistrySnapshot, task: AnyTask | undefined): string | undefined {
	if (task === undefined) return undefined;
	return snapshot.installed().findLast((installed) => installed.tasks?.includes(task) === true)?.name;
}

export function missingMigration(record: AnyTaskRecord, definition: ErasedDefinition): Error {
	return new Error(`Task ${record.kind} version ${definition.version} has no migration from ${record.version}`);
}

export function erased(task: AnyTask): ErasedDefinition {
	// Cast: the scheduler runs every definition through its erased shape (JSON input and result, `{ phase }` checkpoint).
	return task.definition as unknown as ErasedDefinition;
}

/**
 * Why a replacement definition cannot take a running task, in `fitDefinition()`'s words: none is registered, it is older than
 * the task, or it is newer without a `migrate`.
 */
export function outdatedReason(task: AnyTask | undefined, record: AnyTaskRecord): BlockedReason {
	if (task === undefined) return "missing_task";
	return task.definition.version < record.version ? "task_too_old" : "migration_failed";
}

/** Whether a definition can take the task at reservation: same version, or newer with a migration. */
export function canReserve(task: AnyTask, record: AnyTaskRecord): boolean {
	const definition = task.definition;
	return (
		definition.version === record.version || (definition.version > record.version && definition.migrate !== undefined)
	);
}

/**
 * A sleep's `until`, when set, is a time on the Harness clock; it waits for `until` or a non-empty `signals`, none of
 * whose keys served a wait (`checkSleep()`); an abort handler cannot sleep.
 */
export function validateSleep(
	invocation: Invocation,
	current: AnyTaskRecord,
	next: Extract<TaskState<JsonValue, JsonValue>, { readonly status: "sleeping" }>,
): void {
	if (invocation.mode === "abort") throw new Error(`Abort handler of task ${current.id} cannot sleep`);
	const until = next.until;
	// The state comes from task code, which may return any JSON.
	if (until !== undefined && (typeof until !== "number" || !Number.isFinite(until) || until < 0)) {
		throw new Error(`Task ${current.id} cannot sleep until ${until}: not a time in milliseconds`);
	}
	checkSleep(next, current.memos, current.id);
}
