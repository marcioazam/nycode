// Harness setup (removed after each test) and task definitions shared by the task recovery tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@nycode/chord/json";
import { defineTask, type Task, type TaskId } from "@nycode/durable";
import { afterEach } from "vitest";
import { context } from "../../../support/session-support.ts";
import { aborted, abortedWith, completed, type openTasks } from "../../../support/task-support.ts";

const directories = new Set<string>();

export async function sqlitePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-tasks-"));
	directories.add(directory);
	return join(directory, "session.sqlite");
}

afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

export type OpenHarness = Awaited<ReturnType<typeof openTasks>>["harness"];

export async function createIn<S extends { phase: string }, R>(
	harness: OpenHarness,
	task: Task<null, S, R, object>,
): Promise<TaskId<R>> {
	const root = await harness.root(context);
	return root.commit((tx) => tx.createTask(task, null, { ownership: { kind: "conversation" } }), context);
}

/** Fake external service whose operations are idempotent by request key. */
export class TransferService {
	readonly applied = new Map<string, number>();
	calls = 0;

	async apply(key: string, amount: number): Promise<number> {
		this.calls++;
		if (!this.applied.has(key)) this.applied.set(key, amount * 10);
		return this.applied.get(key)!;
	}
}

type TransferState = { phase: "prepare" } | { phase: "apply"; key: string };

/**
 * Intent/effect/outcome task: `prepare` commits the intent, `apply` performs the effect and commits the outcome.
 * While `interrupt.first` is set, the first `apply` blocks after the effect until the invocation is signalled.
 */
export function transferTask(service: TransferService, interrupt: { first: boolean }) {
	return defineTask<{ amount: number }, TransferState, { receipt: number }>({
		name: "test.transfer",
		version: 1,
		initial: () => ({ phase: "prepare" }),
		phases: {
			prepare: async (task, runtime, ctx) => {
				await runtime.memo("requested", task.input.amount, ctx);
				await runtime.commit(
					() => ({ status: "running", checkpoint: { phase: "apply", key: `transfer-${task.id}` } }),
					ctx,
				);
			},
			apply: async (task, runtime, ctx) => {
				const receipt = await service.apply(task.state.checkpoint.key, task.input.amount);
				if (interrupt.first) {
					interrupt.first = false;
					await aborted(runtime.signal);
				}
				await runtime.commit(() => completed({ receipt }), ctx);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});
}

export type Step = { phase: "run" };

/** A versioned one-phase task that completes with `result`, optionally migrating older records. */
export function versioned(
	version: number,
	result: string,
	migrate?: (input: JsonValue, checkpoint: JsonValue, fromVersion: number) => { input: null; checkpoint: Step },
) {
	return defineTask<null, Step, JsonValue>({
		name: "test.versioned",
		version,
		initial: () => ({ phase: "run" }),
		phases: { run: (_task, runtime, ctx) => runtime.commit(() => completed(result), ctx) },
		abort: (_task, runtime, ctx) => runtime.commit(() => abortedWith(result), ctx),
		...(migrate === undefined ? {} : { migrate }),
	});
}
