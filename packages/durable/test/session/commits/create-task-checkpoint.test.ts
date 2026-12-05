import { defineTask } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { context, createConversation, openTestSession } from "../../support/session-support.ts";

type Checkpoint = { phase: "start" };

/** A task whose `initial()` returns `checkpoint`, which an extension may get wrong: the types cannot see it. */
function taskStartingWith(name: string, checkpoint: unknown) {
	return defineTask<{ path: string }, Checkpoint, { ok: boolean }>({
		name,
		version: 1,
		initial: () => checkpoint as Checkpoint,
		phases: { start: async () => {} },
		abort: async () => {},
	});
}

describe("Tx.createTask() checkpoint", () => {
	// Without the fix creation succeeds and stores `null`, an array or a number as the checkpoint, so each `rejects` below fails.
	it.each([
		["null", null, "null"],
		["an array", [], "an array"],
		["a number", 7, "a number"],
		["undefined", undefined, "undefined"],
	])("rejects an initial() checkpoint that is %s, naming the task and the value", async (_label, checkpoint, found) => {
		const { session } = openTestSession();
		const conversationId = await createConversation(session);
		const task = taskStartingWith("test.bad-checkpoint", checkpoint);
		await expect(
			session.commit(
				(tx) => tx.createTask(task, { path: "a" }, { ownership: { kind: "conversation" }, conversationId }),
				context,
			),
		).rejects.toThrow(`Task test.bad-checkpoint initial() returned a checkpoint that is not an object: ${found}`);
		// A rejected creation stores nothing and leaves the Session healthy.
		expect(await session.commit((tx) => tx.scanTasks({ conversationId }, 10), context)).toEqual({ items: [] });
	});

	it("still creates a task whose initial() returns an object", async () => {
		const { session } = openTestSession();
		const conversationId = await createConversation(session);
		const task = taskStartingWith("test.good-checkpoint", { phase: "start" });
		const taskId = await session.commit(
			(tx) => tx.createTask(task, { path: "a" }, { ownership: { kind: "conversation" }, conversationId }),
			context,
		);
		const stored = await session.commit((tx) => tx.task(taskId), context);
		expect(stored?.state).toMatchObject({ status: "pending", checkpoint: { phase: "start" } });
	});
});
