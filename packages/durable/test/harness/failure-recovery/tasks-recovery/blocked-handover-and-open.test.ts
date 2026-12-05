// Blocked tasks, definition handover, and Harness open.

import { createModels } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import {
	createRegistry,
	defineDoc,
	defineTask,
	defineTool,
	Harness,
	MemoryStorage,
	type Registry,
	type TaskId,
	type TaskRuntime,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { addTask, addTool } from "../../../support/harness-support.ts";
import { ControlledStorage, context, flush } from "../../../support/session-support.ts";
import {
	aborted,
	abortedWith,
	completed,
	countingReader,
	deferred,
	eventually,
	openTasks,
} from "../../../support/task-support.ts";
import { createIn, type OpenHarness, type Step, sqlitePath, versioned } from "./tasks-recovery-test-support.ts";

describe("blocked tasks", () => {
	it("keeps a task with a missing definition pending, and live for idle waits, until registration", async () => {
		const V1 = versioned(1, "v1");
		const { harness, registry } = await openTasks(new MemoryStorage(), []);
		const id = await createIn(harness, V1);
		harness.resume();
		await flush();
		expect((await harness.getTask(id, context))?.state.status).toBe("pending");
		const idle = harness.waitForIdle(context);
		await flush();
		addTask(registry, V1);
		await idle;
		expect((await harness.getTask(id, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: "v1" },
		});
		await harness.close(context);
	});

	it("keeps a task stored by a newer version pending until a fitting definition is registered", async () => {
		const registry = createRegistry();
		addTask(registry, versioned(1, "old"));
		const { harness } = await openTasks(new MemoryStorage(), [], { registry });
		const id = await createIn(harness, versioned(2, "new"));
		harness.resume();
		await flush();
		expect((await harness.getTask(id, context))?.state.status).toBe("pending");
		// The same extension name replaces the old one in place.
		addTask(registry, versioned(2, "new"));
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: "new" });
		await harness.close(context);
	});

	it("migrates at reservation, leaves the record unchanged when migration fails, and retries only for a new definition", async () => {
		const path = await sqlitePath();
		let opened = await openTasks(await openNodeSqliteStorage(path), []);
		const id = await createIn(opened.harness, versioned(1, "v1"));
		await opened.harness.close(context);

		const registry: Registry = createRegistry();
		let failures = 0;
		addTask(
			registry,
			versioned(2, "v2", () => {
				failures++;
				throw new Error("cannot migrate");
			}),
		);
		opened = await openTasks(await openNodeSqliteStorage(path), [], { registry });
		opened.harness.resume();
		await eventually(() => opened.reports.length === 1);
		// An unrelated registry change wakes the scheduler without retrying the same failed definition.
		addTool(
			registry,
			defineTool({
				name: "unrelated",
				description: "unrelated",
				parameters: obj({}),
				execute: async () => ({}),
			}),
		);
		await flush();
		expect(failures).toBe(1);
		expect(opened.reports).toHaveLength(1);
		expect(String(opened.reports[0])).toContain("cannot migrate");
		expect(await opened.harness.getTask(id, context)).toMatchObject({
			version: 1,
			state: { status: "pending", checkpoint: { phase: "run" } },
		});

		const migrations: number[] = [];
		// The same extension name replaces the old one in place.
		addTask(
			registry,
			versioned(2, "v2", (_input, checkpoint, fromVersion) => {
				migrations.push(fromVersion);
				return { input: null, checkpoint: checkpoint as Step };
			}),
		);
		const receipt = await opened.harness.waitForTask(id, context);
		expect(receipt).toMatchObject({ version: 2, state: { outcome: { status: "completed", result: "v2" } } });
		expect(migrations).toEqual([1]);
		await opened.harness.close(context);
	});

	it("blocks an older record whose newer definition has no migration", async () => {
		const path = await sqlitePath();
		let opened = await openTasks(await openNodeSqliteStorage(path), []);
		const id = await createIn(opened.harness, versioned(1, "v1"));
		await opened.harness.close(context);
		opened = await openTasks(await openNodeSqliteStorage(path), [versioned(2, "v2")]);
		opened.harness.resume();
		await eventually(() => opened.reports.length === 1);
		expect(String(opened.reports[0])).toContain("has no migration from 1");
		expect(await opened.harness.getTask(id, context)).toMatchObject({ version: 1, state: { status: "pending" } });
		await opened.harness.close(context);
	});

	it("settles an aborted blocked task as orphaned and retires its documents", async () => {
		const Scratch = defineDoc<{ n: number }>({
			checkpointWhen: () => false,
			kind: "test.orphan-scratch",
			version: 1,
			scope: "task",
			initial: () => ({ n: 0 }),
		});
		const { harness } = await openTasks(new MemoryStorage(), []);
		const root = await harness.root(context);
		const id = await root.commit(async (tx) => {
			const created = await tx.createTask(versioned(1, "x"), null, { ownership: { kind: "conversation" } });
			(await tx.doc(Scratch, created)).n = 1;
			return created;
		}, context);
		// Before resume: the marking commit settles the blocked task directly.
		expect(await harness.abortTask(id, context)).toBe("marked");
		expect((await harness.getTask(id, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "orphaned", reason: "missing_task" },
		});
		expect(await harness.snapshot(Scratch, id, context)).toBeUndefined();
		await harness.close(context);
	});

	it("orphans a marked task whose definition disappeared while its run was active", async () => {
		const reached = deferred();
		const Running = defineTask<null, Step, null>({
			name: "test.vanishing",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime) => {
					reached.resolve();
					await aborted(runtime.signal);
				},
			},
			abort: async () => {
				throw new Error("must not run");
			},
		});
		const registry = createRegistry();
		const registration = addTask(registry, Running);
		const { harness } = await openTasks(new MemoryStorage(), [], { registry });
		const id = await createIn(harness, Running);
		harness.resume();
		await reached.promise;
		registration.dispose();
		// An active run means the mark does not orphan directly; the scheduler orphans once the run has ended.
		expect(await harness.abortTask(id, context)).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "orphaned",
			reason: "missing_task",
		});
		await harness.close(context);
	});

	it("orphans a reopened abort-marked task without a definition once scheduling resumes", async () => {
		const path = await sqlitePath();
		let opened = await openTasks(await openNodeSqliteStorage(path), [versioned(1, "x")]);
		const id = await createIn(opened.harness, versioned(1, "x"));
		expect(await opened.harness.abortTask(id, context)).toBe("marked");
		await opened.harness.close(context);

		opened = await openTasks(await openNodeSqliteStorage(path), []);
		expect(await opened.harness.getTask(id, context)).toMatchObject({
			abortRequested: true,
			state: { status: "pending" },
		});
		const idle = opened.harness.waitForIdle(context);
		opened.harness.resume();
		await idle;
		expect((await opened.harness.getTask(id, context))?.state).toEqual({
			status: "terminal",
			outcome: { status: "orphaned", reason: "missing_task" },
		});
		await opened.harness.close(context);
	});
});

describe("definition handover", () => {
	type Handover = { phase: "a" } | { phase: "b" } | { phase: "c" };
	type Gates = { readonly a?: Promise<void>; readonly b?: Promise<void>; readonly onEnd?: () => void };

	function handoverTask(
		label: string,
		version: number,
		log: string[],
		options: { readonly gates?: Gates; readonly migrate?: () => { input: null; checkpoint: Handover } } = {},
	) {
		const advance =
			(phase: "a" | "b", next: Handover) =>
			async (_task: unknown, runtime: TaskRuntime<null, Handover, null, object>, ctx: Context) => {
				log.push(`${label}:${phase} start`);
				await options.gates?.[phase];
				await runtime.commit(() => ({ status: "running", checkpoint: next }), ctx);
				// Leave room for a wrongly dispatched successor before this invocation ends.
				await flush();
				options.gates?.onEnd?.();
				log.push(`${label}:${phase} end`);
			};
		return defineTask<null, Handover, null>({
			name: "test.handover",
			version,
			initial: () => ({ phase: "a" }),
			phases: {
				a: advance("a", { phase: "b" }),
				b: advance("b", { phase: "c" }),
				c: async (_task, runtime, ctx) => {
					log.push(`${label}:c`);
					await runtime.commit(() => completed(null), ctx);
				},
			},
			abort: async (_task, runtime, ctx) => {
				log.push(`${label}:abort`);
				await runtime.commit(() => abortedWith(label), ctx);
			},
			...(options.migrate === undefined ? {} : { migrate: options.migrate }),
		});
	}

	async function startHandover(log: string[], gates: Gates, storage = new MemoryStorage(), version = 1) {
		const registry = createRegistry();
		const old = addTask(registry, handoverTask("old", version, log, { gates }));
		const opened = await openTasks(storage, [], { registry });
		const id = await createIn(opened.harness, handoverTask("old", version, log));
		opened.harness.resume();
		await eventually(() => log.length === 1);
		return { ...opened, old, id };
	}

	it("hands over at the next phase boundary to a same-version replacement without overlap", async () => {
		const log: string[] = [];
		const gate = deferred();
		const { harness, registry, id } = await startHandover(log, { a: gate.promise });
		// The same extension name replaces the old one in place.
		addTask(registry, handoverTask("new", 1, log));
		gate.resolve();
		await harness.waitForTask(id, context);
		expect(log).toEqual(["old:a start", "old:a end", "new:b start", "new:b end", "new:c"]);
		await harness.close(context);
	});

	it("keeps the memos across a handover", async () => {
		type Memoed = { phase: "a" } | { phase: "b" };
		const log: string[] = [];
		const gate = deferred();
		const reached = deferred();
		const memoTask = (label: string) =>
			defineTask<null, Memoed, string>({
				name: "test.handover-memo",
				version: 1,
				initial: () => ({ phase: "a" }),
				phases: {
					a: async (_task, runtime, ctx) => {
						await runtime.memo("picked", label, ctx);
						reached.resolve();
						await gate.promise;
						await runtime.commit(() => ({ status: "running", checkpoint: { phase: "b" } }), ctx);
					},
					b: async (_task, runtime, ctx) => {
						// The candidate loses to the memo the old definition stored.
						const picked = await runtime.memo("picked", label, ctx);
						log.push(`${label}:b ${picked}`);
						await runtime.commit(() => completed(picked), ctx);
					},
				},
				abort: async () => {},
			});
		const registry = createRegistry();
		addTask(registry, memoTask("old"));
		const { harness } = await openTasks(new MemoryStorage(), [], { registry });
		const id = await createIn(harness, memoTask("old"));
		harness.resume();
		await reached.promise;
		addTask(registry, memoTask("new"));
		gate.resolve();
		const receipt = await harness.waitForTask(id, context);
		expect(receipt.state.outcome).toEqual({ status: "completed", result: "old" });
		expect(log).toEqual(["new:b old"]);
		await harness.close(context);
	});

	it("hands over to a newer version with a migration", async () => {
		const log: string[] = [];
		const gate = deferred();
		const { harness, registry, id } = await startHandover(log, { a: gate.promise });
		// The same extension name replaces the old one in place.
		addTask(registry, handoverTask("v2", 2, log, { migrate: () => ({ input: null, checkpoint: { phase: "c" } }) }));
		gate.resolve();
		const receipt = await harness.waitForTask(id, context);
		expect(receipt.version).toBe(2);
		expect(log).toEqual(["old:a start", "old:a end", "v2:c"]);
		await harness.close(context);
	});

	it("hands over to a newer version whose migration fails and leaves the task blocked", async () => {
		const log: string[] = [];
		const gate = deferred();
		const { harness, registry, id, infos } = await startHandover(log, { a: gate.promise });
		// The same extension name replaces the old one in place.
		addTask(
			registry,
			handoverTask("broken", 2, log, {
				migrate: () => {
					throw new Error("broken migration");
				},
			}),
		);
		gate.resolve();
		await eventually(() => infos.length === 1);
		expect(infos).toMatchObject([{ kind: "migration_failed", task: { id } }]);
		await flush();
		expect(await harness.getTask(id, context)).toMatchObject({
			version: 1,
			state: { status: "pending", checkpoint: { phase: "b" } },
		});
		expect(log).toEqual(["old:a start", "old:a end"]);
		await harness.close(context);
	});

	it("keeps running under the old definition when the replacement is missing or cannot take the task", async () => {
		const log: string[] = [];
		const gateA = deferred();
		const gateB = deferred();
		const { harness, registry, old, id, infos } = await startHandover(log, { a: gateA.promise, b: gateB.promise });
		old.dispose();
		gateA.resolve();
		await eventually(() => log.includes("old:b start"));
		// A newer definition without a migration cannot take the task either.
		addTask(registry, handoverTask("unmigratable", 2, log));
		gateB.resolve();
		await harness.waitForTask(id, context);
		expect(log).toEqual(["old:a start", "old:a end", "old:b start", "old:b end", "old:c"]);
		expect(infos).toMatchObject([
			{ kind: "task_outdated", task: { id }, reason: "missing_task" },
			{ kind: "task_outdated", task: { id }, reason: "migration_failed" },
		]);
		await harness.close(context);
	});

	it("reports a replacement older than the running task as `task_too_old` and keeps the old definition", async () => {
		const log: string[] = [];
		const gate = deferred();
		const { harness, registry, id, infos } = await startHandover(log, { a: gate.promise }, new MemoryStorage(), 2);
		// The same extension name replaces the running definition with an older version.
		addTask(registry, handoverTask("older", 1, log));
		gate.resolve();
		await harness.waitForTask(id, context);
		expect(log).toEqual(["old:a start", "old:a end", "old:b start", "old:b end", "old:c"]);
		expect(infos).toMatchObject([{ kind: "task_outdated", task: { id }, reason: "task_too_old" }]);
		await harness.close(context);
	});

	it("rejects a runtime commit of the old invocation queued behind its handover commit", async () => {
		const log: string[] = [];
		const gate = deferred();
		const storage = new ControlledStorage();
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		let oldRuntime: TaskRuntime<null, Handover, null, object> | undefined;
		let harnessRef: OpenHarness | undefined;
		const registry = createRegistry();
		const Old = defineTask<null, Handover, null>({
			name: "test.handover",
			version: 1,
			initial: () => ({ phase: "a" }),
			phases: {
				a: async (task, runtime, ctx) => {
					oldRuntime = runtime;
					await gate.promise;
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "b" } }), ctx);
					// Hold the line with an unrelated commit so the handover commit queues behind it.
					held = storage.holdCommits();
					void harnessRef!.commit(async (tx) => {
						await tx.appendEntry(task.conversationId, { kind: "blocker" });
					}, ctx);
				},
				b: async () => {},
				c: async () => {},
			},
			abort: async () => {},
		});
		addTask(registry, Old);
		const { harness } = await openTasks(storage, [], { registry });
		harnessRef = harness;
		const id = await createIn(harness, Old);
		harness.resume();
		await eventually(() => oldRuntime !== undefined);
		// The same extension name replaces the old one in place.
		addTask(registry, handoverTask("new", 1, log));
		gate.resolve();
		await eventually(() => held !== undefined);
		await held!.entered;
		await flush();
		// Queued behind the handover commit while the invocation has not ended yet.
		const late = oldRuntime!.commit(() => completed(null), context);
		held!.release();
		await expect(late).rejects.toThrow("invocation has ended");
		await harness.waitForTask(id, context);
		expect(log).toEqual(["new:b start", "new:b end", "new:c"]);
		await harness.close(context);
	});

	it("preserves an abort mark that races the handover commit; the new definition aborts", async () => {
		const log: string[] = [];
		const gate = deferred();
		const storage = new ControlledStorage();
		let held: ReturnType<ControlledStorage["holdCommits"]> | undefined;
		// The progress commit landed; hold the next commit, the handover, and queue the abort mark behind it.
		const gates: Gates = {
			a: gate.promise,
			onEnd: () => {
				held ??= storage.holdCommits();
			},
		};
		const { harness, registry, id } = await startHandover(log, gates, storage);
		// The same extension name replaces the old one in place.
		addTask(registry, handoverTask("new", 1, log));
		gate.resolve();
		await eventually(() => held !== undefined);
		await held!.entered;
		const aborting = harness.abortTask(id, context);
		held!.release();
		expect(await aborting).toBe("marked");
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "aborted", reason: "new" });
		const states = storage.commits.flatMap((writes) =>
			writes.flatMap((write) =>
				write.type === "task" && write.value.id === id
					? [`${write.value.state.status}${write.value.abortRequested ? "+mark" : ""}`]
					: [],
			),
		);
		// created, reserved, progress, handover, mark, abort reservation, aborted
		expect(states).toEqual([
			"pending",
			"running",
			"running",
			"pending",
			"pending+mark",
			"running+mark",
			"terminal+mark",
		]);
		expect(log).toEqual(["old:a start", "old:a end", "new:abort"]);
		await harness.close(context);
	});
});

describe("Harness open", () => {
	it("releases its registry subscription and closes the Session when open fails", async () => {
		const storage = new ControlledStorage();
		const log: string[] = [];
		const Stuck = defineTask<null, Step, null>({
			name: "test.stuck",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async () => {
					log.push("run");
					await new Promise(() => {});
				},
			},
			abort: async () => {},
		});
		// Leave a running task behind so open has a reconciliation commit to fail.
		const first = await openTasks(storage, [Stuck]);
		await createIn(first.harness, Stuck);
		first.harness.resume();
		await eventually(() => log.length === 1);

		const registry = createRegistry();
		const reader = countingReader(registry);
		storage.failNextCommit(new Error("disk full"));
		await expect(Harness.open(storage, { models: createModels(), registry: reader }, context)).rejects.toThrow(
			"disk full",
		);
		expect(reader.subscriptions()).toBe(0);
		await expect(storage.task(1 as TaskId, context)).rejects.toThrow();
	});
});
