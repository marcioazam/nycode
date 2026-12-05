// Task ownership under structured concurrency.

import type { ConversationId, TaskId, TaskOptions } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { context } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import {
	end,
	gate,
	log,
	Node,
	type NodeInput,
	OWN_CONVERSATION,
	open,
	openNodes,
	outcomeOf,
	owned,
	script,
	spawn,
	start,
	state,
	waitOn,
} from "./structured-concurrency-test-support.ts";

describe("task ownership", () => {
	it("creates a child in its owner's conversation with its owner recorded", async () => {
		const { harness, root } = await openNodes();
		let child: TaskId | undefined;
		script("parent", {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					child = await spawn(tx, runtime.taskId, "child");
					return waitOn([child], "allSettled");
				}, ctx),
		});
		const parent = await start(root, "parent");
		await eventually(() => child !== undefined);
		const record = (await harness.getTask(child!, context))!;
		expect(record).toMatchObject({ owner: parent, conversationId: root.id, background: false });
		expect((await harness.getTask(parent, context))!.owner).toBeUndefined();
		open("child");
		expect(await outcomeOf(harness, parent)).toBe("completed");
		await harness.close(context);
	});

	it("rejects no ownership, a missing owner, a child in another conversation, and a background child", async () => {
		const { harness, root } = await openNodes();
		const parent = await start(root, "parent");
		const other = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		const create = (options: TaskOptions) =>
			root.commit((tx) => tx.createTask(Node, { name: "x" }, options), context);
		await expect(create({} as TaskOptions)).rejects.toThrow();
		await expect(create(owned(999_999 as TaskId))).rejects.toThrow("does not exist");
		await expect(create({ ...owned(parent), conversationId: other.id })).rejects.toThrow("owner's conversation");
		await expect(create({ ...owned(parent), background: true })).rejects.toThrow("cannot be background");
		// The owner's conversation is the default, even from a commit bound to another conversation.
		const child = await other.commit((tx) => spawn(tx, parent, "child"), context);
		expect((await harness.getTask(child, context))!.conversationId).toBe(root.id);
		open("parent");
		open("child");
		await harness.waitForTask(parent, context);
		await harness.close(context);
	});

	it("rejects new owned work below an owner that is completing, terminal, or abort-marked", async () => {
		const { harness, root } = await openNodes();
		script("parent", {
			run: async (runtime, ctx) => {
				await runtime.commit(async (tx) => {
					await spawn(tx, runtime.taskId, "child");
					return { status: "running", checkpoint: { phase: "resume", round: 1 } };
				}, ctx);
			},
		});
		const parent = await start(root, "parent");
		await eventually(async () => (await state(harness, parent)).status === "completing");
		const createChild = () => root.commit((tx) => spawn(tx, parent, "late"), context);
		const createConversation = () =>
			root.commit((tx) => tx.createConversation({ ownership: { kind: "task", taskId: parent } }), context);
		await expect(createChild()).rejects.toThrow("is completing");
		await expect(createConversation()).rejects.toThrow("is completing");
		open("child");
		await harness.waitForTask(parent, context);
		await expect(createChild()).rejects.toThrow("is terminal");
		await expect(createConversation()).rejects.toThrow("is terminal");

		script("slow", {
			abort: async (runtime, ctx) => {
				await gate("abort.slow").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const slow = await start(root, "slow");
		await eventually(() => log.includes("run:slow"));
		await harness.abortTask(slow, context);
		await expect(root.commit((tx) => spawn(tx, slow, "late"), context)).rejects.toThrow("is abort-marked");
		open("abort.slow");
		expect(await outcomeOf(harness, slow)).toBe("aborted");
		await harness.close(context);
	});

	it("cannot create a child in its finishing commit, but work it starts in an owned conversation holds it", async () => {
		const { harness, root } = await openNodes();
		script("eager", {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					await spawn(tx, runtime.taskId, "never");
					return end("completed", "eager");
				}, ctx),
		});
		const eager = await start(root, "eager");
		expect((await harness.waitForTask(eager, context)).state.outcome).toMatchObject({
			status: "faulted",
			error: { message: expect.stringContaining("is completing") },
		});
		// The rejected commit wrote nothing.
		const nodes = await harness.commit((tx) => tx.scanTasks({ kind: "test.node" }, 20), context);
		expect(nodes.items.map((task) => (task.input as NodeInput).name)).toEqual(["eager"]);

		let child: ConversationId | undefined;
		script("host", {
			run: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					child = (await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } })).id;
					return { status: "running", checkpoint: { phase: "resume", round: 1 } };
				}, ctx),
			resume: (runtime, ctx) =>
				runtime.commit(async (tx) => {
					await tx.createTask(Node, { name: "inner" }, { ...OWN_CONVERSATION, conversationId: child! });
					return end("completed", "host");
				}, ctx),
		});
		const host = await start(root, "host");
		await eventually(async () => (await state(harness, host)).status === "completing");
		expect(await settled(harness.waitForTask(host, context))).toBe(false);
		open("inner");
		expect(await outcomeOf(harness, host)).toBe("completed");
		await harness.close(context);
	});
});
