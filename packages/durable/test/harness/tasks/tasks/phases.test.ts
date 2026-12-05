// Task phases.

import { withCancel } from "@nycode/chord/context";
import {
	defineDoc,
	defineEntry,
	defineTask,
	defineTool,
	type EntryId,
	MemoryStorage,
	type RegistrySnapshot,
	type TaskId,
	type TaskRuntime,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import type { SessionImpl } from "../../../../src/session/session.ts";
import { addHooks, addTool, user } from "../../../support/harness-support.ts";
import { context, flush } from "../../../support/session-support.ts";
import { abortedWith, completed, deferred, eventually } from "../../../support/task-support.ts";
import { gated, oneStep, openRoot, start } from "./tasks-test-support.ts";

describe("task phases", () => {
	it("continues one invocation through checkpoint progress and completes with a typed result", async () => {
		const seen: number[] = [];
		const runtimes = new Set<unknown>();
		const Counter = defineTask<{ to: number }, { phase: "count"; n: number }, number>({
			name: "test.counter",
			version: 1,
			initial: () => ({ phase: "count", n: 0 }),
			phases: {
				count: async (task, runtime, ctx) => {
					seen.push(task.state.checkpoint.n);
					runtimes.add(runtime);
					await runtime.commit((_tx, current) => {
						const n = current.state.checkpoint.n + 1;
						return n === task.input.to ? completed(n) : { status: "running", checkpoint: { phase: "count", n } };
					}, ctx);
				},
			},
			abort: async () => {},
		});
		const { harness, root } = await openRoot([Counter]);
		const id = await root.commit(
			(tx) => tx.createTask(Counter, { to: 3 }, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();
		const receipt = await harness.waitForTask(id, context);
		const result: number | undefined =
			receipt.state.outcome.status === "completed" ? receipt.state.outcome.result : undefined;
		expect(result).toBe(3);
		expect(seen).toEqual([0, 1, 2]);
		expect(runtimes.size).toBe(1);
		await harness.close(context);
	});

	it("faults a phase without durable progress and a throwing phase", async () => {
		const Idle = oneStep("test.idle", async () => {});
		const DocumentOnly = oneStep("test.document-only", async (_task, runtime, ctx) => {
			// A commit that returns no state is not progress.
			await runtime.commit(() => undefined, ctx);
		});
		const Throws = oneStep("test.throws", async () => {
			throw new Error("boom");
		});
		const { harness, root } = await openRoot([Idle, DocumentOnly, Throws]);
		const ids = [await start(root, Idle), await start(root, DocumentOnly), await start(root, Throws)];
		harness.resume();
		const outcomes = await Promise.all(ids.map(async (id) => (await harness.waitForTask(id, context)).state.outcome));
		expect(outcomes).toEqual([
			{ status: "faulted", error: { message: "Task test.idle phase run returned without durable progress" } },
			{
				status: "faulted",
				error: { message: "Task test.document-only phase run returned without durable progress" },
			},
			{ status: "faulted", error: { message: "boom" } },
		]);
		await harness.close(context);
	});

	it("keeps a committed terminal outcome when the handler throws afterwards", async () => {
		let lateCommit: unknown;
		const Done = oneStep<string>("test.done", async (_task, runtime, ctx) => {
			await runtime.commit(() => completed("ok"), ctx);
			lateCommit = await runtime.commit(() => undefined, ctx).catch((error: unknown) => error);
			throw new Error("after terminal");
		});
		const { harness, root } = await openRoot([Done]);
		const id = await start(root, Done);
		harness.resume();
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({ status: "completed", result: "ok" });
		await eventually(() => lateCommit !== undefined);
		expect(String(lateCommit)).toContain(`Task ${id} is terminal`);
		await harness.close(context);
	});

	it("compares checkpoints by value, including arrays", async () => {
		const Collect = defineTask<null, { phase: "collect"; items: string[] }, null>({
			name: "test.collect",
			version: 1,
			initial: () => ({ phase: "collect", items: [] }),
			phases: {
				collect: async (task, runtime, ctx) => {
					const items = task.state.checkpoint.items;
					// Two rounds of progress, then an equal copy of the checkpoint, which is no progress.
					const next = items.length < 2 ? [...items, `item${items.length}`] : [...items];
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "collect", items: next } }), ctx);
				},
			},
			abort: async () => {},
		});
		const { harness, root } = await openRoot([Collect]);
		const id = await root.commit(
			(tx) => tx.createTask(Collect, null, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();
		expect((await harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "faulted",
			error: { message: "Task test.collect phase collect returned without durable progress" },
		});
		await harness.close(context);
	});

	it("commits results with entries atomically, keeps memos until terminal, and retires task documents", async () => {
		const Progress = defineDoc<{ lines: string[] }>({
			checkpointWhen: () => false,
			kind: "test.task-progress",
			version: 1,
			scope: "task",
			initial: () => ({ lines: [] }),
		});
		const Answer = defineEntry("answer");
		const Child = oneStep("test.child", async (_task, runtime, ctx) => {
			await runtime.commit(() => completed(null), ctx);
		});
		let childId: TaskId | undefined;
		let progressSeen: unknown;
		const Writer = defineTask<null, { phase: "write" } | { phase: "answer" }, { entryId: EntryId }>({
			name: "test.writer",
			version: 1,
			initial: () => ({ phase: "write" }),
			phases: {
				write: async (task, runtime, ctx) => {
					expect(await runtime.memo("choice", ctx)).toBeUndefined();
					const winners = await Promise.all([runtime.memo("choice", "a", ctx), runtime.memo("choice", "b", ctx)]);
					expect(winners).toEqual(["a", "a"]);
					expect(await runtime.memo("choice", ctx)).toBe("a");
					// Memo names never resolve to inherited object properties.
					expect(await runtime.memo("toString", ctx)).toBeUndefined();
					expect(await runtime.memo("toString", "own", ctx)).toBe("own");
					await runtime.commit(async (tx) => {
						(await tx.doc(Progress, task.id)).lines.push("wrote");
						// Task creation defaults to the task's own conversation.
						childId = await tx.createTask(Child, null, { ownership: { kind: "conversation" } });
						return { status: "running", checkpoint: { phase: "answer" } };
					}, ctx);
				},
				answer: async (task, runtime, ctx) => {
					expect(task.memos).toEqual({ choice: "a", toString: "own" });
					await runtime.commit(async (tx) => {
						progressSeen = [...(await tx.doc(Progress, task.id)).lines];
					}, ctx);
					await runtime.commit(async (tx, current) => {
						const entry = await tx.appendEntry(current.conversationId, { kind: "answer", model: [user("done")] });
						return completed({ entryId: entry.id });
					}, ctx);
				},
			},
			abort: async () => {},
		});
		class CountingStorage extends MemoryStorage {
			documentScans = 0;
			override scanDocuments(...args: Parameters<MemoryStorage["scanDocuments"]>) {
				this.documentScans++;
				return super.scanDocuments(...args);
			}
		}
		const storage = new CountingStorage();
		const { harness, root } = await openRoot([Writer, Child], { storage });
		const conversation = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		const id = await conversation.commit(
			(tx) => tx.createTask(Writer, null, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();
		const receipt = await harness.waitForTask(id, context);
		expect(receipt.state).not.toHaveProperty("checkpoint");
		expect(receipt).not.toHaveProperty("memos");
		const outcome = receipt.state.outcome;
		if (outcome.status !== "completed") throw new Error("expected completion");
		const entry = await harness.commit((tx) => tx.entry(outcome.result.entryId), context);
		expect(Answer.is(entry)).toBe(true);
		expect(entry?.conversationId).toBe(conversation.id);
		expect(progressSeen).toEqual(["wrote"]);
		expect(await harness.snapshot(Progress, id, context)).toBeUndefined();
		// The Session indexed the documents of the tasks it created, so no terminal commit scanned for them, and it dropped
		// each task's entry at its end.
		expect(storage.documentScans).toBe(0);
		expect((harness as unknown as SessionImpl).documentCacheSizes.taskDocuments).toBe(0);
		expect(await harness.getTask(id, context)).toEqual(receipt);
		expect((await harness.waitForTask(childId!, context)).conversationId).toBe(conversation.id);
		expect(root.id).not.toBe(conversation.id);
		await harness.close(context);
	});

	it("resumes a waiting task once every task in `on` is terminal, whatever the outcome", async () => {
		const gate = deferred();
		const order: string[] = [];
		let on: TaskId[] = [];
		let outcomes: string[] = [];
		const Waiter = defineTask<null, { phase: "wait" } | { phase: "resume" }, null>({
			name: "test.waiter",
			version: 1,
			initial: () => ({ phase: "wait" }),
			phases: {
				wait: async (_task, runtime, ctx) => {
					order.push("wait");
					const checkpoint = { phase: "resume" } as const;
					await runtime.commit(() => ({ status: "waiting", checkpoint, on, policy: "allSettled" }), ctx);
				},
				resume: async (_task, runtime, ctx) => {
					order.push("resume");
					outcomes = (await runtime.outcomes(on, ctx)).map((outcome) => outcome.status);
					await runtime.commit(() => completed(null), ctx);
				},
			},
			abort: async (_task, runtime, ctx) => runtime.commit(() => abortedWith("test"), ctx),
		});
		const First = oneStep("test.first", async (_task, runtime, ctx) => {
			order.push("first");
			await gate.promise;
			await runtime.commit(() => completed(null), ctx);
		});
		const Faulting = oneStep("test.faulting", async () => {
			order.push("faulting");
			throw new Error("fails");
		});
		const { harness, root } = await openRoot([First, Faulting, Waiter]);
		const first = await start(root, First);
		const faulting = await start(root, Faulting);
		on = [first, faulting];
		const waiter = await root.commit(
			(tx) => tx.createTask(Waiter, null, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();
		await eventually(() => order.length === 3);
		await flush();
		expect(order.sort()).toEqual(["faulting", "first", "wait"]);
		expect((await harness.getTask(waiter, context))?.state).toMatchObject({ status: "waiting", on });
		gate.resolve();
		await harness.waitForTask(waiter, context);
		expect(order.at(-1)).toBe("resume");
		expect(outcomes).toEqual(["completed", "faulted"]);
		await harness.close(context);
	});

	// #10549
	it("stamps startedAt at the first run and endedAt when terminal, keeping startedAt through a wait", async () => {
		let clock = 1_000;
		const gate = deferred();
		let on: TaskId[] = [];
		const Waiter = defineTask<null, { phase: "wait" } | { phase: "resume" }, null>({
			name: "test.timed-waiter",
			version: 1,
			initial: () => ({ phase: "wait" }),
			phases: {
				wait: (_task, runtime, ctx) => {
					const checkpoint = { phase: "resume" } as const;
					return runtime.commit(() => ({ status: "waiting", checkpoint, on, policy: "allSettled" }), ctx);
				},
				resume: (_task, runtime, ctx) => runtime.commit(() => completed(null), ctx),
			},
			abort: async (_task, runtime, ctx) => runtime.commit(() => abortedWith("test"), ctx),
		});
		const Held = gated("test.timed-held", gate.promise);
		const { harness, root } = await openRoot([Waiter, Held], { now: () => clock });
		const held = await start(root, Held);
		on = [held];
		const waiter = await root.commit(
			(tx) => tx.createTask(Waiter, null, { ownership: { kind: "conversation" } }),
			context,
		);
		const times = async () =>
			(await harness.inspect(context)).tasks.map(({ record }) => [record.id, record.startedAt, record.endedAt]);
		expect(await times()).toEqual([
			[held, undefined, undefined],
			[waiter, undefined, undefined],
		]);

		clock = 2_000;
		harness.resume();
		await eventually(async () => (await harness.getTask(waiter, context))?.state.status === "waiting");
		expect(await times()).toEqual([
			[held, 2_000, undefined],
			[waiter, 2_000, undefined],
		]);

		// The waiter runs again at 5_000; its start stays the first run.
		clock = 5_000;
		gate.resolve();
		const settledWaiter = await harness.waitForTask(waiter, context);
		const settledHeld = await harness.getTask(held, context);
		expect([settledHeld?.startedAt, settledHeld?.endedAt]).toEqual([2_000, 5_000]);
		expect([settledWaiter.startedAt, settledWaiter.endedAt]).toEqual([2_000, 5_000]);
		await harness.close(context);
	});

	it("keeps one registry snapshot per phase and refreshes it at the phase boundary", async () => {
		const seen: { phase: string; tools: string[]; same: boolean }[] = [];
		const phaseGate = deferred();
		const entered = deferred();
		const tools = (snapshot: RegistrySnapshot) => snapshot.tools().map(({ tool }) => tool.name);
		const Snapshots = defineTask<null, { phase: "a" } | { phase: "b" }, null>({
			name: "test.snapshots",
			version: 1,
			initial: () => ({ phase: "a" }),
			phases: {
				a: async (_task, runtime, ctx) => {
					const before = runtime.registry;
					entered.resolve();
					await phaseGate.promise;
					seen.push({ phase: "a", tools: tools(runtime.registry), same: runtime.registry === before });
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "b" } }), ctx);
				},
				b: async (_task, runtime, ctx) => {
					seen.push({ phase: "b", tools: tools(runtime.registry), same: true });
					await runtime.commit(() => completed(null), ctx);
				},
			},
			abort: async () => {},
		});
		const { harness, registry, root } = await openRoot([Snapshots]);
		const id = await root.commit(
			(tx) => tx.createTask(Snapshots, null, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();
		await entered.promise;
		addTool(
			registry,
			defineTool({
				name: "late",
				description: "late",
				parameters: obj({}),
				execute: async () => ({}),
			}),
		);
		phaseGate.resolve();
		await harness.waitForTask(id, context);
		expect(seen).toEqual([
			{ phase: "a", tools: [], same: true },
			{ phase: "b", tools: ["late"], same: true },
		]);
		await harness.close(context);
	});

	it("resolves the agent at first use in a phase from its snapshot, keeps it for the phase, and anew at the next", async () => {
		type PingHooks = { ping(): void };
		const pings: string[] = [];
		const seen: { phase: string; pings: string[]; thinking: string; same?: boolean }[] = [];
		const beforeUse = deferred();
		const afterUse = deferred();
		const waitingBeforeUse = deferred();
		const waitingAfterUse = deferred();
		const ping = async (runtime: TaskRuntime<null, { phase: string }, null, PingHooks>) => {
			pings.length = 0;
			await runtime.hooks.each("ping", (handler) => handler());
			return [...pings];
		};
		const Phases = defineTask<null, { phase: "a" } | { phase: "b" }, null, PingHooks>({
			name: "test.agent-phases",
			version: 1,
			initial: () => ({ phase: "a" }),
			phases: {
				a: async (_task, runtime, ctx) => {
					waitingBeforeUse.resolve();
					await beforeUse.promise;
					const first = await runtime.agent(ctx);
					seen.push({ phase: "a", pings: await ping(runtime), thinking: first.thinkingLevel });
					waitingAfterUse.resolve();
					await afterUse.promise;
					const second = await runtime.agent(ctx);
					seen.push({
						phase: "a",
						pings: await ping(runtime),
						thinking: second.thinkingLevel,
						same: second === first,
					});
					await runtime.commit(() => ({ status: "running", checkpoint: { phase: "b" } }), ctx);
				},
				b: async (_task, runtime, ctx) => {
					const agent = await runtime.agent(ctx);
					seen.push({ phase: "b", pings: await ping(runtime), thinking: agent.thinkingLevel });
					await runtime.commit(() => completed(null), ctx);
				},
			},
			abort: async () => {},
		});
		const { harness, registry, root } = await openRoot([Phases]);
		addHooks(registry, Phases, { ping: () => void pings.push("before") });
		const id = await root.commit(
			(tx) => tx.createTask(Phases, null, { ownership: { kind: "conversation" } }),
			context,
		);
		harness.resume();

		// Configured during the phase but before its first use: the lazy resolution reads it.
		await waitingBeforeUse.promise;
		await root.configure({ thinkingLevel: "low" }, context);
		beforeUse.resolve();
		// Configured and installed after the first use: not seen until the next phase.
		await waitingAfterUse.promise;
		addHooks(registry, Phases, { ping: () => void pings.push("late") });
		await root.configure({ thinkingLevel: "high" }, context);
		afterUse.resolve();

		await harness.waitForTask(id, context);
		expect(seen).toEqual([
			{ phase: "a", pings: ["before"], thinking: "low" },
			{ phase: "a", pings: ["before"], thinking: "low", same: true },
			{ phase: "b", pings: ["before", "late"], thinking: "high" },
		]);
		await harness.close(context);
	});

	it("rejects an agent() wait whose caller context is cancelled, without affecting the phase's resolution", async () => {
		let cancelled: unknown;
		let resolved: string | undefined;
		const Agent = oneStep("test.agent-cancel", async (_task, runtime, ctx) => {
			const caller = withCancel(ctx);
			caller.cancel(new Error("caller gone"));
			cancelled = await runtime.agent(caller.context).catch((error: unknown) => error);
			resolved = (await runtime.agent(ctx)).thinkingLevel;
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Agent]);
		await harness.waitForTask(await start(root, Agent), context);
		expect(cancelled).toMatchObject({ message: "caller gone" });
		expect(resolved).toBe("off");
		await harness.close(context);
	});

	it("observes a failed agent resolution whose only caller stopped waiting", async () => {
		let fail = false;
		const settings = {
			get extensions(): undefined {
				if (fail) throw new Error("settings broke");
				return undefined;
			},
		};
		let resolved: unknown;
		const Agent = oneStep("test.agent-failure", async (_task, runtime, ctx) => {
			const caller = withCancel(ctx);
			caller.cancel(new Error("caller gone"));
			fail = true;
			await runtime.agent(caller.context).catch(() => {});
			// Let an unobserved rejection surface before the task ends.
			await new Promise((resolve) => setTimeout(resolve, 0));
			resolved = await runtime.agent(ctx).catch((error: unknown) => error);
			await runtime.commit(() => completed(null), ctx);
		});
		const { harness, root } = await openRoot([Agent], { settings });
		await harness.waitForTask(await start(root, Agent), context);
		expect(resolved).toMatchObject({ message: "settings broke" });
		await harness.close(context);
	});
});
