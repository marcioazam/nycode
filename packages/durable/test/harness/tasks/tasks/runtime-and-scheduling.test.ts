// The task runtime and task scheduling.

import type { Context } from "@nycode/chord/context";
import { defineDoc, defineTask, type Storage, type StorageWrite, type TaskId } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import type { SessionImpl } from "../../../../src/session/session.ts";
import { user } from "../../../support/harness-support.ts";
import { ControlledStorage, context, flush, onValue } from "../../../support/session-support.ts";
import { abortedWith, completed, deferred, eventually, settled } from "../../../support/task-support.ts";
import { gated, oneStep, openRoot, type StepRuntime, start, withSignal } from "./tasks-test-support.ts";

describe("task runtime", () => {
	it("rejects runtime operations after the invocation ends and stops its watches", async () => {
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "test.task-notes",
			version: 1,
			scope: "session",
			initial: () => ({ text: "" }),
		});
		let captured: StepRuntime<null> | undefined;
		let watchClosed: Promise<unknown> | undefined;
		const delivered: string[] = [];
		const Absent = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "test.task-absent",
			version: 1,
			scope: "session",
			initial: () => ({ text: "" }),
		});
		let absent: unknown = "unset";
		let handlerContext: Context | undefined;
		const Watcher = oneStep("test.watcher", async (_task, runtime, ctx) => {
			captured = runtime;
			handlerContext = ctx;
			absent = await runtime.watchDoc(Absent, ctx);
			const watch = await runtime.watchDoc(Notes, ctx);
			watch!.start(
				onValue(async ({ value }) => {
					delivered.push(value.text);
				}),
			);
			watchClosed = watch?.closed;
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Watcher]);
		await harness.commit(async (tx) => {
			(await tx.doc(Notes)).text = "hello";
		}, context);
		const id = await start(root, Watcher);
		harness.resume();
		await harness.waitForTask(id, context);
		expect(absent).toBeUndefined();
		// The watch stops when the step after the phase ends the invocation; later commits deliver nothing.
		expect(await watchClosed).toEqual({ kind: "stopped" });
		await harness.commit(async (tx) => {
			(await tx.doc(Notes)).text = "after";
		}, context);
		await flush();
		expect(delivered).toEqual([]);
		const runtime = captured!;
		await expect(runtime.commit(() => {}, context)).rejects.toThrow("invocation has ended");
		await expect(runtime.memo("x", context)).rejects.toThrow("invocation has ended");
		await expect(runtime.memo("x", 1, context)).rejects.toThrow("invocation has ended");
		await expect(runtime.sleepUntil(0, { phase: "run" }, context)).rejects.toThrow("invocation has ended");
		await expect(runtime.watchDoc(Notes, context)).rejects.toThrow("invocation has ended");
		// The handler's own context is cancelled by now; the ended invocation still wins.
		await expect(runtime.agent(handlerContext!)).rejects.toThrow("invocation has ended");
		expect(() => runtime.now()).toThrow("invocation has ended");
		expect(() => runtime.report(new Error("late"))).toThrow("invocation has ended");
		await harness.close(context);
	});

	it("reads committed documents and context through the runtime, and forwards the clock and reports", async () => {
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "test.runtime-notes",
			version: 1,
			scope: "conversation",
			history: "rewindable",
			fork: "asOf",
			initial: () => ({ text: "" }),
		});
		let captured: StepRuntime<null> | undefined;
		const seen: unknown[] = [];
		const Reader = oneStep("test.reader", async (_task, runtime, ctx) => {
			captured = runtime;
			const [first, second] = [...(await runtime.context(runtime.conversationId, ctx)).entries].map(
				(entry) => entry.id,
			);
			seen.push((await runtime.snapshot(Notes, runtime.conversationId, ctx))?.text);
			seen.push((await runtime.snapshotAsOf(Notes, runtime.conversationId, first!, ctx))?.text);
			seen.push((await runtime.context(runtime.conversationId, ctx, { at: first })).entries.length);
			seen.push((await runtime.context(runtime.conversationId, ctx, { at: second })).messages.length);
			seen.push(runtime.now());
			runtime.report(new Error("reported"));
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root, reports } = await openRoot([Reader], { now: () => 1234 });
		for (const text of ["one", "two"]) {
			await root.commit(async (tx) => {
				(await tx.doc(Notes, root.id)).text = text;
				await tx.appendEntry(root.id, { kind: "message", model: [user(text)] });
			}, context);
		}
		const id = await start(root, Reader);
		harness.resume();
		await harness.waitForTask(id, context);
		expect(seen).toEqual(["two", "one", 1, 2, 1234]);
		expect(reports).toEqual([new Error("reported")]);
		// The step after the phase ends the invocation.
		await flush();
		await expect(captured!.snapshot(Notes, root.id, context)).rejects.toThrow("invocation has ended");
		await expect(captured!.context(root.id, context)).rejects.toThrow("invocation has ended");
		await harness.close(context);
	});

	it("orders runtime commits against the step: one queued before it lands, one after it rejects", async () => {
		const storage = new ControlledStorage();
		let before: Promise<void> | undefined;
		let after: Promise<void> | undefined;
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		const Detached = oneStep<string>("test.detached", async (_task, runtime) => {
			// Hold the line, queue a commit without awaiting it, and return; the step queues behind that commit.
			held = storage.holdCommits();
			void harnessRef!.commit(async (tx) => {
				await tx.appendEntry(runtime.conversationId, { kind: "blocker" });
			}, context);
			before = runtime.commit(() => completed("before"), context);
			// Queued after the handler returned, so after the step.
			setTimeout(() => {
				after = runtime.commit(() => completed("after"), context);
			}, 0);
		});
		const { harness, root } = await openRoot([Detached], { storage });
		harnessRef = harness;
		const id = await start(root, Detached);
		harness.resume();
		await eventually(() => held !== undefined);
		await held!.entered;
		await eventually(() => after !== undefined);
		held!.release();
		await before;
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: "before" });
		await expect(after).rejects.toThrow(/invocation has ended|is terminal/);
		await harness.close(context);
	});

	it("stops a watch whose acquisition finishes after the invocation ended", async () => {
		const Notes = defineDoc<{ text: string }>({
			checkpointWhen: () => false,
			kind: "test.late-watch",
			version: 1,
			scope: "session",
			initial: () => ({ text: "" }),
		});
		const storage = new ControlledStorage();
		let watching: Promise<unknown> | undefined;
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		let harnessRef: Awaited<ReturnType<typeof openRoot>>["harness"] | undefined;
		const Late = oneStep("test.late-watch", async (_task, runtime) => {
			held = storage.holdCommits();
			void harnessRef!.commit(async (tx) => {
				await tx.appendEntry(runtime.conversationId, { kind: "blocker" });
			}, context);
			// Starts after the handler returned, so its line job queues behind the step that ends the invocation.
			setTimeout(() => {
				watching = runtime.watchDoc(Notes, context).catch((error: unknown) => error);
			}, 0);
		});
		const { harness, root } = await openRoot([Late], { storage });
		harnessRef = harness;
		await harness.commit(async (tx) => {
			(await tx.doc(Notes)).text = "x";
		}, context);
		const id = await start(root, Late);
		harness.resume();
		await eventually(() => held !== undefined);
		await held!.entered;
		await eventually(() => watching !== undefined);
		held!.release();
		expect(String(await watching)).toContain("invocation has ended");
		expect((await harness.waitForTask(id, context)).state.outcome).toMatchObject({ status: "faulted" });
		await harness.close(context);
	});
});

describe("task scheduling", () => {
	// #11892
	it("finalizes a holder whose last child is published while a finalize pass plans other holders", async () => {
		const storage = new ControlledStorage();
		// `publishing` is an optional Storage hook MemoryStorage leaves out; the test installs one.
		const hookable: Storage = storage;
		const gate = deferred();
		const holder = (name: string, child: ReturnType<typeof gated>) =>
			oneStep(name, async (task, runtime, ctx) => {
				await runtime.commit(async (tx) => {
					await tx.createTask(child, null, { ownership: { kind: "task", taskId: task.id } });
				}, ctx);
				// The child is still live: the outcome is held as `completing` until a reconcile pass finalizes it.
				await runtime.commit(() => completed(null), ctx);
			});
		const HeldChild = gated("test.held-child", gate.promise);
		const OtherChild = gated("test.other-child", gate.promise);
		const Held = holder("test.held", HeldChild);
		const Other = holder("test.other", OtherChild);
		const { harness, root } = await openRoot([HeldChild, OtherChild, Held, Other], { storage });
		const other = await start(root, Other);
		const held = await start(root, Held);
		harness.resume();
		const status = async (id: TaskId) => (await harness.getTask(id, context))?.state.status;
		await eventually(async () => (await status(other)) === "completing" && (await status(held)) === "completing");
		await flush();
		// Both children end together. The other child's publication asks for a finalize pass over its holder alone; the
		// held child's terminal record is published from that pass's decision region, after the pass took its checks.
		const heldChildEnded = (writes: readonly StorageWrite[]) =>
			writes.some(
				(write) =>
					write.type === "task" &&
					write.value.kind === "test.held-child" &&
					write.value.state.status === "terminal",
			);
		let publication: (() => void) | undefined;
		let released = false;
		hookable.publishing = (publish) => {
			if (!released && publication === undefined && heldChildEnded(storage.commits.at(-1)!)) publication = publish;
			else publish();
		};
		const session = harness as unknown as SessionImpl;
		const touch = session.touch.bind(session);
		session.touch = (key) => {
			if (publication !== undefined && key === `task:${other}`) {
				queueMicrotask(publication);
				publication = undefined;
				released = true;
			}
			return touch(key);
		};
		gate.resolve();
		await eventually(() => released);
		await eventually(async () => (await status(held)) === "terminal");
		expect(await status(other)).toBe("terminal");
		await harness.close(context);
	});

	// #11892
	it("runs a waiter whose last dependency is published while a reservation pass plans", async () => {
		const storage = new ControlledStorage();
		// `publishing` is an optional Storage hook MemoryStorage leaves out; the test installs one.
		const hookable: Storage = storage;
		const gate = deferred();
		let on: TaskId[] = [];
		const Child = gated("test.held-child", gate.promise);
		const Parent = oneStep("test.held-parent", async (task, runtime, ctx) => {
			await runtime.commit(async (tx) => {
				on = [task.id, await tx.createTask(Child, null, { ownership: { kind: "task", taskId: task.id } })];
			}, ctx);
			// The child is still live: the outcome is held as `completing` until a reconcile pass finalizes it.
			await runtime.commit(() => completed(null), ctx);
		});
		const Waiter = defineTask<null, { phase: "wait" } | { phase: "resume" }, null>({
			name: "test.waiter",
			version: 1,
			initial: () => ({ phase: "wait" }),
			phases: {
				wait: async (_task, runtime, ctx) => {
					const checkpoint = { phase: "resume" } as const;
					await runtime.commit(() => ({ status: "waiting", checkpoint, on, policy: "allSettled" }), ctx);
				},
				resume: (_task, runtime, ctx) => runtime.commit(() => completed(null), ctx),
			},
			abort: (_task, runtime, ctx) => runtime.commit(() => abortedWith("test"), ctx),
		});
		const { harness, root } = await openRoot([Parent, Child, Waiter], { storage });
		const parent = await start(root, Parent);
		harness.resume();
		await eventually(async () => (await harness.getTask(parent, context))?.state.status === "completing");
		const waiter = await root.commit(
			(tx) => tx.createTask(Waiter, null, { ownership: { kind: "conversation" } }),
			context,
		);
		await eventually(async () => (await harness.getTask(waiter, context))?.state.status === "waiting");
		await flush();
		// The waiter waits on the parent and its child. The child's publication makes the waiter a candidate and asks for
		// the reconcile pass that finalizes the parent, admitted before the reservation pass. The parent's terminal record
		// is held until that pass, which still sees the parent live, has decided to drop the waiter; it is published before
		// the pass applies that decision.
		const parentEnded = () =>
			storage.commits.some((batch) =>
				batch.some(
					(write) => write.type === "task" && write.value.id === parent && write.value.state.status === "terminal",
				),
			);
		let held: (() => void) | undefined;
		let released = false;
		hookable.publishing = (publish) => {
			if (!released && held === undefined && parentEnded()) held = publish;
			else publish();
		};
		const session = harness as unknown as SessionImpl;
		const touch = session.touch.bind(session);
		session.touch = (key) => {
			if (held !== undefined && key === `task:${waiter}`) {
				const publish = held;
				held = undefined;
				released = true;
				queueMicrotask(publish);
			}
			return touch(key);
		};
		gate.resolve();
		await eventually(() => released);
		await eventually(async () => (await harness.getTask(waiter, context))?.state.status === "terminal");
		await harness.close(context);
	});

	it("fails the Harness on a failed reservation commit; reopening runs the task", async () => {
		let runs = 0;
		const Once = oneStep("test.once", async (_task, runtime, ctx) => {
			runs++;
			await runtime.commit(() => completed(null), ctx);
		});
		const storage = new ControlledStorage();
		const { harness, root, reports } = await openRoot([Once], { storage });
		const id = await start(root, Once);
		const waiting = harness.waitForTask(id, context);
		const failure = new Error("disk gone");
		storage.failNextCommit(failure);
		harness.resume();
		const end = await harness.closed;
		expect(end).toEqual({ kind: "failed", error: failure });
		expect(reports).toEqual([failure]);
		// The pending wait and every later call get SessionFailed with the storage error.
		await expect(waiting).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
		await expect(harness.getTask(id, context)).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
		await expect(root.submit({ type: "input", content: "x" }, context)).rejects.toMatchObject({
			name: "SessionFailed",
		});
		expect(runs).toBe(0);
		await harness.close(context);

		const reopened = await openRoot([Once], { storage: storage.reopen() });
		reopened.harness.resume();
		expect((await reopened.harness.waitForTask(id, context)).state.outcome.status).toBe("completed");
		expect(runs).toBe(1);
		await reopened.harness.close(context);
	});

	it("fails the Harness instead of running a task again when its fault write fails", async () => {
		let runs = 0;
		const storage = new ControlledStorage();
		const failure = new Error("disk gone");
		const Throws = oneStep("test.failed-fault", async () => {
			runs++;
			// The next commit is the step's fault write.
			if (runs === 1) storage.failNextCommit(failure);
			throw new Error("boom");
		});
		const { harness, root, reports } = await openRoot([Throws], { storage });
		const id = await start(root, Throws);
		harness.resume();
		expect(await harness.closed).toEqual({ kind: "failed", error: failure });
		expect(runs).toBe(1);
		expect(reports).toEqual([failure]);
		await harness.close(context);

		// Reopening recovers the task as after a crash: still running, so its phase runs again.
		const reopened = await openRoot([Throws], { storage: storage.reopen() });
		reopened.harness.resume();
		expect((await reopened.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "faulted",
			error: { message: "boom" },
		});
		expect(runs).toBe(2);
		await reopened.harness.close(context);
	});

	it("waits for Harness and conversation idleness, counting blocked work and ignoring background tasks", async () => {
		const gates = new Map<TaskId, () => void>();
		const Gated = oneStep("test.gated", async (task, runtime, ctx) => {
			await new Promise<void>((resolve) => gates.set(task.id, resolve));
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Gated]);
		await harness.waitForIdle(context);
		const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		const foreground = await start(root, Gated);
		const background = await start(root, Gated, { background: true });
		const elsewhere = await start(other, Gated);
		// Work that has not started yet is live; cancelling a wait only rejects that wait.
		const cancelled = new AbortController();
		const cancelledWait = harness.waitForIdle(withSignal(cancelled.signal));
		cancelled.abort(new Error("stop waiting"));
		await expect(cancelledWait).rejects.toThrow("stop waiting");
		const aborted = new AbortController();
		aborted.abort(new Error("already cancelled"));
		await expect(root.waitForIdle(withSignal(aborted.signal))).rejects.toThrow("already cancelled");
		harness.resume();
		await eventually(() => gates.size === 3);
		const rootIdle = root.waitForIdle(context);
		const harnessIdle = harness.waitForIdle(context);
		gates.get(foreground)!();
		await rootIdle;
		expect(await settled(harnessIdle)).toBe(false);
		gates.get(elsewhere)!();
		await harnessIdle;
		expect((await harness.getTask(background, context))?.state.status).toBe("running");
		gates.get(background)!();
		await harness.waitForTask(background, context);
		await harness.close(context);
		await expect(harness.waitForIdle(context)).rejects.toThrow("closed");
		await expect(root.waitForIdle(context)).rejects.toThrow("closed");
	});

	// #10546
	it("pages the newest tasks first without scanning older ones", async () => {
		const Idle = oneStep("test.idle", async () => {});
		const { harness, root } = await openRoot([Idle]);
		const ids: TaskId[] = [];
		for (let index = 0; index < 5; index++) ids.push(await start(root, Idle));
		const first = await harness.commit((tx) => tx.scanTasks({ order: "descending" }, 2), context);
		expect(first.items.map(({ id }) => id)).toEqual([ids[4], ids[3]]);
		const second = await harness.commit((tx) => tx.scanTasks({}, 2, first.next), context);
		expect(second.items.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
		await harness.close(context);
	});

	it("rejects unknown tasks and reports terminal tasks", async () => {
		const Done = oneStep("test.quick", async (_task, runtime, ctx) => {
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Done]);
		const unknown = 999_999 as TaskId;
		expect(await harness.getTask(unknown, context)).toBeUndefined();
		await expect(harness.waitForTask(unknown, context)).rejects.toThrow("does not exist");
		await expect(harness.abortTask(unknown, context)).rejects.toThrow("does not exist");
		const id = await start(root, Done);
		harness.resume();
		await harness.waitForTask(id, context);
		expect(await harness.waitForTask(id, context)).toMatchObject({ state: { status: "terminal" } });
		expect(await harness.abortTask(id, context)).toBe("terminal");
		await harness.close(context);
		expect(() => harness.resume()).toThrow("closed");
	});

	it("rejects task waits cancelled or closed while queued on the line, and pending waits on close", async () => {
		const gate = deferred();
		const Blocking = gated("test.wait-close", gate.promise);
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([Blocking], { storage });
		const id = await start(root, Blocking);

		// Hold the line with a commit, then queue waits behind it.
		const held = storage.holdCommits();
		const blocker = harness.commit(async (tx) => {
			await tx.appendEntry(root.id, { kind: "blocker" });
		}, context);
		await held.entered;
		const controller = new AbortController();
		const cancelledWhileQueued = harness.waitForTask(id, withSignal(controller.signal));
		controller.abort(new Error("wait cancelled"));
		held.release();
		await blocker;
		await expect(cancelledWhileQueued).rejects.toThrow("wait cancelled");

		const pending = harness.waitForTask(id, context);
		const idle = harness.waitForIdle(context);
		const conversationIdle = root.waitForIdle(context);
		await flush();
		const heldAgain = storage.holdCommits();
		const blockerAgain = harness.commit(async (tx) => {
			await tx.appendEntry(root.id, { kind: "blocker" });
		}, context);
		await heldAgain.entered;
		const closedWhileQueued = harness.waitForTask(id, context);
		const closing = harness.close(context);
		heldAgain.release();
		await blockerAgain;
		await expect(closedWhileQueued).rejects.toThrow("closed");
		await expect(pending).rejects.toThrow("closed");
		await expect(idle).rejects.toThrow("closed");
		await expect(conversationIdle).rejects.toThrow("closed");
		gate.resolve();
		await closing;
	});
});
