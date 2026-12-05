// Hook-asked tasks, their decisions, and the `afterRun` hold of a run that answered.

import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import type { Tx } from "../../../session-types.ts";
import type { Task, TaskId, TaskOutcome } from "../../../types.ts";
import { agentHooks } from "../../documents/agent.ts";
import type { LiveState } from "../../documents/live.ts";
import type { UserInput } from "../../types.ts";
import type { AfterToolsDecision, GenerationHooks, HookTask, RunSummary } from "../hooks.ts";
import { GENERATION_TASK_NAME, type Next, type Runtime } from "./types.ts";

/** The continuation an `onYield` task completed with (`YieldDecision`), when it holds a valid user input. */
export function yieldContinuation(outcome: TaskOutcome<unknown>): UserInput | undefined {
	if (outcome.status !== "completed" || !isRecord(outcome.result)) return undefined;
	// Task results are task code's: the trust boundary of the decision's shape.
	const input = outcome.result.continue;
	if (typeof input === "string") return input;
	const content = Array.isArray(input) && input.length > 0 && input.every(isUserContent);
	return content ? (input as UserInput) : undefined;
}

/** A text item with its text, or an image item with its data and MIME type. */
function isUserContent(item: unknown): boolean {
	if (!isRecord(item)) return false;
	if (item.type === "text") return typeof item.text === "string";
	return item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string";
}

/** An `afterTools` task's result as an `AfterToolsDecision`: none (`null`) is one; anything else is not. */
export function afterToolsDecision(result: unknown): AfterToolsDecision | undefined {
	if (result === null) return {};
	if (!isRecord(result)) return undefined;
	const keys = Object.keys(result);
	return keys.every((key) => key === "terminate") && (keys.length === 0 || result.terminate === true)
		? (result as AfterToolsDecision)
		: undefined;
}

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the phase's agent selects an `afterRun` hook, so a run that answers waits for its tasks (spec §8.3). */
export async function asksAfterRun(runtime: Runtime, context: Context): Promise<boolean> {
	const hooks = agentHooks(await runtime.agent(context), GENERATION_TASK_NAME);
	return hooks.some(({ handlers }) => typeof (handlers as Partial<GenerationHooks>).afterRun === "function");
}

/**
 * Commit A of a run that answered with `afterRun` hooks selected (spec §8.3): settle the run's inputs `done` with the
 * answer and keep `nycode.live.run` for the after-run tasks, then ask the hooks in `finish`. The final boundary waits for
 * the run's end, so queued items stay queued.
 */
export function holdRun(
	tx: Tx,
	live: Draft<LiveState>,
	runtime: Runtime,
	end: Omit<RunSummary, "first">,
): Next | undefined {
	const run = live.run;
	if (run?.taskId !== runtime.taskId) return undefined;
	for (const id of run.inputs) tx.settleSubmission(id, { status: "done", answer: end.answer });
	run.inputs = [];
	run.afterRun = {};
	delete live.generation;
	delete live.tools;
	delete live.nestedTools;
	// A run started before `first` was recorded has its answer as its first entry.
	const summary: RunSummary = { ...end, first: run.first ?? end.answer };
	return { status: "running", checkpoint: { phase: "finish", run: summary } };
}

/** A task a hook asked for, checked and ready to create. */
export type PreparedTask = {
	readonly task: Task<JsonValue, { phase: string }, JsonValue, object>;
	readonly input: JsonValue;
};

/**
 * Check the tasks one hook (`afterTools`, `onYield`, `afterRun`) asked for, off the line, and add those that pass to `prepared`, so a broken request
 * is skipped instead of failing the creating commit: its kind must be an installed task that is not built-in, its input
 * JSON, and its definition's `initial()` must return a JSON checkpoint of one of its phases. The task is created from
 * the installed definition, as every task runs under it, with that checkpoint, so `initial()` runs once. Then throws
 * the rejections, which `hooks.each` reports against the hook's extension.
 */
export function prepareHookTasks(runtime: Runtime, requests: readonly HookTask[], prepared: PreparedTask[]): void {
	const rejected: unknown[] = [];
	for (const request of requests) {
		try {
			const name = request.task.definition.name;
			if (name.startsWith("nycode.")) throw new Error(`A hook cannot start the built-in task ${name}`);
			const installed = runtime.registry.task(name);
			if (installed === undefined) throw new Error(`Task ${name} is not installed`);
			const input = copyJson(request.input, { omitUndefinedProperties: true });
			// The registry erases definitions; an installed one is a task definition of its kind.
			const definition = installed.definition as PreparedTask["task"]["definition"];
			const checkpoint = copyJson(definition.initial(input), { omitUndefinedProperties: true }) as { phase: string };
			if (!Object.hasOwn(definition.phases, checkpoint.phase)) {
				throw new Error(`Task ${name} starts at the unknown phase ${String(checkpoint.phase)}`);
			}
			prepared.push({ task: { definition: { ...definition, initial: () => checkpoint } }, input });
		} catch (error) {
			rejected.push(error);
		}
	}
	if (rejected.length === 1) throw rejected[0];
	if (rejected.length > 1) throw new AggregateError(rejected, `${rejected.length} hook task requests were rejected`);
}

/** Create the tasks hooks asked for, prepared by `prepareHookTasks()`, as children of the generation. */
export async function createHookTasks(tx: Tx, runtime: Runtime, prepared: readonly PreparedTask[]): Promise<TaskId[]> {
	const tasks: TaskId[] = [];
	for (const { task, input } of prepared) {
		tasks.push(await tx.createTask(task, input, { ownership: { kind: "task", taskId: runtime.taskId } }));
	}
	return tasks;
}
