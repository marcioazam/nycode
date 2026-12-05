// Task recovery and crash recovery.

import { defineTask, type TaskId } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { ControlledStorage, context, flush } from "../../../support/session-support.ts";
import { aborted, abortedWith, deferred, eventually, openTasks } from "../../../support/task-support.ts";
import {
	createIn,
	type OpenHarness,
	type Step,
	sqlitePath,
	TransferService,
	transferTask,
} from "./tasks-recovery-test-support.ts";

describe("task recovery", () => {
	it("resumes an intent/effect/outcome task interrupted after its intent across close and reopen", async () => {
		const path = await sqlitePath();
		const service = new TransferService();
		const Transfer = transferTask(service, { first: true });

		const first = await openTasks(await openNodeSqliteStorage(path), [Transfer]);
		const root = await first.harness.root(context);
		const id = await root.commit(
			(tx) => tx.createTask(Transfer, { amount: 7 }, { ownership: { kind: "conversation" } }),
			context,
		);
		first.harness.resume();
		await eventually(() => service.calls === 1);
		await first.harness.close(context);

		const second = await openTasks(await openNodeSqliteStorage(path), [Transfer]);
		// Open reconciled `running` to `pending` and kept the checkpoint and memos; nothing ran yet.
		expect(await second.harness.getTask(id, context)).toMatchObject({
			abortRequested: false,
			memos: { requested: 7 },
			state: { status: "pending", checkpoint: { phase: "apply", key: `transfer-${id}` } },
		});
		expect(service.calls).toBe(1);
		second.harness.resume();
		const receipt = await second.harness.waitForTask(id, context);
		expect(receipt.state.outcome).toEqual({ status: "completed", result: { receipt: 70 } });
		expect(service.calls).toBe(2);
		expect(service.applied.size).toBe(1);
		await second.harness.close(context);

		const third = await openTasks(await openNodeSqliteStorage(path), [Transfer]);
		expect(await third.harness.getTask(id, context)).toEqual(receipt);
		await third.harness.close(context);
	});

	// #10549
	it("keeps a task's startedAt across close and reopen and stamps endedAt when it settles", async () => {
		const path = await sqlitePath();
		const service = new TransferService();
		const Transfer = transferTask(service, { first: true });
		let clock = 2_000;
		const now = () => clock;

		const first = await openTasks(await openNodeSqliteStorage(path), [Transfer], { now });
		const root = await first.harness.root(context);
		const id = await root.commit(
			(tx) => tx.createTask(Transfer, { amount: 7 }, { ownership: { kind: "conversation" } }),
			context,
		);
		first.harness.resume();
		await eventually(() => service.calls === 1);
		clock = 3_000;
		await first.harness.close(context);

		clock = 9_000;
		const second = await openTasks(await openNodeSqliteStorage(path), [Transfer], { now });
		const reopened = await second.harness.getTask(id, context);
		expect([reopened?.state.status, reopened?.startedAt, reopened?.endedAt]).toEqual(["pending", 2_000, undefined]);
		second.harness.resume();
		const receipt = await second.harness.waitForTask(id, context);
		expect([receipt.startedAt, receipt.endedAt]).toEqual([2_000, 9_000]);
		await second.harness.close(context);
	});

	it("resumes abort work after close at every direct-task abort stage", async () => {
		const path = await sqlitePath();
		const log: string[] = [];
		const abortGate = { block: true };
		const abortReached = deferred();
		const runRelease = deferred();
		const Abortable = defineTask<null, Step, null>({
			name: "test.abortable",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async () => {
					log.push("run");
					// Ignores the abort signal until released, so the mark is durable while the run is active.
					await runRelease.promise;
				},
			},
			abort: async (_task, runtime, ctx) => {
				log.push("abort");
				if (abortGate.block) {
					abortReached.resolve();
					await aborted(runtime.signal);
				}
				await runtime.commit(() => abortedWith("stop"), ctx);
			},
		});

		// Stage 1: the mark is committed while the run invocation is still active.
		let opened = await openTasks(await openNodeSqliteStorage(path), [Abortable]);
		const id = await createIn(opened.harness, Abortable);
		opened.harness.resume();
		await eventually(() => log.length === 1);
		const aborting = opened.harness.abortTask(id, context);
		while (!(await opened.harness.getTask(id, context))?.abortRequested) await flush();
		const closing = opened.harness.close(context);
		runRelease.resolve();
		await closing;
		expect(await aborting).toBe("marked");
		expect(log).toEqual(["run"]);

		// Stage 2: reopen dispatches the abort invocation, never the run; close while it is active.
		opened = await openTasks(await openNodeSqliteStorage(path), [Abortable]);
		expect(await opened.harness.getTask(id, context)).toMatchObject({
			abortRequested: true,
			state: { status: "pending" },
		});
		opened.harness.resume();
		await abortReached.promise;
		await opened.harness.close(context);
		expect(log).toEqual(["run", "abort"]);

		// Stage 3: a fresh abort invocation settles the task.
		abortGate.block = false;
		opened = await openTasks(await openNodeSqliteStorage(path), [Abortable]);
		opened.harness.resume();
		expect((await opened.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "aborted",
			reason: "stop",
		});
		await opened.harness.close(context);
		expect(log).toEqual(["run", "abort", "abort"]);

		// Stage 4: the terminal receipt survives reopen and nothing runs again.
		opened = await openTasks(await openNodeSqliteStorage(path), [Abortable]);
		opened.harness.resume();
		await flush();
		expect(await opened.harness.abortTask(id, context)).toBe("terminal");
		await opened.harness.close(context);
		expect(log).toEqual(["run", "abort", "abort"]);
	});
});

/**
 * Crash simulation: the crashed Harness is abandoned without close, its held storage commit never lands, and its
 * blocked handlers never return. A new Harness then opens the same storage.
 */
describe("task crash recovery", () => {
	type Log = string[];

	/** A task whose run ignores its signal and whose abort handler blocks while `blockAbort` is set. */
	function crashTask(log: Log, options: { blockAbort: boolean }) {
		return defineTask<null, Step, null>({
			name: "test.crash",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async () => {
					log.push("run");
					await new Promise(() => {});
				},
			},
			abort: async (_task, runtime, ctx) => {
				log.push("abort");
				if (options.blockAbort) await new Promise(() => {});
				await runtime.commit(() => abortedWith("recovered"), ctx);
			},
		});
	}

	async function recover(storage: ControlledStorage, log: Log): Promise<{ harness: OpenHarness; id: TaskId }> {
		storage.crash();
		const { harness } = await openTasks(storage, [crashTask(log, { blockAbort: false })]);
		const page = await harness.commit((tx) => tx.scanTasks({ kind: "test.crash" }, 1), context);
		return { harness, id: page.items[0]!.id };
	}

	async function crashedRun(log: Log): Promise<{ storage: ControlledStorage; harness: OpenHarness; id: TaskId }> {
		const storage = new ControlledStorage();
		const { harness } = await openTasks(storage, [crashTask(log, { blockAbort: true })]);
		const id = await createIn(harness, crashTask(log, { blockAbort: true }));
		harness.resume();
		await eventually(() => log.length === 1);
		return { storage, harness, id };
	}

	it("crash while the mark commit is in storage: the run resumes", async () => {
		const log: Log = [];
		const { storage, harness, id } = await crashedRun(log);
		const held = storage.holdCommits();
		void harness.abortTask(id, context);
		await held.entered;
		const recovered = await recover(storage, log);
		expect(await recovered.harness.getTask(id, context)).toMatchObject({
			abortRequested: false,
			state: { status: "pending" },
		});
		recovered.harness.resume();
		await eventually(() => log.length === 2);
		expect(log).toEqual(["run", "run"]);
	});

	it("crash after the mark before the run joins: only the abort handler runs", async () => {
		const log: Log = [];
		const { storage, harness, id } = await crashedRun(log);
		// The run ignores its signal, so abortTask never finishes joining it.
		let joined = false;
		void harness.abortTask(id, context).then(() => {
			joined = true;
		});
		while (!(await harness.getTask(id, context))?.abortRequested) await flush();
		await flush();
		expect(joined).toBe(false);
		const recovered = await recover(storage, log);
		expect(await recovered.harness.getTask(id, context)).toMatchObject({
			abortRequested: true,
			state: { status: "pending" },
		});
		recovered.harness.resume();
		expect((await recovered.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "aborted",
			reason: "recovered",
		});
		expect(log).toEqual(["run", "abort"]);
		await recovered.harness.close(context);
	});

	it("crash while the abort handler runs: a fresh abort invocation settles the task", async () => {
		const log: Log = [];
		const storage = new ControlledStorage();
		const Crash = crashTask(log, { blockAbort: true });
		const { harness } = await openTasks(storage, [Crash]);
		const id = await createIn(harness, Crash);
		await harness.abortTask(id, context);
		harness.resume();
		await eventually(() => log.length === 1);
		expect(log).toEqual(["abort"]);
		expect(await harness.getTask(id, context)).toMatchObject({ state: { status: "running" } });
		const recovered = await recover(storage, log);
		recovered.harness.resume();
		expect((await recovered.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "aborted",
			reason: "recovered",
		});
		expect(log).toEqual(["abort", "abort"]);
		await recovered.harness.close(context);
	});

	it("crash while the abort outcome is in storage: the abort handler runs again", async () => {
		const log: Log = [];
		const storage = new ControlledStorage();
		const reached = deferred();
		const proceed = deferred();
		const Crash = defineTask<null, Step, null>({
			name: "test.crash",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: { run: async () => {} },
			abort: async (_task, runtime, ctx) => {
				log.push("abort");
				reached.resolve();
				await proceed.promise;
				await runtime.commit(() => abortedWith("lost"), ctx);
			},
		});
		const { harness } = await openTasks(storage, [Crash]);
		const id = await createIn(harness, Crash);
		await harness.abortTask(id, context);
		harness.resume();
		await reached.promise;
		const held = storage.holdCommits();
		proceed.resolve();
		await held.entered;
		const recovered = await recover(storage, log);
		recovered.harness.resume();
		expect((await recovered.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "aborted",
			reason: "recovered",
		});
		expect(log).toEqual(["abort", "abort"]);
		await recovered.harness.close(context);
	});

	it("crash after the terminal outcome: nothing runs again", async () => {
		const log: Log = [];
		const storage = new ControlledStorage();
		const Crash = crashTask(log, { blockAbort: false });
		const { harness } = await openTasks(storage, [Crash]);
		const id = await createIn(harness, Crash);
		await harness.abortTask(id, context);
		harness.resume();
		await harness.waitForTask(id, context);
		const recovered = await recover(storage, log);
		recovered.harness.resume();
		await flush();
		expect(log).toEqual(["abort"]);
		expect((await recovered.harness.getTask(id, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "aborted", reason: "recovered" },
		});
		await recovered.harness.close(context);
	});

	it("crash while the reservation commit is in storage: the task is still pending", async () => {
		const log: Log = [];
		const storage = new ControlledStorage();
		const Crash = crashTask(log, { blockAbort: false });
		const { harness } = await openTasks(storage, [Crash]);
		const id = await createIn(harness, Crash);
		const held = storage.holdCommits();
		harness.resume();
		await held.entered;
		const recovered = await recover(storage, log);
		expect((await recovered.harness.getTask(id, context))?.state.status).toBe("pending");
		expect(log).toEqual([]);
		await recovered.harness.abortTask(id, context);
		recovered.harness.resume();
		await recovered.harness.waitForTask(id, context);
		expect(log).toEqual(["abort"]);
		await recovered.harness.close(context);
	});
});
