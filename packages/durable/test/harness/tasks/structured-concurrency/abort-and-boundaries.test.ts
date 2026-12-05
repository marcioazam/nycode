// Abort order, boundaries, and a conversation's abort at its boundaries.

import type { ConversationId, Harness, MemoryStorage, StorageWrite, TaskId } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { ControlledStorage, context, refusingAt } from "../../../support/session-support.ts";
import { aborted, eventually } from "../../../support/task-support.ts";
import {
	gate,
	log,
	Node,
	type Opened,
	OWN_CONVERSATION,
	open,
	openNodes,
	outcomeOf,
	script,
	spawn,
	spawnAndFinish,
	start,
	state,
	Unregistered,
	waitOn,
} from "./structured-concurrency-test-support.ts";

describe("abort order", () => {
	/** Script `name` to spawn `child` and wait on it; its abort handler records the child's status first. */
	function chain(harness: () => Harness, name: string, child: string): { id?: TaskId } {
		const found: { id?: TaskId } = {};
		script(name, {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					found.id = await spawn(tx, runtime.taskId, child);
					return waitOn([found.id], "allSettled");
				}, ctx),
			abort: async (runtime, ctx) => {
				log.push(`${name} saw ${(await harness().getTask(found.id!, context))!.state.status}`);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		return found;
	}

	it("runs abort handlers bottom-up across three levels, each after the level below is terminal", async () => {
		let opened: Opened | undefined;
		const b = chain(() => opened!.harness, "a", "b");
		const c = chain(() => opened!.harness, "b", "c");
		opened = await openNodes();
		const { harness, root } = opened;
		const a = await start(root, "a");
		await eventually(() => log.includes("run:c"));
		await eventually(async () => (await state(harness, c.id!)).status === "running");
		expect(await harness.abortTask(a, context)).toBe("marked");
		expect(await outcomeOf(harness, a)).toBe("aborted");
		expect(log.filter((line) => line.startsWith("abort:") || line.includes(" saw "))).toEqual([
			"abort:c",
			"abort:b",
			"b saw terminal",
			"abort:a",
			"a saw terminal",
		]);
		expect(b.id).toBeDefined();
		await harness.close(context);
	});

	it("does not wait for a task it waits on but does not own", async () => {
		const { harness, root } = await openNodes();
		const other = await start(root, "other");
		script("parent", { run: (runtime, ctx) => runtime.commit(() => waitOn([other], "allSettled"), ctx) });
		const parent = await start(root, "parent");
		await eventually(async () => (await state(harness, parent)).status === "waiting");
		await harness.abortTask(parent, context);
		expect(await outcomeOf(harness, parent)).toBe("aborted");
		expect((await state(harness, other)).status).toBe("running");
		open("other");
		await harness.close(context);
	});

	it("reports an abort-marked task as waiting for its live owned work", async () => {
		const { harness, root } = await openNodes();
		let child: TaskId | undefined;
		script("child", {
			abort: async (runtime, ctx) => {
				await gate("abort.child").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		script("parent", {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					child = await spawn(tx, runtime.taskId, "child");
					return waitOn([child], "allSettled");
				}, ctx),
		});
		const parent = await start(root, "parent");
		await eventually(async () => (await state(harness, parent)).status === "waiting");
		await harness.abortTask(parent, context);
		await eventually(() => log.includes("abort:child"));
		const inspected = (await harness.inspect(context)).tasks.find((task) => task.record.id === parent);
		expect(inspected?.state).toEqual({ kind: "waiting", on: [child] });
		open("abort.child");
		expect(await outcomeOf(harness, parent)).toBe("aborted");
		await harness.close(context);
	});

	it("faults an abort handler that tries to wait", async () => {
		const { harness, root } = await openNodes();
		script("parent", { abort: (runtime, ctx) => runtime.commit(() => waitOn([], "allSettled"), ctx) });
		const parent = await start(root, "parent");
		await eventually(() => log.includes("run:parent"));
		await harness.abortTask(parent, context);
		expect((await harness.waitForTask(parent, context)).state.outcome).toMatchObject({
			status: "faulted",
			error: { message: expect.stringContaining("cannot wait") },
		});
		await harness.close(context);
	});

	it("orphans a blocked task only after its owned work drained", async () => {
		const { harness, root } = await openNodes();
		const { owner, child } = await root.commit(async (tx) => {
			const owner = await tx.createTask(Unregistered, { name: "owner" }, OWN_CONVERSATION);
			return { owner, child: await spawn(tx, owner, "child") };
		}, context);
		await eventually(() => log.includes("run:child"));
		expect(await harness.abortTask(owner, context)).toBe("marked");
		expect(await outcomeOf(harness, child)).toBe("aborted");
		expect((await harness.waitForTask(owner, context)).state.outcome).toEqual({
			status: "orphaned",
			reason: "missing_task",
		});
		await harness.close(context);
	});

	it("cascades through task and conversation edges, bottom-up", async () => {
		const { harness, root } = await openNodes();
		let b: TaskId | undefined;
		let x: TaskId | undefined;
		script("a", {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					b = await spawn(tx, runtime.taskId, "b");
					return waitOn([b], "allSettled");
				}, ctx),
		});
		script("b", {
			run: async (runtime, ctx) => {
				await runtime.commit(async (tx) => {
					const conversation = await tx.createConversation({
						ownership: { kind: "task", taskId: runtime.taskId },
					});
					x = await tx.createTask(Node, { name: "x" }, { ...OWN_CONVERSATION, conversationId: conversation.id });
					return { status: "running", checkpoint: { phase: "resume", round: 1 } };
				}, ctx);
			},
			resume: async (runtime) => {
				await aborted(runtime.signal);
			},
		});
		const a = await start(root, "a");
		await eventually(() => log.includes("run:x"));
		await harness.abortTask(a, context);
		expect(await outcomeOf(harness, a)).toBe("aborted");
		expect(await outcomeOf(harness, x!)).toBe("aborted");
		expect(log.filter((line) => line.startsWith("abort:"))).toEqual(["abort:x", "abort:b", "abort:a"]);
		await harness.close(context);
	});
});

// ─── Background and terminal owners ─────────────────────────────────────────

describe("boundaries", () => {
	it("keeps background work through Conversation.abort(); { background: true } aborts it and waits", async () => {
		const { harness, root } = await openNodes();
		const foreground = await start(root, "foreground");
		let child: TaskId | undefined;
		let below: TaskId | undefined;
		script("background", {
			run: async (runtime, ctx) => {
				await runtime.commit(async (tx) => {
					child = await spawn(tx, runtime.taskId, "child");
					const conversation = await tx.createConversation({
						ownership: { kind: "task", taskId: runtime.taskId },
					});
					below = await tx.createTask(
						Node,
						{ name: "below" },
						{ ...OWN_CONVERSATION, conversationId: conversation.id },
					);
					return waitOn([child], "allSettled");
				}, ctx);
			},
		});
		const background = await start(root, "background", { ...OWN_CONVERSATION, background: true });
		await eventually(() => log.includes("run:below") && log.includes("run:child"));
		await root.abort(context);
		expect(await outcomeOf(harness, foreground)).toBe("aborted");
		for (const id of [background, child!, below!]) expect((await state(harness, id)).status).not.toBe("terminal");
		await root.abort(context, { background: true });
		for (const id of [background, child!, below!]) expect((await state(harness, id)).status).toBe("terminal");
		await harness.close(context);
	});

	it("never cascades from a terminal owner: an aborted subagent's conversation runs new work normally", async () => {
		const { harness, root } = await openNodes();
		let conversation: ConversationId | undefined;
		script("agent", {
			run: async (runtime, ctx) => {
				await runtime.commit(async (tx) => {
					conversation = (await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } })).id;
					return { status: "running", checkpoint: { phase: "resume", round: 1 } };
				}, ctx);
			},
			resume: async (runtime) => {
				await aborted(runtime.signal);
			},
		});
		const agent = await start(root, "agent");
		await eventually(() => log.includes("resume:agent"));
		await harness.abortTask(agent, context);
		expect(await outcomeOf(harness, agent)).toBe("aborted");
		const child = (await harness.conversation(conversation!, context))!;
		const question = await start(child, "question");
		open("question");
		expect(await outcomeOf(harness, question)).toBe("completed");
		await harness.close(context);
	});
});

describe("conversation abort and boundaries", () => {
	it("marks a held completed task with Conversation.abort(): the work below is aborted, the outcome stays", async () => {
		const { harness, root } = await openNodes();
		const child = spawnAndFinish("held", "child");
		const held = await start(root, "held");
		await eventually(async () => (await state(harness, held)).status === "completing");
		await root.abort(context);
		expect(await outcomeOf(harness, child.id!)).toBe("aborted");
		const record = await harness.waitForTask(held, context);
		expect(record.state.outcome.status).toBe("completed");
		expect(record.abortRequested).toBe(true);
		await harness.close(context);
	});

	it("marks and awaits only the background work reached when { background: true } is admitted", async () => {
		const { harness, root } = await openNodes();
		script("first", {
			abort: async (runtime, ctx) => {
				await gate("abort.first").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const background = { ...OWN_CONVERSATION, background: true };
		const first = await start(root, "first", background);
		await eventually(() => log.includes("run:first"));
		const aborting = root.abort(context, { background: true });
		await eventually(async () => (await harness.getTask(first, context))!.abortRequested);
		const later = await start(root, "later", background);
		open("abort.first");
		await aborting;
		expect((await state(harness, later)).status).not.toBe("terminal");
		expect((await harness.getTask(later, context))!.abortRequested).toBe(false);
		await harness.abortTask(later, context);
		await harness.close(context);
	});

	it("stops a cascade at an unmarked background task, but not at a marked one", async () => {
		const { harness, root } = await openNodes();
		script("owner", {
			abort: async (runtime, ctx) => {
				await gate("abort.owner").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const tree = await root.commit(async (tx) => {
			const owner = await tx.createTask(Node, { name: "owner" }, OWN_CONVERSATION);
			const outer = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
			const background = await tx.createTask(
				Node,
				{ name: "background" },
				{ ...OWN_CONVERSATION, conversationId: outer.id, background: true },
			);
			const inner = await tx.createConversation({ ownership: { kind: "task", taskId: background } });
			return { owner, outer: outer.id, background, inner: inner.id };
		}, context);
		await eventually(() => log.includes("run:owner") && log.includes("run:background"));
		// The owner's abort handler starts at once: background work is not its ordinary owned work.
		await harness.abortTask(tree.owner, context);
		await eventually(() => log.includes("abort:owner"));
		const inner = (await harness.conversation(tree.inner, context))!;
		const outer = (await harness.conversation(tree.outer, context))!;
		const shielded = await start(inner, "shielded");
		const exposed = await start(outer, "exposed");
		expect(await outcomeOf(harness, exposed)).toBe("aborted");
		expect((await harness.getTask(shielded, context))!.abortRequested).toBe(false);
		// Marked directly, the background task cascades into its own subtree.
		await harness.abortTask(tree.background, context);
		expect(await outcomeOf(harness, shielded)).toBe("aborted");
		expect(await outcomeOf(harness, tree.background)).toBe("aborted");
		open("abort.owner");
		expect(await outcomeOf(harness, tree.owner)).toBe("aborted");
		await harness.close(context);
	});

	it("fails the Harness on a failed finalization, which reopening applies", async () => {
		let reject: TaskId | undefined;
		const failure = new Error("disk gone");
		class Failing extends ControlledStorage {
			override commit(
				batches: Parameters<MemoryStorage["commit"]>[0],
				receive: Parameters<MemoryStorage["commit"]>[1],
				ctx: Parameters<MemoryStorage["commit"]>[2],
			) {
				const refuses = (writes: readonly StorageWrite[]): boolean => {
					const finalizes = writes.some(
						(write) =>
							write.type === "task" && write.value.id === reject && write.value.state.status === "terminal",
					);
					if (finalizes) reject = undefined;
					return finalizes;
				};
				return refusingAt((...args) => super.commit(...args), batches, receive, ctx, refuses, failure);
			}
		}
		const storage = new Failing();
		const { harness, root, reports } = await openNodes(storage);
		spawnAndFinish("parent", "child");
		const parent = await start(root, "parent");
		await eventually(async () => (await state(harness, parent)).status === "completing");
		reject = parent;
		open("child");
		expect(await harness.closed).toEqual({ kind: "failed", error: failure });
		expect(reports).toEqual([failure]);
		await harness.close(context);
		const reopened = await openNodes(storage.reopen());
		expect(await outcomeOf(reopened.harness, parent)).toBe("completed");
		await reopened.harness.close(context);
	});
});
