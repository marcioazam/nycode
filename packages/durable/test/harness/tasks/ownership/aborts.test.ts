// Ownership: abort cascades, withdrawn inputs, reopen and failed cascade commits.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, type MemoryStorage, type Storage, type StorageWrite, type TaskId } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { ControlledStorage, context, refusingAt } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import {
	busy,
	directories,
	Hold,
	open,
	openHarness,
	ownedChild,
	queuedNote,
	runs,
	status,
	Unregistered,
	Waiter,
} from "./ownership-test-support.ts";

describe("ownership", () => {
	it("cascades an abort mark to the owned foreground subtree and withdraws its queued inputs", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner");
		const nested = await harness.conversation(tree.child, context);
		const deeper = await ownedChild(nested!, "deeper");
		const shielded = await ownedChild(nested!, "shielded", { background: true });
		// Busy conversations queue submissions; the inner task stands in for the child's run.
		await busy(nested!, tree.inner);
		const queued = (await nested!.submit({ type: "input", content: "later" }, context)).id;
		expect(await harness.abortTask(tree.owner, context)).toBe("marked");
		for (const id of [tree.owner, tree.inner, deeper.owner, deeper.inner]) {
			expect((await harness.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		}
		// A nested background owner is a boundary.
		expect((await status(harness, shielded.owner)).status).not.toBe("terminal");
		expect((await status(harness, shielded.inner)).status).not.toBe("terminal");
		expect(await (await harness.submission(queued, context))!.status(context)).toMatchObject({
			status: "unanswered",
			reason: "aborted",
		});
		await harness.abortTask(shielded.owner, context);
		await harness.close(context);
	});

	it("cascades a failed owner but not a completed one", async () => {
		const { harness, root } = await openHarness();
		const failed = await ownedChild(root, "failed");
		const completedTree = await ownedChild(root, "done");
		open("failed", "failed");
		open("done", "completed");
		expect((await harness.waitForTask(failed.inner, context)).state.outcome.status).toBe("aborted");
		expect((await harness.waitForTask(failed.owner, context)).state.outcome.status).toBe("failed");
		await eventually(async () => (await status(harness, completedTree.owner)).status === "completing");
		expect((await status(harness, completedTree.inner)).status).not.toBe("terminal");
		open("done.inner", "completed");
		expect((await harness.waitForTask(completedTree.owner, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	it("aborts a background task directly with its ordinary subtree", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "background", { background: true });
		await harness.abortTask(tree.owner, context);
		expect((await harness.waitForTask(tree.inner, context)).state.outcome.status).toBe("aborted");
		await harness.close(context);
	});

	it("aborts a conversation: queued inputs withdrawn, writes kept, foreground work aborted, background kept", async () => {
		const { harness, root } = await openHarness();
		const foreground = await ownedChild(root, "foreground");
		const background = await ownedChild(root, "background", { background: true });
		await busy(root, foreground.owner);
		const input = (await root.submit({ type: "input", content: "later" }, context)).id;
		const write = (await root.submit({ type: "write", entry: queuedNote("w") }, context)).id;
		await root.abort(context);
		for (const id of [foreground.owner, foreground.inner]) {
			expect((await status(harness, id)).status).toBe("terminal");
		}
		expect((await status(harness, background.owner)).status).not.toBe("terminal");
		expect((await status(harness, background.inner)).status).not.toBe("terminal");
		expect(await (await harness.submission(input, context))!.status(context)).toMatchObject({ reason: "aborted" });
		expect((await (await harness.submission(write, context))!.status(context)).status).toBe("queued");
		await harness.abortTask(background.owner, context);
		await harness.close(context);
	});

	it("aborts work created below a held failed owner, but not below a terminal one", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner", { slowInner: true });
		open("owner", "failed");
		await eventually(async () => (await harness.getTask(tree.inner, context))!.abortRequested);
		expect((await status(harness, tree.owner)).status).toBe("completing");
		const child = (await harness.conversation(tree.child, context))!;
		const create = (name: string) =>
			child.commit((tx) => tx.createTask(Hold, { name }, { ownership: { kind: "conversation" } }), context);
		const during = await create("during");
		expect((await harness.waitForTask(during, context)).state.outcome.status).toBe("aborted");
		open("abort.owner.inner", "completed");
		expect((await harness.waitForTask(tree.owner, context)).state.outcome.status).toBe("failed");
		// A terminal owner never cascades: interrogating its conversation runs normally.
		const after = await create("after");
		open("after", "completed");
		expect((await harness.waitForTask(after, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	it("withdraws queued inputs below the aborted task but keeps its own conversation's queue and queued writes", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner");
		const child = (await harness.conversation(tree.child, context))!;
		await busy(root, tree.owner);
		await busy(child, tree.inner);
		const own = (await root.submit({ type: "input", content: "own" }, context)).id;
		const below = (await child.submit({ type: "input", content: "below" }, context)).id;
		const write = (await child.submit({ type: "write", entry: queuedNote("w") }, context)).id;
		await harness.abortTask(tree.owner, context);
		await harness.waitForTask(tree.inner, context);
		const statusOf = async (id: typeof own) =>
			(await (await harness.submission(id, context))!.status(context)).status;
		expect(await statusOf(own)).toBe("queued");
		expect(await statusOf(below)).toBe("unanswered");
		expect(await statusOf(write)).toBe("queued");
		await harness.close(context);
	});

	it("keeps a nested background owner's subtree when its cancelled background owner is aborted", async () => {
		const { harness, root } = await openHarness();
		const outer = await ownedChild(root, "outer", { background: true });
		const inner = await ownedChild((await harness.conversation(outer.child, context))!, "inner", {
			background: true,
		});
		await harness.abortTask(outer.owner, context);
		expect((await harness.waitForTask(outer.inner, context)).state.outcome.status).toBe("aborted");
		expect((await status(harness, inner.owner)).status).not.toBe("terminal");
		expect((await status(harness, inner.inner)).status).not.toBe("terminal");
		await harness.abortTask(inner.owner, context);
		await harness.close(context);
	});

	it("decides idle after reopen from owner edges it has to load first", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-ownership-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		let opened = await openHarness(await openNodeSqliteStorage(path));
		const foreground = await ownedChild(opened.root, "fg");
		const deeper = await ownedChild((await opened.harness.conversation(foreground.child, context))!, "fg2");
		const background = await ownedChild(opened.root, "bg", { background: true });
		open("fg", "completed");
		open("fg2", "completed");
		// Both owners hold their outcomes while the work below them runs.
		await eventually(async () => (await status(opened.harness, foreground.owner)).status === "completing");
		await eventually(async () => (await status(opened.harness, deeper.owner)).status === "completing");
		await opened.harness.close(context);

		opened = await openHarness(await openNodeSqliteStorage(path));
		// Two levels below completed foreground owners, the inner tasks keep the root busy.
		expect(await settled(opened.root.waitForIdle(context))).toBe(false);
		expect(await settled(opened.harness.waitForIdle(context))).toBe(false);
		open("fg.inner", "completed");
		open("fg2.inner", "completed");
		// The background subtree does not count.
		await opened.root.waitForIdle(context);
		await opened.harness.waitForIdle(context);
		expect((await status(opened.harness, foreground.owner)).status).toBe("terminal");
		expect((await status(opened.harness, background.inner)).status).not.toBe("terminal");
		await opened.harness.abortTask(background.owner, context);
		await opened.harness.close(context);
	});

	for (const [label, abortRequested, state] of [
		[
			"a held failed owner",
			false,
			{ status: "completing", outcome: { status: "failed", error: { message: "crash" } } },
		],
		["an abort-marked owner", true, { status: "pending", checkpoint: { phase: "hold" } }],
	] as const) {
		it(`derives marks a crash left unapplied below ${label} at open`, async () => {
			const directory = await mkdtemp(join(tmpdir(), "nycode-durable-ownership-"));
			directories.add(directory);
			const path = join(directory, "session.sqlite");
			// Without a Harness, nothing derives marks: a cancelled owner with a live task below it.
			const session = createSession(await openNodeSqliteStorage(path));
			const tree = await session.commit(async (tx) => {
				const root = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const owner = await tx.createTask(
					Hold,
					{ name: "gone" },
					{ ownership: { kind: "conversation" }, conversationId: root.id },
				);
				const child = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
				return {
					owner,
					inner: await tx.createTask(
						Hold,
						{ name: "orphan" },
						{ ownership: { kind: "conversation" }, conversationId: child.id },
					),
				};
			}, context);
			await session.commit(async (tx) => {
				const record = (await tx.task(tree.owner))!;
				(tx as unknown as { setTask(value: unknown): void }).setTask({ ...record, abortRequested, state });
			}, context);
			await session.close(context);

			const { harness } = await openHarness(await openNodeSqliteStorage(path));
			expect((await harness.waitForTask(tree.inner, context)).state.outcome.status).toBe("aborted");
			// The owner finishes only after the work below it.
			const outcome = (await harness.waitForTask(tree.owner, context)).state.outcome.status;
			expect(outcome).toBe(abortRequested ? "aborted" : "failed");
			await harness.close(context);
		});
	}

	it("withdraws an input queued below a held failed owner after its cascade", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner", { slowInner: true });
		const child = (await harness.conversation(tree.child, context))!;
		// The inner task stands in for the child's run, which stays busy after the cascade.
		await busy(child, tree.inner);
		open("owner", "failed");
		await eventually(async () => (await harness.getTask(tree.inner, context))!.abortRequested);
		const late = await child.submit({ type: "input", content: "late" }, context);
		expect(await late.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		open("abort.owner.inner", "completed");
		await harness.waitForTask(tree.owner, context);
		await harness.close(context);
	});

	it("marks work admitted after reopen below a cancelled owner whose edge was not loaded", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-ownership-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		let opened = await openHarness(await openNodeSqliteStorage(path));
		const tree = await ownedChild(opened.root, "owner", { slowOwner: true });
		open("owner.inner", "completed");
		await opened.harness.waitForTask(tree.inner, context);
		// The owner stays live and cancelled in its slow abort handler.
		await opened.harness.abortTask(tree.owner, context);
		await opened.harness.close(context);

		// The child is empty at open, so nothing loads its edge until new work arrives.
		opened = await openHarness(await openNodeSqliteStorage(path));
		const child = (await opened.harness.conversation(tree.child, context))!;
		const late = await child.commit(
			(tx) => tx.createTask(Hold, { name: "late" }, { ownership: { kind: "conversation" } }),
			context,
		);
		expect((await opened.harness.waitForTask(late, context)).state.outcome.status).toBe("aborted");
		open("abort.owner", "completed");
		expect((await opened.harness.waitForTask(tree.owner, context)).state.outcome.status).toBe("aborted");
		await opened.harness.close(context);
	});

	it("cascades from an owner the scheduler orphans", async () => {
		const { harness, root } = await openHarness();
		const { owner, inner } = await root.commit(async (tx) => {
			const owner = await tx.createTask(
				Unregistered,
				{ name: "unregistered" },
				{ ownership: { kind: "conversation" } },
			);
			const child = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
			return {
				owner,
				inner: await tx.createTask(
					Hold,
					{ name: "below" },
					{ ownership: { kind: "conversation" }, conversationId: child.id },
				),
			};
		}, context);
		expect(await harness.abortTask(owner, context)).toBe("marked");
		expect((await harness.waitForTask(owner, context)).state.outcome).toEqual({
			status: "orphaned",
			reason: "missing_task",
		});
		expect((await harness.waitForTask(inner, context)).state.outcome.status).toBe("aborted");
		await harness.close(context);
	});

	it("cancels only the caller's wait, never the shared work", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner");
		const waiting = new AbortController();
		const idle = root.waitForIdle({ ...context, abortSignal: waiting.signal });
		waiting.abort(new Error("stop waiting"));
		await expect(idle).rejects.toThrow("stop waiting");
		expect((await status(harness, tree.inner)).status).not.toBe("terminal");

		// Cancelling an abort after its commit leaves the marks in place.
		const slow = await ownedChild(root, "slow");
		await root.commit(async (tx) => {
			const record = (await tx.task(slow.owner))!;
			(tx as unknown as { setTask(value: unknown): void }).setTask({
				...record,
				input: { name: "slow", slowAbort: true },
			});
		}, context);
		const aborting = new AbortController();
		const abort = root.abort({ ...context, abortSignal: aborting.signal });
		await eventually(async () => (await harness.getTask(slow.owner, context))!.abortRequested);
		aborting.abort(new Error("stop aborting"));
		await expect(abort).rejects.toThrow("stop aborting");
		open("abort.slow", "completed");
		for (const id of [tree.owner, tree.inner, slow.owner, slow.inner]) {
			expect((await harness.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		}
		await harness.close(context);
	});

	it("aborts a waiting child whose awaited task completes in the commit that marks its owner", async () => {
		const { harness, root } = await openHarness();
		const { owner, dependency, blocked } = await root.commit(async (tx) => {
			const owner = await tx.createTask(Hold, { name: "owner" }, { ownership: { kind: "conversation" } });
			const child = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
			const dependency = await tx.createTask(Hold, { name: "dependency" }, { ownership: { kind: "conversation" } });
			const blocked = await tx.createTask(
				Waiter,
				{ on: [dependency] },
				{ ownership: { kind: "conversation" }, conversationId: child.id },
			);
			return { owner, dependency, blocked };
		}, context);
		await eventually(async () => runs.get("dependency") === 1 && runs.get("owner") === 1);
		await eventually(async () => (await status(harness, blocked)).status === "waiting");
		// One commit completes the dependency and marks the owner.
		await root.commit(async (tx) => {
			const setTask = (value: unknown) => (tx as unknown as { setTask(value: unknown): void }).setTask(value);
			const completedDependency = (await tx.task(dependency))!;
			const marked = (await tx.task(owner))!;
			setTask({
				...completedDependency,
				state: { status: "terminal", outcome: { status: "completed", result: null } },
			});
			setTask({ ...marked, abortRequested: true });
		}, context);
		expect((await harness.waitForTask(blocked, context)).state.outcome.status).toBe("aborted");
		await harness.close(context);
	});

	it("applies marks found through an edge loaded after reopen once a failed cascade commit is reopened", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-ownership-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		let opened = await openHarness(await openNodeSqliteStorage(path));
		const tree = await ownedChild(opened.root, "owner", { slowOwner: true });
		open("owner.inner", "completed");
		await opened.harness.waitForTask(tree.inner, context);
		await opened.harness.abortTask(tree.owner, context);
		await opened.harness.close(context);

		const storage: Storage = await openNodeSqliteStorage(path);
		let rejectMark: TaskId | undefined;
		const commit = storage.commit.bind(storage);
		// The batch that marks `rejectMark` is refused.
		storage.commit = (batches, receive, ctx) =>
			refusingAt(
				commit,
				batches,
				receive,
				ctx,
				(writes) => {
					const marks = writes.some(
						(write) => write.type === "task" && write.value.id === rejectMark && write.value.abortRequested,
					);
					if (marks) rejectMark = undefined;
					return marks;
				},
				new Error("disk gone"),
			);
		opened = await openHarness(storage);
		const child = (await opened.harness.conversation(tree.child, context))!;
		const late = await child.commit(async (tx) => {
			const id = await tx.createTask(Hold, { name: "late" }, { ownership: { kind: "conversation" } });
			rejectMark = id;
			return id;
		}, context);
		// The failed cascade commit fails the Harness. `closed` settles once its invocations have ended, and the owner's
		// abort handler ignores its signal: let it return.
		open("abort.owner", "completed");
		expect(await opened.harness.closed).toMatchObject({ kind: "failed" });
		await opened.harness.close(context);
		// Reopening derives the mark again.
		opened = await openHarness(await openNodeSqliteStorage(path));
		expect((await opened.harness.waitForTask(late, context)).state.outcome.status).toBe("aborted");
		await opened.harness.close(context);
	});

	it("fails the Harness on a failed cascade commit, and reopening applies the cascade", async () => {
		const failure = new Error("disk gone");
		let failMark: TaskId | undefined;
		class Failing extends ControlledStorage {
			override commit(
				batches: Parameters<MemoryStorage["commit"]>[0],
				receive: Parameters<MemoryStorage["commit"]>[1],
				ctx: Parameters<MemoryStorage["commit"]>[2],
			) {
				const refuses = (writes: readonly StorageWrite[]): boolean => {
					const marks = writes.some(
						(write) => write.type === "task" && write.value.id === failMark && write.value.abortRequested,
					);
					if (marks) failMark = undefined;
					return marks;
				};
				return refusingAt((...args) => super.commit(...args), batches, receive, ctx, refuses, failure);
			}
		}
		const storage = new Failing();
		const { harness, root, reports } = await openHarness(storage);
		const tree = await ownedChild(root, "owner");
		failMark = tree.inner;
		open("owner", "failed");
		expect(await harness.closed).toEqual({ kind: "failed", error: failure });
		expect(reports).toEqual([failure]);
		await harness.close(context);
		const reopened = await openHarness(storage.reopen());
		expect((await reopened.harness.waitForTask(tree.inner, context)).state.outcome.status).toBe("aborted");
		await reopened.harness.close(context);
	});
});
