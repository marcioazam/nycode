// A checkpoint is task data stored as JSON: a phase the definition does not have (U08-P1A-006) or a value that is not an
// object (U08-P1A-009) faults the task, by name, instead of throwing or looping through reservations.
import { defineTask, MemoryStorage } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { context } from "../../support/session-support.ts";
import { openTasks } from "../../support/task-support.ts";

/** Commits a checkpoint naming `target`, which the definition has no handler for. */
function goesTo(name: string, target: string) {
	return defineTask<null, { phase: string }, null>({
		name,
		version: 1,
		initial: () => ({ phase: "start" }),
		phases: {
			start: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "running", checkpoint: { phase: target } }), ctx);
			},
		},
		abort: async (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
}

describe("a checkpoint naming a phase the task does not have", () => {
	it.each([
		["missing", "test.unknown-phase.missing"],
		// Inherited from Object.prototype: a plain index would find a function and call it.
		["toString", "test.unknown-phase.inherited"],
	])("faults the task naming the phase %s", async (target, name) => {
		// Expected red without the fix: the fault message lacks `has no phase "<target>"` (a TypeError for "missing",
		// "returned without durable progress" for "toString").
		const Task = goesTo(name, target);
		const { harness } = await openTasks(new MemoryStorage(), [Task]);
		try {
			const root = await harness.root(context);
			const id = await root.commit(
				(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
				context,
			);
			harness.resume();
			const done = await harness.waitForTask(id, context);
			expect(done.state.outcome.status).toBe("faulted");
			expect(JSON.stringify(done.state.outcome)).toContain(`Task ${name} has no phase \\"${target}\\"`);
		} finally {
			await harness.close(context);
		}
	});
});

describe("a checkpoint that is not an object", () => {
	// `runtime.commit` declares a JSON object; task code may still hand it anything (U08-P1A-009).
	const notCheckpoint = (value: unknown) => value as { phase: string };

	function commitsRunning(name: string, value: unknown) {
		return defineTask<null, { phase: string }, null>({
			name,
			version: 1,
			initial: () => ({ phase: "start" }),
			phases: {
				start: async (_task, runtime, ctx) => {
					await runtime.commit(() => ({ status: "running", checkpoint: notCheckpoint(value) }), ctx);
				},
			},
			abort: async (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
		});
	}

	it.each([
		["null", null, "null"],
		["an array", [], "an array"],
		["a number", 5, "a number"],
	])("faults the task that commits %s as its checkpoint", async (label, value, found) => {
		// Expected red without the fix: the fault message lacks `committed a checkpoint that is not an object`
		// (a TypeError for null; `has no phase "undefined"` for the array and the number).
		const name = `test.bad-checkpoint.${label.replace(" ", "-")}`;
		const Task = commitsRunning(name, value);
		const { harness } = await openTasks(new MemoryStorage(), [Task]);
		try {
			const root = await harness.root(context);
			const id = await root.commit(
				(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
				context,
			);
			harness.resume();
			const done = await harness.waitForTask(id, context);
			expect(done.state.outcome.status).toBe("faulted");
			expect(JSON.stringify(done.state.outcome)).toContain(
				`Task ${id} committed a checkpoint that is not an object: ${found}`,
			);
		} finally {
			await harness.close(context);
		}
	});

	it("faults the task that sleeps on null instead of reserving it again in a loop", async () => {
		// Expected red without the fix: the sleep commits, the task wakes at once and every reservation throws reading
		// `checkpoint.phase`, so `waitForTask` never settles and the test times out.
		const Task = defineTask<null, { phase: string }, null>({
			name: "test.bad-checkpoint.sleep",
			version: 1,
			initial: () => ({ phase: "start" }),
			phases: {
				start: async (_task, runtime, ctx) => {
					await runtime.sleepUntil(0, notCheckpoint(null), ctx);
				},
			},
			abort: async (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
		});
		const { harness } = await openTasks(new MemoryStorage(), [Task]);
		try {
			const root = await harness.root(context);
			const id = await root.commit(
				(tx) => tx.createTask(Task, null, { ownership: { kind: "conversation" } }),
				context,
			);
			harness.resume();
			const done = await harness.waitForTask(id, context);
			expect(done.state.outcome.status).toBe("faulted");
			expect(JSON.stringify(done.state.outcome)).toContain(
				`Task ${id} committed a checkpoint that is not an object: null`,
			);
		} finally {
			await harness.close(context);
		}
	});
});
