// Ownership: owners holding live work, chains, traversal.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskId } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { context } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import { directories, Hold, open, openHarness, ownedChild, Spawner, status } from "./ownership-test-support.ts";

describe("ownership", () => {
	it("keeps a conversation busy while its owned foreground subtree has live work, holding the completed owner", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "owner");
		open("owner", "completed");
		await eventually(async () => (await status(harness, tree.owner)).status === "completing");
		const idle = root.waitForIdle(context);
		expect(await settled(idle)).toBe(false);
		expect(await settled(harness.waitForIdle(context))).toBe(false);
		open("owner.inner", "completed");
		await idle;
		await harness.waitForIdle(context);
		expect((await status(harness, tree.owner)).outcome?.status).toBe("completed");
		await harness.close(context);
	});

	it("holds an owner for work in a conversation its ended child task owns", async () => {
		const { harness, root } = await openHarness();
		const { owner, child, conversation } = await root.commit(async (tx) => {
			const owner = await tx.createTask(Hold, { name: "owner" }, { ownership: { kind: "conversation" } });
			const child = await tx.createTask(Hold, { name: "child" }, { ownership: { kind: "task", taskId: owner } });
			const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: child } });
			return { owner, child, conversation: conversation.id };
		}, context);
		open("child", "completed");
		expect((await harness.waitForTask(child, context)).state.outcome.status).toBe("completed");
		// The ended child's conversation still belongs to the owner above it.
		const handle = (await harness.conversation(conversation, context))!;
		await handle.commit(
			(tx) => tx.createTask(Hold, { name: "late" }, { ownership: { kind: "conversation" } }),
			context,
		);
		open("owner", "completed");
		await eventually(async () => (await status(harness, owner)).status === "completing");
		open("late", "completed");
		expect((await harness.waitForTask(owner, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	it("cascades through ended tasks into an owned background subtree when aborting across background", async () => {
		const { harness, root } = await openHarness();
		// root conversation -> A -> B -> conversation -> background C -> D
		const tree = await root.commit(async (tx) => {
			const a = await tx.createTask(Hold, { name: "a" }, { ownership: { kind: "conversation" } });
			const b = await tx.createTask(Hold, { name: "b" }, { ownership: { kind: "task", taskId: a } });
			const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: b } });
			const c = await tx.createTask(
				Hold,
				{ name: "c" },
				{ ownership: { kind: "conversation" }, conversationId: conversation.id, background: true },
			);
			const d = await tx.createTask(Hold, { name: "d" }, { ownership: { kind: "task", taskId: c } });
			return { a, b, c, d };
		}, context);
		open("b", "completed");
		open("a", "completed");
		expect((await harness.waitForTask(tree.a, context)).state.outcome.status).toBe("completed");
		await root.abort(context, { background: true });
		for (const id of [tree.c, tree.d]) {
			expect((await harness.waitForTask(id, context)).state.outcome.status).toBe("aborted");
		}
		await harness.close(context);
	});

	it("keeps ownership queries off finished subtrees", async () => {
		const { harness, root } = await openHarness();
		// Ended chains under a live owner, each ending in an empty owned conversation.
		const owner = await root.commit(
			(tx) => tx.createTask(Hold, { name: "owner" }, { ownership: { kind: "conversation" } }),
			context,
		);
		const chains = 50;
		const tasks: TaskId[] = [];
		for (let n = 0; n < chains; n++) {
			const ids = await root.commit(async (tx) => {
				const first = await tx.createTask(
					Hold,
					{ name: `c${n}.0` },
					{ ownership: { kind: "task", taskId: owner } },
				);
				const second = await tx.createTask(
					Hold,
					{ name: `c${n}.1` },
					{ ownership: { kind: "task", taskId: first } },
				);
				await tx.createConversation({ ownership: { kind: "task", taskId: second } });
				return [first, second];
			}, context);
			tasks.push(...ids);
		}
		for (let n = 0; n < chains; n++) {
			open(`c${n}.1`, "completed");
			open(`c${n}.0`, "completed");
		}
		for (const id of tasks) await harness.waitForTask(id, context);
		// Set iterations while the owner settles, a measure of the walks down: one through every ended task iterates
		// hundreds of entries; one over live work alone, none below the owner.
		const values = Set.prototype.values;
		const iterator = Set.prototype[Symbol.iterator];
		let entries = 0;
		function* counted(this: Set<unknown>) {
			for (const value of values.call(this)) {
				entries++;
				yield value;
			}
		}
		Set.prototype[Symbol.iterator] = counted as unknown as typeof iterator;
		try {
			open("owner", "completed");
			expect((await harness.waitForTask(owner, context)).state.outcome.status).toBe("completed");
		} finally {
			Set.prototype[Symbol.iterator] = iterator;
		}
		expect(entries).toBeLessThan(chains);
		await harness.close(context);
	});

	it("tracks ownership chains deeper than the call stack", async () => {
		const { harness, root } = await openHarness();
		// 20,000 tasks, each owning the next, created in one commit above a live leaf; they end top-down and hold.
		const depth = 20_000;
		const { top, leaf } = await root.commit(async (tx) => {
			const top = await tx.createTask(Hold, { name: "top" }, { ownership: { kind: "conversation" } });
			let owner = top;
			for (let n = 0; n < depth; n++) {
				owner = await tx.createTask(Hold, { name: `link${n}` }, { ownership: { kind: "task", taskId: owner } });
			}
			const leaf = await tx.createTask(Hold, { name: "leaf" }, { ownership: { kind: "task", taskId: owner } });
			return { top, leaf };
		}, context);
		for (let n = 0; n < depth; n++) open(`link${n}`, "completed");
		open("top", "completed");
		await eventually(async () => (await status(harness, top)).status === "completing");
		open("leaf", "completed");
		expect((await harness.waitForTask(leaf, context)).state.outcome.status).toBe("completed");
		expect((await harness.waitForTask(top, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	it("holds an owner for work a commit creates below ended tasks loaded from storage", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-ownership-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		let opened = await openHarness(await openNodeSqliteStorage(path));
		// Live P owns B, which owns A, which owns the empty conversation C; B and A end.
		const tree = await opened.root.commit(async (tx) => {
			const p = await tx.createTask(Hold, { name: "p" }, { ownership: { kind: "conversation" } });
			const b = await tx.createTask(Hold, { name: "b" }, { ownership: { kind: "task", taskId: p } });
			const a = await tx.createTask(Hold, { name: "a" }, { ownership: { kind: "task", taskId: b } });
			const c = await tx.createConversation({ ownership: { kind: "task", taskId: a } });
			return { p, a, b, c: c.id };
		}, context);
		open("a", "completed");
		open("b", "completed");
		await opened.harness.waitForTask(tree.a, context);
		await opened.harness.waitForTask(tree.b, context);
		await opened.harness.close(context);
		// After reopen, B and A are known only once a chain load reads them.
		opened = await openHarness(await openNodeSqliteStorage(path));
		const c = (await opened.harness.conversation(tree.c, context))!;
		const d = await c.commit(
			(tx) => tx.createTask(Hold, { name: "d" }, { ownership: { kind: "conversation" } }),
			context,
		);
		open("p", "completed");
		await eventually(async () => (await status(opened.harness, tree.p)).status === "completing");
		open("d", "completed");
		expect((await opened.harness.waitForTask(d, context)).state.outcome.status).toBe("completed");
		expect((await opened.harness.waitForTask(tree.p, context)).state.outcome.status).toBe("completed");
		await opened.harness.close(context);
	});

	it("holds an owner for work created later below ended tasks, without a reopen", async () => {
		const { harness, root } = await openHarness();
		// Live P owns B, which owns A, which owns the empty conversation C; B and A end, C stays.
		const tree = await root.commit(async (tx) => {
			const p = await tx.createTask(Hold, { name: "p" }, { ownership: { kind: "conversation" } });
			const b = await tx.createTask(Hold, { name: "b" }, { ownership: { kind: "task", taskId: p } });
			const a = await tx.createTask(Hold, { name: "a" }, { ownership: { kind: "task", taskId: b } });
			const c = await tx.createConversation({ ownership: { kind: "task", taskId: a } });
			return { p, a, b, c: c.id };
		}, context);
		open("a", "completed");
		open("b", "completed");
		await harness.waitForTask(tree.b, context);
		const c = (await harness.conversation(tree.c, context))!;
		const d = await c.commit(
			(tx) => tx.createTask(Hold, { name: "d" }, { ownership: { kind: "conversation" } }),
			context,
		);
		open("p", "completed");
		await eventually(async () => (await status(harness, tree.p)).status === "completing");
		open("d", "completed");
		expect((await harness.waitForTask(d, context)).state.outcome.status).toBe("completed");
		expect((await harness.waitForTask(tree.p, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	// Live P owns `depth` ended tasks in a chain, the last owning conversation C, empty when they ended. Work started in C
	// later is still P's: every case below must reach it through the ended tasks.
	async function endedBridge(depth: number) {
		const { harness, root } = await openHarness();
		const tree = await root.commit(async (tx) => {
			const p = await tx.createTask(Hold, { name: "p", slowAbort: true }, { ownership: { kind: "conversation" } });
			const links: TaskId[] = [];
			let owner = p;
			for (let n = 0; n < depth; n++) {
				owner = await tx.createTask(Hold, { name: `link${n}` }, { ownership: { kind: "task", taskId: owner } });
				links.push(owner);
			}
			const c = await tx.createConversation({ ownership: { kind: "task", taskId: owner } });
			return { p, links, c: c.id };
		}, context);
		for (let n = depth - 1; n >= 0; n--) open(`link${n}`, "completed");
		for (const id of tree.links) await harness.waitForTask(id, context);
		const c = (await harness.conversation(tree.c, context))!;
		const create = (name: string) =>
			c.commit((tx) => tx.createTask(Hold, { name }, { ownership: { kind: "conversation" } }), context);
		return { harness, root, p: tree.p, create };
	}

	for (const depth of [2, 5]) {
		it(`aborts work below ${depth} ended tasks with their live owner, which waits for it`, async () => {
			const { harness, p, create } = await endedBridge(depth);
			const d = await create("d");
			await harness.abortTask(p, context);
			expect((await harness.waitForTask(d, context)).state.outcome.status).toBe("aborted");
			// P's abort handler ran only after D ended.
			open("abort.p", "completed");
			expect((await harness.waitForTask(p, context)).state.outcome.status).toBe("aborted");
			await harness.close(context);
		});

		it(`keeps the root busy and aborts with it work below ${depth} ended tasks`, async () => {
			const { harness, root, p, create } = await endedBridge(depth);
			open("p", "completed");
			await harness.waitForTask(p, context);
			// P has ended: D and D2 hang below ended tasks only, and are still the root conversation's work.
			const d = await create("d");
			const d2 = await create("d2");
			expect(await settled(root.waitForIdle(context))).toBe(false);
			expect(await settled(harness.waitForIdle(context))).toBe(false);
			await root.abort(context);
			for (const id of [d, d2])
				expect((await harness.waitForTask(id, context)).state.outcome.status).toBe("aborted");
			await harness.close(context);
		});
	}

	it("reaches work below ended tasks across two owned conversations", async () => {
		const { harness, root } = await openHarness();
		// Live P -> ended B -> conversation C -> ended X -> ended A -> conversation C2; work starts in C2 later. X owns no
		// conversation, only the task A, so only owning a known task keeps it.
		const tree = await root.commit(async (tx) => {
			const p = await tx.createTask(Hold, { name: "p" }, { ownership: { kind: "conversation" } });
			const b = await tx.createTask(Hold, { name: "b" }, { ownership: { kind: "task", taskId: p } });
			const c = await tx.createConversation({ ownership: { kind: "task", taskId: b } });
			const x = await tx.createTask(
				Hold,
				{ name: "x" },
				{ ownership: { kind: "conversation" }, conversationId: c.id },
			);
			const a = await tx.createTask(Hold, { name: "a" }, { ownership: { kind: "task", taskId: x } });
			const c2 = await tx.createConversation({ ownership: { kind: "task", taskId: a } });
			return { p, b, x, c2: c2.id };
		}, context);
		open("a", "completed");
		open("x", "completed");
		open("b", "completed");
		await harness.waitForTask(tree.b, context);
		const c2 = (await harness.conversation(tree.c2, context))!;
		const d = await c2.commit(
			(tx) => tx.createTask(Hold, { name: "d" }, { ownership: { kind: "conversation" } }),
			context,
		);
		open("p", "completed");
		await eventually(async () => (await status(harness, tree.p)).status === "completing");
		expect(await settled(root.waitForIdle(context))).toBe(false);
		await root.abort(context);
		expect((await harness.waitForTask(d, context)).state.outcome.status).toBe("aborted");
		expect((await harness.waitForTask(tree.p, context)).state.outcome.status).toBe("completed");
		await harness.close(context);
	});

	for (const ending of ["completes", "is aborted"] as const) {
		it(`frees an owner that ${ending} once the last work below ended tasks ends after a background task there`, async () => {
			const { harness, root } = await openHarness();
			// Live P owns B, which owns A, which owns conversation C with background Z and, later, foreground D.
			const tree = await root.commit(async (tx) => {
				const p = await tx.createTask(Hold, { name: "p" }, { ownership: { kind: "conversation" } });
				const b = await tx.createTask(Hold, { name: "b" }, { ownership: { kind: "task", taskId: p } });
				const a = await tx.createTask(Hold, { name: "a" }, { ownership: { kind: "task", taskId: b } });
				const c = await tx.createConversation({ ownership: { kind: "task", taskId: a } });
				const z = await tx.createTask(
					Hold,
					{ name: "z" },
					{ ownership: { kind: "conversation" }, conversationId: c.id, background: true },
				);
				return { p, a, b, c: c.id, z };
			}, context);
			open("a", "completed");
			open("b", "completed");
			await harness.waitForTask(tree.b, context);
			const c = (await harness.conversation(tree.c, context))!;
			const d = await c.commit(
				(tx) => tx.createTask(Hold, { name: "d", slowAbort: true }, { ownership: { kind: "conversation" } }),
				context,
			);
			if (ending === "completes") {
				open("p", "completed");
				await eventually(async () => (await status(harness, tree.p)).status === "completing");
			} else {
				// P waits for D's abort before its own abort handler runs.
				await harness.abortTask(tree.p, context);
				await eventually(async () => (await harness.getTask(d, context))!.abortRequested);
			}
			// Z ends first, D last.
			open("z", "completed");
			await harness.waitForTask(tree.z, context);
			if (ending === "completes") open("d", "completed");
			else open("abort.d", "completed");
			await harness.waitForTask(d, context);
			const expected = ending === "completes" ? "completed" : "aborted";
			expect((await harness.waitForTask(tree.p, context)).state.outcome.status).toBe(expected);
			await harness.close(context);
		});
	}

	it("finalizes many held siblings that end together in one pass", async () => {
		const { harness, root } = await openHarness();
		// Top holds 1000 held children, each holding one live leaf; the leaves end in one commit.
		const count = 1000;
		const { top, leaves } = await root.commit(async (tx) => {
			const top = await tx.createTask(Hold, { name: "top" }, { ownership: { kind: "conversation" } });
			const siblings: TaskId[] = [];
			for (let n = 0; n < count; n++) {
				siblings.push(await tx.createTask(Hold, { name: `s${n}` }, { ownership: { kind: "task", taskId: top } }));
			}
			// Leaves in reverse sibling order: the last sibling is freed first, so a holder checked after each freed sibling
			// would scan the siblings already finalized each time.
			const leaves: TaskId[] = [];
			for (let n = count - 1; n >= 0; n--) {
				const owner = siblings[n]!;
				leaves.push(await tx.createTask(Hold, { name: `l${n}` }, { ownership: { kind: "task", taskId: owner } }));
			}
			return { top, leaves };
		}, context);
		for (let n = 0; n < count; n++) open(`s${n}`, "completed");
		open("top", "completed");
		await eventually(async () => (await status(harness, top)).status === "completing");
		await root.commit(async (tx) => {
			// Reads before the first write. Ended last to first, so a holder checked after each sibling would scan the ones
			// already finalized every time.
			const records = [];
			for (const id of leaves) records.push((await tx.task(id))!);
			for (const record of records) {
				(tx as unknown as { setTask(value: unknown): void }).setTask({
					...record,
					state: { status: "terminal", outcome: { status: "completed", result: null } },
				});
			}
		}, context);
		// Set entries iterated while it all finalizes: one pass is linear, a recheck per sibling quadratic (~500,000).
		const iterator = Set.prototype[Symbol.iterator];
		const values = Set.prototype.values;
		let entries = 0;
		function* counted(this: Set<unknown>) {
			for (const value of values.call(this)) {
				entries++;
				yield value;
			}
		}
		Set.prototype[Symbol.iterator] = counted as unknown as typeof iterator;
		try {
			expect((await harness.waitForTask(top, context)).state.outcome.status).toBe("completed");
		} finally {
			Set.prototype[Symbol.iterator] = iterator;
		}
		expect(entries).toBeLessThan(count * 20);
		await harness.close(context);
	});

	// Pins the Transaction rule that a conversation cannot be created in the commit that ends its owner task.
	it("rejects a conversation created in the commit that ends its owner task", async () => {
		const { harness, root } = await openHarness();
		const spawner = await root.commit(
			(tx) => tx.createTask(Spawner, { name: "spawned" }, { ownership: { kind: "conversation" } }),
			context,
		);
		expect((await harness.waitForTask(spawner, context)).state.outcome).toEqual({
			status: "faulted",
			error: {
				message: expect.stringMatching(new RegExp(`^Conversation owner task ${spawner} is (completing|terminal)$`)),
			},
		});
		await harness.close(context);
	});

	it("stops idle traversal at a background owner", async () => {
		const { harness, root } = await openHarness();
		const tree = await ownedChild(root, "background", { background: true });
		await root.waitForIdle(context);
		await harness.waitForIdle(context);
		// The background child is its own scope.
		const child = (await harness.conversation(tree.child, context))!;
		expect(await settled(child.waitForIdle(context))).toBe(false);
		await child.abort(context);
		await harness.close(context);
	});
});
