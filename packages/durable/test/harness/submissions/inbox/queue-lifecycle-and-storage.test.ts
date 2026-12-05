// The inbox: withdrawals, failed runs, reopen, steers and follow-ups, repeated requests, stored bases.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import type { Op } from "@nycode/chord/delta";
import {
	defineTool,
	GenerationTask,
	InboxDoc,
	type InboxState,
	LiveDoc,
	MemoryStorage,
	UsageDoc,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { allEntries, chatSetup, openChat, waitFor } from "../../../support/chat-support.ts";
import { addHooks, addTool } from "../../../support/harness-support.ts";
import { context, documentChanges, documentValues } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import {
	answer,
	directories,
	gated,
	HOLD,
	holdTool,
	inbox,
	queuedNote,
	status,
	toolRunning,
	transcript,
} from "./inbox-test-support.ts";

describe("inbox", () => {
	it("withdraws a queued submission and removes its item", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const kept = await root.submit({ type: "write", entry: queuedNote("kept") }, context);
		const withdrawn = await root.submit({ type: "input", content: "f" }, context);
		expect(await withdrawn.abort(context)).toBe("aborted");
		expect(await withdrawn.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect(await inbox(harness, root)).toEqual([[kept.id, "write"]]);
		first.release();
		await input.wait(context);
		expect(await status(kept)).toMatchObject({ status: "done" });
		expect(setup.faux.state.callCount).toBe(1);
		await harness.close(context);
	});

	it("leaves queued items after a failed run until the next submission places them in order", async () => {
		const setup = chatSetup();
		const failing = gated(fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid request" }));
		setup.faux.setResponses([failing.step, answer("for f"), answer("for g")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await failing.reached;
		const f = await root.submit({ type: "input", content: "f" }, context);
		failing.release();
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "model_error" });
		await harness.waitForIdle(context);
		expect((await status(f)).status).toBe("queued");
		expect(await inbox(harness, root)).toEqual([[f.id, "followUp"]]);

		// Idle with a queued item: the new input queues behind it, and a final boundary places the older one first.
		const g = await root.submit({ type: "input", content: "g", whenBusy: "reject" }, context);
		await g.wait(context);
		expect(await status(f)).toMatchObject({ status: "done" });
		expect(transcript(await allEntries(root)).slice(-4)).toEqual([
			"nycode.user:f",
			"nycode.assistant:for f",
			"nycode.user:g",
			"nycode.assistant:for g",
		]);
		await harness.close(context);
	});

	it("keeps queued submissions across reopen and settles them afterwards", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-inbox-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("first again"), answer("f")]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		await opened.root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const f = (await opened.root.submit({ type: "input", content: "f" }, context)).id;
		await opened.harness.close(context);

		opened = await openChat(await openNodeSqliteStorage(path), setup);
		const settled = await (await opened.harness.submission(f, context))!.wait(context);
		expect(settled).toMatchObject({ status: "done" });
		expect(transcript(await allEntries(opened.root)).slice(-2)).toEqual(["nycode.user:f", "nycode.assistant:f"]);
		await opened.harness.close(context);
	});

	it("commits inbox changes as positional Chord operations and a base when empty", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("second")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const ops: Op[][] = [];
		harness.observeCommits({
			advance: (publication) => {
				for (const change of documentValues(publication)) {
					if (change.record.kind === "nycode.inbox" && change.ops.length > 0) ops.push([...change.ops]);
				}
			},
			end: () => {},
		});
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const w1 = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		const f1 = await root.submit({ type: "input", content: "f1" }, context);
		const w2 = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		const f2 = await root.submit({ type: "input", content: "f2" }, context);
		const w3 = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		expect(ops).toEqual([
			[["p", ["items"], 0, 0, [{ id: w1.id, mode: "write", entry: queuedNote("w") }]]],
			[["p", ["items"], 1, 0, [{ id: f1.id, mode: "followUp", content: "f1" }]]],
			[["p", ["items"], 2, 0, [{ id: w2.id, mode: "write", entry: queuedNote("w") }]]],
			[["p", ["items"], 3, 0, [{ id: f2.id, mode: "followUp", content: "f2" }]]],
			[["p", ["items"], 4, 0, [{ id: w3.id, mode: "write", entry: queuedNote("w") }]]],
		]);
		first.release();
		await input.wait(context);
		// Every write and the first follow-up leave; only f2 at index 3 remains. No retained value is carried.
		expect(ops[5]!.every((op) => op[0] === "p" && (op[4] as unknown[]).length === 0)).toBe(true);
		expect(ops[5]).toContainEqual(["p", ["items"], 4, 1, []]);
		expect(JSON.stringify(ops[5])).not.toContain("f2");
		await f2.wait(context);
		await harness.close(context);
	});

	it("settles a stale write at once while idle, and a queued one behind waiting items", async () => {
		const setup = chatSetup();
		const failing = gated(fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid request" }));
		setup.faux.setResponses([failing.step, answer("for f")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const old = await root.commit((tx) => tx.appendEntry(root.id, { kind: "note" }), context);
		await root.reset(undefined, context);
		const before = (await allEntries(root)).length;
		const idle = await root.submit({ type: "write", entry: { kind: "summary", head: old.id } }, context);
		expect(await idle.wait(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(await allEntries(root)).toHaveLength(before);

		// After a failed run, a follow-up waits; a stale write queues behind it and the boundary rejects it.
		const input = await root.submit({ type: "input", content: "a" }, context);
		await failing.reached;
		const f = await root.submit({ type: "input", content: "f" }, context);
		failing.release();
		await input.wait(context);
		await harness.waitForIdle(context);
		const queued = await root.submit({ type: "write", entry: { kind: "summary", head: old.id } }, context);
		expect(await queued.wait(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(await f.wait(context)).toMatchObject({ status: "done" });
		await harness.close(context);
	});

	it("keeps an onYield continuation across a queued plain write, with the run's original input", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("second")]);
		let yields = 0;
		addHooks(setup.registry, GenerationTask, {
			onYield: () => (yields++ === 0 ? { kind: "continue", continue: "more" } : undefined),
		});
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const write = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		first.release();
		await input.wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant:first",
			"note:w",
			"nycode.user:more",
			"nycode.assistant:second",
		]);
		expect(await status(input)).toMatchObject({ status: "done", answer: entries.at(-1)!.id });
		expect(await status(write)).toMatchObject({ status: "done" });
		await harness.close(context);
	});

	it("drops an onYield continuation for a queued reset", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		addHooks(setup.registry, GenerationTask, { onYield: () => ({ kind: "continue", continue: "more" }) });
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		await root.reset(undefined, context);
		first.release();
		await input.wait(context);
		await harness.waitForIdle(context);
		expect(await status(input)).toMatchObject({ status: "done" });
		expect(transcript(await allEntries(root))).toEqual(["nycode.user:a", "nycode.assistant:first", "nycode.reset"]);
		expect(setup.faux.state.callCount).toBe(1);
		await harness.close(context);
	});

	it("adds every steer to the run at the postTools boundary with steeringMode all", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate);
		setup.faux.setResponses([HOLD, answer("after tools"), answer("follow-up")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		setup.settings.steeringMode = "all";
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const s1 = await root.submit({ type: "input", content: "s1", whenBusy: "steer" }, context);
		const f = await root.submit({ type: "input", content: "f" }, context);
		const s2 = await root.submit({ type: "input", content: "s2", whenBusy: "steer" }, context);
		gate.resolve();
		await f.wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.user:s1",
			"nycode.user:s2",
			"nycode.assistant:after tools",
			"nycode.user:f",
			"nycode.assistant:follow-up",
		]);
		const answers = entries.filter((entry) => entry.kind === "nycode.assistant");
		for (const submission of [input, s1, s2]) {
			expect(await status(submission)).toMatchObject({ status: "done", answer: answers[1]!.id });
		}
		await harness.close(context);
	});

	it("queues an idle steer behind waiting items and places it with the first follow-up in ID order", async () => {
		const setup = chatSetup();
		const failing = gated(fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid request" }));
		setup.faux.setResponses([failing.step, answer("both")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await failing.reached;
		const f = await root.submit({ type: "input", content: "f" }, context);
		failing.release();
		await input.wait(context);
		await harness.waitForIdle(context);
		const steer = await root.submit({ type: "input", content: "s", whenBusy: "steer" }, context);
		const settled = await steer.wait(context);
		expect(await status(f)).toMatchObject({ status: "done", answer: settled.status === "done" && settled.answer });
		expect(transcript(await allEntries(root)).slice(-3)).toEqual([
			"nycode.user:f",
			"nycode.user:s",
			"nycode.assistant:both",
		]);
		await harness.close(context);
	});

	it("starts a queued follow-up after a terminating round", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate, { output: [], control: { terminate: true } });
		setup.faux.setResponses([HOLD, answer("follow-up")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const f = await root.submit({ type: "input", content: "f" }, context);
		gate.resolve();
		await f.wait(context);
		const calling = (await allEntries(root)).find((entry) => entry.kind === "nycode.assistant")!;
		expect(await status(input)).toMatchObject({ status: "done", answer: calling.id });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.user:f",
			"nycode.assistant:follow-up",
		]);
		await harness.close(context);
	});

	it("writes only the last handoff in call order and runs queued follow-ups after the continuing run", async () => {
		const setup = chatSetup();
		const firstGate = deferred();
		const secondGate = deferred();
		holdTool(setup, firstGate, { output: [], control: { handoff: "one" } });
		addTool(
			setup.registry,
			defineTool({
				name: "later",
				description: "Finishes first",
				parameters: obj({}),
				execute: async () => {
					await secondGate.promise;
					return { output: [], control: { handoff: "two" } };
				},
			}),
		);
		const round = fauxAssistantMessage(
			[fauxToolCall("hold", {}, { id: "c1" }), fauxToolCall("later", {}, { id: "c2" })],
			{ stopReason: "toolUse" },
		);
		setup.faux.setResponses([round, answer("after handoff"), answer("follow-up")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const f = await root.submit({ type: "input", content: "f" }, context);
		secondGate.resolve();
		await waitFor(async () => (await harness.snapshot(LiveDoc, root.id, context))?.tools?.[1]?.status === "done");
		firstGate.resolve();
		await f.wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.tool-result",
			"nycode.reset:two",
			"nycode.assistant:after handoff",
			"nycode.user:f",
			"nycode.assistant:follow-up",
		]);
		const answers = entries.filter((entry) => entry.kind === "nycode.assistant");
		expect(await status(input)).toMatchObject({ status: "done", answer: answers[1]!.id });
		await harness.close(context);
	});

	it("leaves the inbox alone when the run's task is aborted", async () => {
		const setup = chatSetup();
		const first = gated(answer("never"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const f = await root.submit({ type: "input", content: "f" }, context);
		const taskId = (await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId;
		await harness.abortTask(taskId, context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		await harness.waitForIdle(context);
		expect((await status(f)).status).toBe("queued");
		expect(await inbox(harness, root)).toEqual([[f.id, "followUp"]]);
		await harness.close(context);
	});

	it("returns a queued submission for its repeated request ID without a second item", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const queued = await root.submit({ type: "input", content: "f", requestId: "r" }, context);
		const again = await root.submit({ type: "input", content: "f", requestId: "r" }, context);
		expect(again.id).toBe(queued.id);
		expect(await inbox(harness, root)).toEqual([[queued.id, "followUp"]]);
		await harness.close(context);
	});

	it("withdraws a middle item with one positional removal", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const items = [];
		for (const text of ["x", "y", "z"]) items.push(await root.submit({ type: "input", content: text }, context));
		const ops: Op[][] = [];
		harness.observeCommits({
			advance: (publication) => {
				for (const change of documentValues(publication)) {
					if (change.record.kind === "nycode.inbox" && change.ops.length > 0) ops.push([...change.ops]);
				}
			},
			end: () => {},
		});
		await items[1]!.abort(context);
		expect(ops).toEqual([[["p", ["items"], 1, 1, []]]]);
		expect(await inbox(harness, root)).toEqual([
			[items[0]!.id, "followUp"],
			[items[2]!.id, "followUp"],
		]);
		await harness.close(context);
	});

	it("stores the inbox as a base exactly when it becomes empty", async () => {
		const written: { kind: "base" | "delta"; empty: boolean }[] = [];
		let inboxId: number | undefined;
		class RecordingStorage extends MemoryStorage {
			override async commit(
				batches: Parameters<MemoryStorage["commit"]>[0],
				receive: Parameters<MemoryStorage["commit"]>[1],
				callContext: Parameters<MemoryStorage["commit"]>[2],
			) {
				for (const write of batches.flat()) {
					if (write.type !== "document.change" || write.id !== inboxId) continue;
					const content = write.content;
					const empty = content.kind === "base" && (content.value as InboxState).items.length === 0;
					written.push({ kind: content.kind, empty });
				}
				return super.commit(batches, receive, callContext);
			}
		}
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("second")]);
		const { harness, root } = await openChat(new RecordingStorage(), setup);
		harness.observeCommits({
			advance: (publication) => {
				for (const change of documentChanges(publication))
					if (change.record.kind === "nycode.inbox") inboxId = change.record.id;
			},
			end: () => {},
		});
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		await root.submit({ type: "input", content: "f1" }, context);
		const f2 = await root.submit({ type: "input", content: "f2" }, context);
		first.release();
		await input.wait(context);
		await f2.wait(context);
		// The inbox ID is learned from the f1 push; later writes: the f2 push, removing f1, and emptying the inbox.
		expect(written).toEqual([
			{ kind: "delta", empty: false },
			{ kind: "delta", empty: false },
			{ kind: "base", empty: true },
		]);
		await harness.close(context);
	});

	it("keeps a complete inbox base exactly while it is empty, and a usage base on every change", () => {
		const info = { deltasSinceBase: 1000 } as never;
		const item = { id: 1 as never, mode: "followUp", content: "x" } as const;
		expect(InboxDoc.definition.checkpointWhen!({ items: [] }, [], info)).toBe(true);
		expect(InboxDoc.definition.checkpointWhen!({ items: [item] }, [], info)).toBe(false);
		expect(UsageDoc.definition.checkpointWhen!({ models: {}, tools: {} }, [], info)).toBe(true);
	});
});
