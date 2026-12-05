// Publication at adoption.

import type { CommitPublication, StorageWrite, TaskId } from "@nycode/durable";
import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import {
	ControlledStorage,
	context,
	flush,
	followCommits,
	LateResolvingStorage,
} from "../../../support/session-support.ts";
import { aborted, completed, deferred, eventually } from "../../../support/task-support.ts";
import { gated, oneStep, openRoot, start } from "./tasks-test-support.ts";

describe("publication at adoption", () => {
	/** Both storages: one that resolves right after adopting, one that still works after it (JSONL's sidecar reclaim). */
	const storages = [
		{ name: "memory", open: () => new ControlledStorage() },
		{ name: "work after adopt", open: () => new LateResolvingStorage() },
	] as const;

	/** Whether `publication` makes task `id` terminal. */
	const terminal = (publication: CommitPublication, id: TaskId): boolean =>
		publication.changes.some(
			(change) => change.type === "task" && change.value.id === id && change.value.state.status === "terminal",
		);

	/** Whether `writes` make a task terminal. */
	const endsTask = (writes: readonly StorageWrite[]): boolean =>
		writes.some((write) => write.type === "task" && write.value.state.status === "terminal");

	it("resumes task and idle waits only once observeCommits() observers saw the terminal commit", async () => {
		const gate = deferred();
		const Gated = gated("test.wake-gated", gate.promise);
		const { harness, root } = await openRoot([Gated], { storage: new LateResolvingStorage() });
		const seen = new Set<TaskId>();
		harness.observeCommits({
			advance: (publication) => {
				for (const change of publication.changes) {
					if (change.type === "task" && change.value.state.status === "terminal") seen.add(change.value.id);
				}
			},
			end: () => {},
		});
		const id = await start(root, Gated);
		harness.resume();
		const task = harness.waitForTask(id, context).then(() => seen.has(id));
		const idle = harness.waitForIdle(context).then(() => seen.has(id));
		const conversationIdle = root.waitForIdle(context).then(() => seen.has(id));
		gate.resolve();
		expect(await Promise.all([task, idle, conversationIdle])).toEqual([true, true, true]);
		await harness.close(context);
	});

	for (const { name, open } of storages) {
		it(`runs host listeners before the waits a terminal commit resolves (${name})`, async () => {
			const storage = open();
			const gate = deferred();
			const Gated = gated("test.order-gated", gate.promise);
			const { harness, root } = await openRoot([Gated], { storage });
			const order: string[] = [];
			const id = await start(root, Gated);
			harness.observeCommits({
				advance: (publication) => {
					if (terminal(publication, id)) order.push(`host adopting=${storage.adopting}`);
				},
				end: () => {},
			});
			harness.resume();
			const waited = harness.waitForTask(id, context).then(() => order.push("wait"));
			gate.resolve();
			await waited;
			expect(order).toEqual(["host adopting=false", "wait"]);
			await harness.close(context);
		});

		it(`signals a newly marked run after host listeners saw the mark, outside the storage's adopt (${name})`, async () => {
			const storage = open();
			const reached = deferred();
			const order: string[] = [];
			const Signalled = oneStep("test.order-signalled", async (_task, runtime) => {
				runtime.signal.addEventListener("abort", () => order.push(`abort adopting=${storage.adopting}`));
				reached.resolve();
				await aborted(runtime.signal);
			});
			const { harness, root } = await openRoot([Signalled], { storage });
			const id = await start(root, Signalled);
			harness.observeCommits({
				advance: (publication) => {
					for (const change of publication.changes)
						if (change.type === "task" && change.value.id === id && change.value.abortRequested)
							order.push("host");
				},
				end: () => {},
			});
			harness.resume();
			await reached.promise;
			expect(await harness.abortTask(id, context)).toBe("marked");
			expect(order).toEqual(["host", "abort adopting=false"]);
			await harness.close(context);
		});
	}

	it("resolves a waitForIdle() called while the storage stores the commit at its publication, after host listeners", async () => {
		const storage = new LateResolvingStorage();
		const gate = deferred();
		const Gated = gated("test.gap-idle", gate.promise);
		const { harness, root } = await openRoot([Gated], { storage });
		const order: string[] = [];
		const id = await start(root, Gated);
		harness.observeCommits({
			advance: (publication) => {
				if (terminal(publication, id)) order.push("host");
			},
			end: () => {},
		});
		const gapped = deferred();
		let idle: Promise<unknown> | undefined;
		storage.gap = (writes) => {
			if (!endsTask(writes)) return false;
			idle = harness.waitForIdle(context).then(() => order.push(`idle committing=${storage.committing}`));
			gapped.resolve();
			return true;
		};
		harness.resume();
		gate.resolve();
		await gapped.promise;
		await idle;
		expect(order).toEqual(["host", "idle committing=false"]);
		await harness.close(context);
	});

	it("publishes a commit the storage rejects after adopting it, resolves its waits, then fails the Session", async () => {
		const storage = new LateResolvingStorage();
		const telemetry = new InMemoryTelemetryContext();
		const gate = deferred();
		const Gated = gated("test.reject-after-adopt", gate.promise);
		const { harness, root, infos } = await openRoot([Gated], { storage, telemetry });
		const id = await start(root, Gated);
		const seen: string[] = [];
		harness.observeCommits({
			advance: (publication) => {
				if (terminal(publication, id)) seen.push("terminal");
			},
			end: () => {},
		});
		storage.rejectAfterAdopt = endsTask;
		harness.resume();
		const waited = harness.waitForTask(id, context);
		gate.resolve();
		expect((await waited).state.outcome).toEqual({ status: "completed", result: null });
		expect(seen).toEqual(["terminal"]);
		expect(await harness.closed).toEqual({ kind: "failed", error: new Error("reclaim failed") });
		expect(infos).toContainEqual({ kind: "storage_failed" });
		const active = telemetry.getMetrics().filter((metric) => metric.name === "nycode.durable.tasks.active");
		expect(active.map((metric) => metric.value)).toEqual([1, -1]);
	});

	it("counts a task created by a commit the storage rejects after adopting it, and its close balances it", async () => {
		const storage = new LateResolvingStorage();
		const telemetry = new InMemoryTelemetryContext();
		const Idle = oneStep("test.reject-created", async () => {});
		const { harness, root } = await openRoot([Idle], { storage, telemetry });
		storage.rejectAfterAdopt = (writes) => writes.some((write) => write.type === "task");
		await expect(start(root, Idle)).rejects.toThrow("reclaim failed");
		expect(await harness.closed).toMatchObject({ kind: "failed" });
		const active = telemetry.getMetrics().filter((metric) => metric.name === "nycode.durable.tasks.active");
		expect(active.map((metric) => metric.value)).toEqual([1, -1]);
	});

	it("keeps a task wait resolved when a host listener closes the Harness on the terminal commit", async () => {
		const gate = deferred();
		const Gated = gated("test.close-in-listener", gate.promise);
		const { harness, root } = await openRoot([Gated]);
		const id = await start(root, Gated);
		let closing: Promise<void> | undefined;
		harness.observeCommits({
			advance: (publication) => {
				if (terminal(publication, id)) closing = harness.close(context);
			},
			end: () => {},
		});
		harness.resume();
		const waited = harness.waitForTask(id, context);
		gate.resolve();
		expect((await waited).state.outcome).toEqual({ status: "completed", result: null });
		await closing;
	});

	it("ends a task wait when the Harness closes while the terminal commit is stored, and still stores it", async () => {
		const storage = new LateResolvingStorage();
		const gate = deferred();
		const Gated = gated("test.close-in-gap", gate.promise);
		const { harness, root } = await openRoot([Gated], { storage });
		const id = await start(root, Gated);
		const gapped = deferred();
		let closing: Promise<void> | undefined;
		storage.gap = (writes) => {
			if (!endsTask(writes)) return false;
			closing = harness.close(context);
			gapped.resolve();
			return true;
		};
		harness.resume();
		const waited = harness.waitForTask(id, context).then(
			(record) => record.state.outcome,
			(error: unknown) => error,
		);
		gate.resolve();
		await gapped.promise;
		await closing;
		// Close ends the waits before it drains the commit in flight, which is published and stored all the same.
		expect(await waited).toMatchObject({ message: expect.stringContaining("closed") });
		expect(await harness.closed).toEqual({ kind: "closed" });
		const reopened = await openRoot([Gated], { storage: storage.reopen() });
		expect((await reopened.harness.getTask(id, context))?.state.status).toBe("terminal");
		await reopened.harness.close(context);
	});

	it("fails the Session with the storage error when it rejects after adopting, and reports an observer's throw", async () => {
		const storage = new LateResolvingStorage();
		const { harness, root, reports, infos } = await openRoot([], { storage });
		const bug = new Error("observer bug");
		followCommits(harness, (publication) => {
			if (publication.kind === "stored" && publication.changes.some((change) => change.type === "entry")) throw bug;
		});
		storage.rejectAfterAdopt = (writes) => writes.some((write) => write.type === "entry");
		await expect(root.commit((tx) => tx.appendEntry(root.id, { kind: "note", data: {} }), context)).rejects.toThrow(
			"reclaim failed",
		);
		expect(await harness.closed).toEqual({ kind: "failed", error: new Error("reclaim failed") });
		expect(reports).toContain(bug);
		expect(infos[reports.indexOf(bug)]).toEqual({ kind: "listener_error" });
		expect(infos).toContainEqual({ kind: "storage_failed" });
	});

	it("stores a host listener's own commit before the reconcile commit that the same publication asks for", async () => {
		const storage = new ControlledStorage();
		const gate = deferred();
		const Child = gated("test.order-child", gate.promise);
		const Parent = oneStep("test.order-parent", async (task, runtime, ctx) => {
			await runtime.commit(async (tx) => {
				await tx.createTask(Child, null, { ownership: { kind: "task", taskId: task.id } });
			}, ctx);
			// The child is still live, so the outcome is held as `completing` until a reconcile pass finalizes it.
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Parent, Child], { storage });
		const parent = await start(root, Parent);
		harness.resume();
		await eventually(async () => (await harness.getTask(parent, context))?.state.status === "completing");
		harness.observeCommits({
			advance: (publication) => {
				const child = publication.changes.find(
					(change) =>
						change.type === "task" && change.value.id !== parent && change.value.state.status === "terminal",
				);
				if (child !== undefined)
					void root.commit((tx) => tx.appendEntry(root.id, { kind: "note", data: {} }), context);
			},
			end: () => {},
		});
		const before = storage.commits.length;
		gate.resolve();
		await harness.waitForTask(parent, context);
		const kinds = storage.commits.slice(before).map((writes) => {
			if (writes.some((write) => write.type === "entry")) return "host entry";
			const task = writes.find((write) => write.type === "task");
			if (task?.type !== "task" || task.value.state.status !== "terminal") return "other";
			return task.value.id === parent ? "parent terminal" : "child terminal";
		});
		expect(kinds.filter((kind) => kind !== "other")).toEqual(["child terminal", "host entry", "parent terminal"]);
		await harness.close(context);
	});

	it("calls a host listener added on a Harness during a publication only when one was registered at it", async () => {
		const storage = new ControlledStorage();
		const { harness, root } = await openRoot([], { storage });
		const note = () => root.commit((tx) => tx.appendEntry(root.id, { kind: "note", data: {} }), context);
		const late: number[] = [];
		let stopLate = { detach: (): void => {} };
		// Runs once, during the next publication, after its dispatch was queued or not.
		let during: (() => void) | undefined;
		followCommits(harness, () => {
			const run = during;
			during = undefined;
			run?.();
		});
		// No host listener at the publication, although the Harness's own observers run: no dispatch, so the late one
		// misses it.
		during = () => {
			stopLate = harness.observeCommits({
				advance: (publication) => {
					late.push(publication.seq);
				},
				end: () => {},
			});
		};
		await note();
		await flush();
		expect(late).toEqual([]);
		await note();
		expect(late).toHaveLength(1);
		stopLate.detach();
		// One registered at adopt: the dispatch reads the listeners when it runs, the late one included.
		harness.observeCommits({ advance: () => {}, end: () => {} });
		const second: number[] = [];
		during = () => {
			harness.observeCommits({
				advance: (publication) => {
					second.push(publication.seq);
				},
				end: () => {},
			});
		};
		await note();
		expect(second).toHaveLength(1);
		await harness.close(context);
	});
});
