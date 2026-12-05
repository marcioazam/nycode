// Task abort and task close.

import { createModels } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import {
	createRegistry,
	defineDoc,
	defineTask,
	Harness,
	MemoryStorage,
	type RegistryReader,
	type TaskId,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { addTask } from "../../../support/harness-support.ts";
import { ControlledStorage, context, flush } from "../../../support/session-support.ts";
import { aborted, abortedWith, completed, deferred, eventually } from "../../../support/task-support.ts";
import {
	gated,
	holdLine,
	markDurably,
	oneStep,
	openRoot,
	type StepRuntime,
	start,
	withSignal,
} from "./tasks-test-support.ts";

describe("task abort", () => {
	it("rejects the run's commits and memo writes after the mark, and settles through a fresh abort invocation", async () => {
		const reached = deferred();
		const errors: string[] = [];
		let memoRead: unknown;
		const abortRuntimes: unknown[] = [];
		let runRuntime: unknown;
		const Marked = oneStep(
			"test.marked",
			async (_task, runtime, ctx) => {
				runRuntime = runtime;
				await runtime.memo("kept", 1, ctx);
				reached.resolve();
				// Keep working after the signal: every later write of this run must reject.
				await aborted(runtime.signal).catch(() => {});
				memoRead = await runtime.memo("kept", context);
				await runtime.memo("late", 2, context).catch((error: unknown) => errors.push((error as Error).message));
				await runtime
					.commit(() => completed(null), context)
					.catch((error: unknown) => {
						errors.push((error as Error).message);
					});
			},
			async (runtime, ctx) => {
				abortRuntimes.push(runtime);
				await runtime.commit((_tx, current) => {
					expect(current.abortRequested).toBe(true);
					expect(current.memos).toEqual({ kept: 1 });
					return abortedWith("mark");
				}, ctx);
			},
		);
		const { harness, root } = await openRoot([Marked]);
		const id = await start(root, Marked);
		harness.resume();
		await reached.promise;
		expect(await harness.abortTask(id, context)).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "mark" });
		expect(memoRead).toBe(1);
		expect(errors).toEqual([`Task ${id} has a durable abort mark`, `Task ${id} has a durable abort mark`]);
		expect(abortRuntimes).toHaveLength(1);
		expect(abortRuntimes[0]).not.toBe(runRuntime);
		await harness.close(context);
	});

	it("starts no further phase after a mark that lands during a phase with progress", async () => {
		const reached = deferred();
		const proceed = deferred();
		const phases: string[] = [];
		const Two = defineTask<null, { phase: "one" } | { phase: "two" }, null>({
			name: "test.mark-boundary",
			version: 1,
			initial: () => ({ phase: "one" }),
			phases: {
				one: async (_task, runtime, ctx) => {
					phases.push("one");
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "two" } }), ctx);
					reached.resolve();
					// Ignores the signal and returns normally after the mark.
					await proceed.promise;
				},
				two: async () => {
					phases.push("two");
				},
			},
			abort: async (_task, runtime, ctx) => {
				phases.push("abort");
				await runtime.commit(() => abortedWith("boundary"), ctx);
			},
		});
		const { harness, root } = await openRoot([Two]);
		const id = await root.commit((tx) => tx.createTask(Two, null, { ownership: { kind: "conversation" } }), context);
		harness.resume();
		await reached.promise;
		const { aborting } = await markDurably(harness, id);
		proceed.resolve();
		expect(await aborting).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "boundary" });
		expect(phases).toEqual(["one", "abort"]);
		await harness.close(context);
	});

	it("signals and joins the run before returning, then runs the abort handler", async () => {
		const reached = deferred();
		let runEnded = false;
		const Signalled = oneStep("test.signalled", async (_task, runtime) => {
			reached.resolve();
			try {
				await aborted(runtime.signal);
			} finally {
				runEnded = true;
			}
		});
		const { harness, root } = await openRoot([Signalled]);
		const id = await start(root, Signalled);
		harness.resume();
		await reached.promise;
		expect(await harness.abortTask(id, context)).toBe("marked");
		expect(runEnded).toBe(true);
		expect(await harness.abortTask(id, context)).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "test" });
		await harness.close(context);
	});

	it("aborts waiting work before its wait ends and faults abort handlers that throw or settle nothing", async () => {
		const gate = deferred();
		const First = gated("test.dependency", gate.promise);
		let first: TaskId | undefined;
		const wait = async (_task: unknown, runtime: StepRuntime<null>, ctx: Context): Promise<void> => {
			const checkpoint = { phase: "run" } as const;
			await runtime.commit(() => ({ status: "waiting", checkpoint, on: [first!], policy: "allSettled" }), ctx);
		};
		const Lazy = oneStep("test.lazy-abort", wait, async () => {});
		const Throwing = oneStep("test.throwing-abort", wait, async () => {
			throw new Error("abort failed");
		});
		const { harness, root } = await openRoot([First, Lazy, Throwing]);
		first = await start(root, First);
		const lazy = await start(root, Lazy);
		const throwing = await start(root, Throwing);
		harness.resume();
		await eventually(async () => (await harness.getTask(throwing, context))?.state.status === "waiting");
		await eventually(async () => (await harness.getTask(lazy, context))?.state.status === "waiting");
		await harness.abortTask(lazy, context);
		await harness.abortTask(throwing, context);
		expect((await harness.waitForTask(lazy, context)).state.outcome).toEqual({
			status: "faulted",
			error: { message: `Abort handler of task ${lazy} returned without a terminal outcome` },
		});
		expect((await harness.waitForTask(throwing, context)).state.outcome).toEqual({
			status: "faulted",
			error: { message: "abort failed" },
		});
		expect((await harness.getTask(first, context))?.state.status).toBe("running");
		gate.resolve();
		await harness.waitForTask(first, context);
		await harness.close(context);
	});

	it("does not signal a running abort handler when aborted again, and a cancelled caller leaves the mark durable", async () => {
		const reached = deferred();
		const proceed = deferred();
		const runRelease = deferred();
		let abortSignalled: boolean | undefined;
		let aborts = 0;
		const Run = oneStep(
			"test.abort-again",
			async () => {
				// Ignores the signal, so the first caller is still joining when it gives up.
				await runRelease.promise;
			},
			async (runtime, ctx) => {
				aborts++;
				reached.resolve();
				await proceed.promise;
				abortSignalled = runtime.signal.aborted;
				await runtime.commit(() => abortedWith("once"), ctx);
			},
		);
		const { harness, root } = await openRoot([Run]);
		const id = await start(root, Run);
		harness.resume();
		await flush();
		// This caller gives up while joining; the mark and the abort invocation are unaffected.
		const controller = new AbortController();
		const cancelled = harness.abortTask(id, withSignal(controller.signal));
		await eventually(async () => (await harness.getTask(id, context))?.abortRequested === true);
		controller.abort(new Error("caller gave up"));
		await expect(cancelled).rejects.toThrow("caller gave up");
		runRelease.resolve();
		await reached.promise;
		expect(await harness.abortTask(id, context)).toBe("marked");
		proceed.resolve();
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "once" });
		expect(abortSignalled).toBe(false);
		expect(aborts).toBe(1);
		await harness.close(context);
	});

	it("keeps a terminal outcome committed by an abort handler that throws afterwards", async () => {
		const Run = oneStep(
			"test.abort-then-throw",
			async (_task, runtime) => {
				await aborted(runtime.signal);
			},
			async (runtime, ctx) => {
				await runtime.commit(() => abortedWith("done"), ctx);
				throw new Error("after terminal");
			},
		);
		const { harness, root } = await openRoot([Run]);
		const id = await start(root, Run);
		harness.resume();
		await flush();
		await harness.abortTask(id, context);
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "done" });
		await harness.close(context);
	});

	it("never starts phase one when the abort lands while the reservation settles", async () => {
		let ran = false;
		const Reserved = oneStep("test.reserved", async (_task, runtime) => {
			ran = true;
			await aborted(runtime.signal);
		});
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([Reserved], { storage });
		const id = await start(root, Reserved);
		const held = storage.holdCommits();
		harness.resume();
		await held.entered;
		// The reservation commit is in storage; the abort mark commit queues behind it.
		const aborting = harness.abortTask(id, context);
		held.release();
		expect(await aborting).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "test" });
		expect(ran).toBe(false);
		await harness.close(context);
	});

	it("lets an abort mark win over a fault that races it", async () => {
		const storage = new ControlledStorage();
		let marking: Promise<unknown> | undefined;
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		const Racing = oneStep("test.racing-fault", async (task) => {
			held = storage.holdCommits();
			marking = harnessRef!.abortTask(task.id, context);
			await held.entered;
			// The mark is in storage but not committed when the handler throws, so the fault commit queues behind it.
			throw new Error("would fault");
		});
		const { harness, root } = await openRoot([Racing], { storage });
		harnessRef = harness;
		const id = await start(root, Racing);
		harness.resume();
		await eventually(() => held !== undefined);
		await held!.entered;
		await flush();
		held!.release();
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "test" });
		expect(await marking).toBe("marked");
		await harness.close(context);
	});
});

describe("task close", () => {
	it("stops without outcomes and starts no fresh phase or abort invocation while closing", async () => {
		const reached = deferred();
		const proceed = deferred();
		const phases: string[] = [];
		let abortRan = false;
		const Two = defineTask<null, { phase: "one" } | { phase: "two" }, null>({
			name: "test.two",
			version: 1,
			initial: () => ({ phase: "one" }),
			phases: {
				one: async (_task, runtime, ctx) => {
					phases.push("one");
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "two" } }), ctx);
					reached.resolve();
					// Ignores signals and returns normally once released; the closing rule wins over the next phase.
					await proceed.promise;
				},
				two: async () => {
					phases.push("two");
				},
			},
			abort: async () => {
				abortRan = true;
			},
		});
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([Two], { storage });
		const id = await root.commit((tx) => tx.createTask(Two, null, { ownership: { kind: "conversation" } }), context);
		harness.resume();
		await reached.promise;
		const { aborting } = await markDurably(harness, id);
		const record = await harness.getTask(id, context);
		const commits = storage.commits.length;
		const closing = harness.close(context);
		proceed.resolve();
		await closing;
		expect(await aborting).toBe("marked");
		// No outcome: close writes only the stopped task back as pending, so a reopen counts no restart.
		expect(storage.commits.length).toBe(commits + 1);
		expect(storage.commits.at(-1)).toMatchObject([
			{
				type: "task",
				value: { id, abortRequested: true, state: { status: "pending", checkpoint: { phase: "two" } } },
			},
		]);
		expect(phases).toEqual(["one"]);
		expect(abortRan).toBe(false);
		expect(record).toMatchObject({
			abortRequested: true,
			state: { status: "running", checkpoint: { phase: "two" } },
		});
		await expect(harness.commit(() => {}, context)).rejects.toThrow("closed");
	});

	it("seals admission before signalling handlers and stops watches before joining them", async () => {
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "test.close-notes",
			version: 1,
			scope: "session",
			initial: () => ({ text: "" }),
		});
		const reached = deferred();
		let fromListener: Promise<unknown> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		let watchEnd: unknown;
		const Stubborn = oneStep("test.stubborn", async (_task, runtime) => {
			// Uses a context close does not cancel, then waits for the watch to close.
			const watch = await runtime.watchDoc(Notes, context);
			runtime.signal.addEventListener("abort", () => {
				fromListener = harnessRef!.commit(() => {}, context);
			});
			reached.resolve();
			watchEnd = await watch!.closed;
		});
		const { harness, root } = await openRoot([Stubborn]);
		harnessRef = harness;
		await harness.commit(async (tx) => {
			(await tx.doc(Notes)).text = "x";
		}, context);
		await start(root, Stubborn);
		harness.resume();
		await reached.promise;
		await harness.close(context);
		await expect(fromListener).rejects.toThrow("closed");
		expect(watchEnd).toEqual({ kind: "ended" });
	});

	it("writes no fault when close seals while the step after a failed phase is queued", async () => {
		const storage = new ControlledStorage();
		let held: ReturnType<typeof holdLine> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		const Throws = oneStep("test.close-fault", async () => {
			// The step after this phase queues behind a job that holds the line.
			held = holdLine(harnessRef!);
			throw new Error("would fault");
		});
		const { harness, root } = await openRoot([Throws], { storage });
		harnessRef = harness;
		const id = await start(root, Throws);
		harness.resume();
		await eventually(() => held !== undefined);
		await held!.entered;
		await flush();
		const closing = harness.close(context);
		held!.release();
		await closing;
		const taskWrites = storage.commits.flatMap((writes) =>
			writes.filter((write) => write.type === "task" && write.value.id === id),
		);
		// Created, reserved, and written back as pending by close: no fault.
		expect(taskWrites.map((write) => (write.type === "task" ? write.value.state.status : ""))).toEqual([
			"pending",
			"running",
			"pending",
		]);
	});

	it("starts no abort handler whose reservation settles while closing", async () => {
		let ran = false;
		const Marked = oneStep(
			"test.close-abort-reservation",
			async () => {},
			async () => {
				ran = true;
			},
		);
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([Marked], { storage });
		const id = await start(root, Marked);
		expect(await harness.abortTask(id, context)).toBe("marked");
		const held = storage.holdCommits();
		harness.resume();
		await held.entered;
		const closing = harness.close(context);
		held.release();
		await closing;
		expect(ran).toBe(false);
		// The reservation landed; close wrote the task back as pending.
		const reserved = storage.commits.at(-2)!.filter((write) => write.type === "task");
		expect(reserved).toMatchObject([{ value: { id, abortRequested: true, state: { status: "running" } } }]);
		expect(storage.commits.at(-1)).toMatchObject([
			{ type: "task", value: { id, abortRequested: true, state: { status: "pending" } } },
		]);
	});

	it("rejects a runtime commit that was queued on the line when close sealed it", async () => {
		const storage = new ControlledStorage();
		let queued: Promise<unknown> | undefined;
		let held: ReturnType<typeof holdLine> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		const proceed = deferred();
		const Queued = oneStep("test.close-queued-commit", async (_task, runtime) => {
			held = holdLine(harnessRef!);
			queued = runtime.commit(() => completed(null), context).catch((error: unknown) => error);
			// Ignores the close signal, so the invocation is still alive when the queued commit reaches the line.
			await proceed.promise;
		});
		const { harness, root } = await openRoot([Queued], { storage });
		harnessRef = harness;
		const id = await start(root, Queued);
		harness.resume();
		await eventually(() => held !== undefined);
		await held!.entered;
		await flush();
		const closing = harness.close(context);
		held!.release();
		expect(String(await queued)).toContain("Harness is closed");
		proceed.resolve();
		await closing;
		const taskWrites = storage.commits.flatMap((writes) =>
			writes.filter((write) => write.type === "task" && write.value.id === id),
		);
		// Created, reserved, and written back as pending by close; the queued outcome never landed.
		expect(taskWrites.map((write) => (write.type === "task" ? write.value.state.status : ""))).toEqual([
			"pending",
			"running",
			"pending",
		]);
	});

	it("starts no next phase when close seals during a step that decided to continue", async () => {
		const phases: string[] = [];
		const registry = createRegistry();
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		let closing: Promise<void> | undefined;
		let closeOnSnapshot = false;
		// The step refreshes the snapshot after progress, inside its line callback and after its closing check.
		const reader: RegistryReader = {
			snapshot: () => {
				if (closeOnSnapshot) {
					closeOnSnapshot = false;
					closing = harnessRef!.close(context);
				}
				return registry.snapshot();
			},
			subscribe: (listener) => registry.subscribe(listener),
		};
		const Two = defineTask<null, { phase: "one" } | { phase: "two" }, null>({
			name: "test.close-in-step",
			version: 1,
			initial: () => ({ phase: "one" }),
			phases: {
				one: async (_task, runtime, ctx) => {
					phases.push("one");
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "two" } }), ctx);
					closeOnSnapshot = true;
				},
				two: async () => {
					phases.push("two");
				},
			},
			abort: async () => {},
		});
		addTask(registry, Two);
		const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry: reader }, context);
		harnessRef = harness;
		const root = await harness.root(context);
		await root.commit((tx) => tx.createTask(Two, null, { ownership: { kind: "conversation" } }), context);
		harness.resume();
		await eventually(() => closing !== undefined);
		await closing;
		expect(phases).toEqual(["one"]);
	});

	it("joins a reservation that settles while closing without starting its handler", async () => {
		let ran = false;
		const Never = oneStep("test.close-reservation", async () => {
			ran = true;
		});
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([Never], { storage });
		const id = await start(root, Never);
		const held = storage.holdCommits();
		harness.resume();
		await held.entered;
		const closing = harness.close(context);
		held.release();
		await closing;
		expect(ran).toBe(false);
		// The reservation landed; close wrote the task back as pending.
		const reserved = storage.commits.at(-2)!.filter((write) => write.type === "task");
		expect(reserved).toMatchObject([{ type: "task", value: { id, state: { status: "running" } } }]);
		expect(storage.commits.at(-1)).toMatchObject([{ type: "task", value: { id, state: { status: "pending" } } }]);
	});
});
