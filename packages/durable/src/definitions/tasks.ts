import { checkIdentity } from "../ids.ts";
import type { Task, TaskDefinition } from "../types.ts";

/** Define an executable task. Register it in the registry so a Harness can run tasks of its kind. */
export function defineTask<I, S extends { phase: string }, R, H extends object = object>(
	definition: TaskDefinition<I, S, R, H>,
): Task<I, S, R, H> {
	checkIdentity("Task kind", definition.name);
	return { definition };
}

/**
 * Why a task checkpoint is unusable, or `undefined` when it is a JSON object. A checkpoint is the task's resume state,
 * read back as `checkpoint.phase` on every reservation; task code may return any value, and `null`, an array or a
 * number stored there would make each later reservation throw, in a loop.
 */
export function nonObjectCheckpoint(checkpoint: unknown): string | undefined {
	if (typeof checkpoint === "object" && checkpoint !== null && !Array.isArray(checkpoint)) return undefined;
	if (checkpoint === null) return "null";
	if (Array.isArray(checkpoint)) return "an array";
	return checkpoint === undefined ? "undefined" : `a ${typeof checkpoint}`;
}
