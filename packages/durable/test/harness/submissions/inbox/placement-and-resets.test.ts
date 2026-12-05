// The inbox: placing queued submissions at boundaries, resets, stale head writes, handoffs.

import { defineTool, GenerationTask, LiveDoc, MemoryStorage, ResetEntry } from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { allEntries, chatSetup, openChat, textOf } from "../../../support/chat-support.ts";
import { addHooks, addTool } from "../../../support/harness-support.ts";
import { ControlledStorage, context, flush } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import {
	answer,
	gated,
	HOLD,
	holdTool,
	inbox,
	queuedNote,
	recordRequest,
	status,
	toolRunning,
	transcript,
} from "./inbox-test-support.ts";

describe("inbox", () => {
	it("queues busy submissions and places writes before user items at the final boundary, one follow-up per run", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("second"), answer("third")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const f1 = await root.submit({ type: "input", content: "f1" }, context);
		const write = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		const f2 = await root.submit({ type: "input", content: "f2", whenBusy: "followUp" }, context);
		for (const submission of [f1, write, f2]) expect((await status(submission)).status).toBe("queued");
		expect(await inbox(harness, root)).toEqual([
			[f1.id, "followUp"],
			[write.id, "write"],
			[f2.id, "followUp"],
		]);
		expect(transcript(await allEntries(root))).toEqual(["nycode.user:a"]);

		first.release();
		await f2.wait(context);
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant:first",
			"note:w",
			"nycode.user:f1",
			"nycode.assistant:second",
			"nycode.user:f2",
			"nycode.assistant:third",
		]);
		const answers = (await allEntries(root)).filter((entry) => entry.kind === "nycode.assistant");
		expect(await status(input)).toMatchObject({ status: "done", answer: answers[0]!.id });
		expect(await status(write)).toMatchObject({ status: "done" });
		expect(await status(f1)).toMatchObject({ status: "done", answer: answers[1]!.id });
		expect(await status(f2)).toMatchObject({ status: "done", answer: answers[2]!.id });
		expect(await inbox(harness, root)).toEqual([]);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("places every follow-up in one successor run with followUpMode all", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("both")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		setup.settings.followUpMode = "all";
		await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const f1 = await root.submit({ type: "input", content: "f1" }, context);
		const f2 = await root.submit({ type: "input", content: "f2" }, context);
		first.release();
		const settled = await f2.wait(context);
		expect(await status(f1)).toEqual({ ...settled, id: f1.id, entry: expect.any(Number) });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant:first",
			"nycode.user:f1",
			"nycode.user:f2",
			"nycode.assistant:both",
		]);
		expect(setup.faux.state.callCount).toBe(2);
		await harness.close(context);
	});

	it("reads queue modes when the final boundary's commit runs on the Session line", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("both")]);
		const yielded = deferred();
		addHooks(setup.registry, GenerationTask, { onYield: () => void yielded.resolve() });
		const storage = new ControlledStorage();
		const { harness, root } = await openChat(storage, setup);
		await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const f1 = await root.submit({ type: "input", content: "f1" }, context);
		const f2 = await root.submit({ type: "input", content: "f2" }, context);
		// Occupy the line with a commit whose callback waits, let the answer queue its boundary commit behind it, then
		// change the mode.
		const entered = deferred();
		const release = deferred();
		const occupying = root.commit(async () => {
			entered.resolve();
			await release.promise;
		}, context);
		await entered.promise;
		first.release();
		await yielded.promise;
		await flush();
		setup.settings.followUpMode = "all";
		release.resolve();
		await occupying;
		const settled = await f2.wait(context);
		expect(await status(f1)).toEqual({ ...settled, id: f1.id, entry: expect.any(Number) });
		expect(setup.faux.state.callCount).toBe(2);
		await harness.close(context);
	});

	it("adds steers to the run at the postTools boundary and holds follow-ups for the final boundary", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate);
		setup.faux.setResponses([HOLD, answer("after tools"), answer("follow-up")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const steer = await root.submit({ type: "input", content: "s", whenBusy: "steer" }, context);
		const followUp = await root.submit({ type: "input", content: "f" }, context);
		gate.resolve();
		await followUp.wait(context);
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.user:s",
			"nycode.assistant:after tools",
			"nycode.user:f",
			"nycode.assistant:follow-up",
		]);
		const answers = (await allEntries(root)).filter((entry) => entry.kind === "nycode.assistant");
		expect(await status(input)).toMatchObject({ status: "done", answer: answers[1]!.id });
		expect(await status(steer)).toMatchObject({ status: "done", answer: answers[1]!.id });
		expect(await status(followUp)).toMatchObject({ status: "done", answer: answers[2]!.id });
		await harness.close(context);
	});

	it("ends the run at a queued reset after tools and runs earlier follow-ups in the new context", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate);
		const requests: string[][] = [];
		setup.faux.setResponses([HOLD, recordRequest(requests, "fresh")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const followUp = await root.submit({ type: "input", content: "f" }, context);
		await root.reset(undefined, context);
		gate.resolve();
		await followUp.wait(context);
		expect(await status(input)).toMatchObject({ status: "unanswered", reason: "reset" });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset",
			"nycode.user:f",
			"nycode.assistant:fresh",
		]);
		const reset = (await allEntries(root)).find((entry) => ResetEntry.is(entry))!;
		expect(reset.head).toBe(reset.id);
		// The follow-up's request starts at the reset: the complete system baseline after the cut leads the follow-up.
		expect(requests).toEqual([["system:", "user:f"]]);
		expect(setup.faux.state.callCount).toBe(2);
		await harness.close(context);
	});

	it("places a queued reset after the answer at the final boundary", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		await root.reset("handoff", context);
		first.release();
		await input.wait(context);
		await harness.waitForIdle(context);
		expect(await status(input)).toMatchObject({ status: "done" });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant:first",
			"nycode.reset:handoff",
		]);
		expect((await root.context(context)).messages).toEqual([
			{ role: "user", content: "handoff", timestamp: expect.any(Number) },
		]);
		await harness.close(context);
	});

	it("resets an idle conversation at once, with or without handoff text", async () => {
		const setup = chatSetup();
		setup.now = () => 7;
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await root.commit((tx) => tx.appendEntry(root.id, { kind: "note" }), context);
		await root.reset(undefined, context);
		let view = await root.context(context);
		expect(view.head?.kind).toBe("nycode.reset");
		expect(view.head?.model).toBeUndefined();
		expect(view.messages).toEqual([]);
		await root.reset("carry on", context);
		view = await root.context(context);
		expect(view.head?.head).toBe(view.head?.id);
		expect(view.messages).toEqual([{ role: "user", content: "carry on", timestamp: 7 }]);
		await harness.close(context);
	});

	it("makes a queued head write stale when it targets an entry before the active range", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step, answer("second")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const old = await root.commit((tx) => tx.appendEntry(root.id, { kind: "note" }), context);
		await root.reset(undefined, context);
		const reset = (await root.context(context)).head!;
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const stale = await root.submit({ type: "write", entry: { kind: "summary", head: old.id } }, context);
		const fresh = await root.submit({ type: "write", entry: { kind: "summary", head: reset.id } }, context);
		first.release();
		await input.wait(context);
		expect(await status(stale)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(await status(fresh)).toMatchObject({ status: "done" });
		expect(await inbox(harness, root)).toEqual([]);

		// The fresh summary's marker starts the range at the reset: a target inside the range is not stale, even when
		// it is older than the marker itself. A reset placed earlier in the same boundary makes it stale.
		const inside = (await allEntries(root)).find((entry) => entry.kind === "nycode.user")!;
		const second = await root.submit({ type: "input", content: "b" }, context);
		const kept = await root.submit({ type: "write", entry: { kind: "summary", head: inside.id } }, context);
		await second.wait(context);
		expect(await status(kept)).toMatchObject({ status: "done" });
		await harness.close(context);
	});

	it("makes a head write stale behind a reset placed earlier in the same boundary", async () => {
		const setup = chatSetup();
		const first = gated(answer("first"));
		setup.faux.setResponses([first.step]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await first.reached;
		const target = (await allEntries(root))[0]!;
		await root.reset(undefined, context);
		const summary = await root.submit({ type: "write", entry: { kind: "summary", head: target.id } }, context);
		first.release();
		await input.wait(context);
		expect(await status(summary)).toMatchObject({ status: "unanswered", reason: "stale" });
		await harness.close(context);
	});

	it("continues the run in a new context when a tool requests a handoff", async () => {
		const setup = chatSetup();
		const gate = deferred();
		gate.resolve();
		holdTool(setup, gate, { output: [], control: { handoff: "continue here" } });
		const requests: string[][] = [];
		setup.faux.setResponses([HOLD, recordRequest(requests, "after handoff")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const settled = await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		const entries = await allEntries(root);
		expect(settled).toMatchObject({ status: "done", answer: entries.at(-1)!.id });
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:continue here",
			"nycode.assistant:after handoff",
		]);
		const reset = entries.find((entry) => ResetEntry.is(entry))!;
		expect(reset.head).toBe(reset.id);
		expect(requests).toEqual([["system:", "user:continue here"]]);
		expect(setup.faux.state.callCount).toBe(2);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("places queued writes and steers after the handoff text and adds the steers to the continuing run", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate, { output: [], control: { handoff: "continue here" } });
		const requests: string[][] = [];
		setup.faux.setResponses([HOLD, recordRequest(requests, "after handoff")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const steer = await root.submit({ type: "input", content: "s", whenBusy: "steer" }, context);
		const write = await root.submit({ type: "write", entry: queuedNote("w") }, context);
		gate.resolve();
		await input.wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:continue here",
			"note:w",
			"nycode.user:s",
			"nycode.assistant:after handoff",
		]);
		expect(requests).toEqual([["system:", "user:continue here", "user:w", "user:s"]]);
		for (const submission of [input, steer]) {
			expect(await status(submission)).toMatchObject({ status: "done", answer: entries.at(-1)!.id });
		}
		expect(await status(write)).toMatchObject({ status: "done" });
		await harness.close(context);
	});

	it("holds a follow-up queued across a handoff until the continuing run's final boundary", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate, { output: [], control: { handoff: "continue here" } });
		const after = gated(answer("after handoff"));
		setup.faux.setResponses([HOLD, after.step, answer("follow-up")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const followUp = await root.submit({ type: "input", content: "f" }, context);
		gate.resolve();
		await after.reached;
		expect((await status(input)).status).toBe("placed");
		expect(await inbox(harness, root)).toEqual([[followUp.id, "followUp"]]);
		after.release();
		await followUp.wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:continue here",
			"nycode.assistant:after handoff",
			"nycode.user:f",
			"nycode.assistant:follow-up",
		]);
		const answers = entries.filter((entry) => entry.kind === "nycode.assistant");
		expect(await status(input)).toMatchObject({ status: "done", answer: answers[1]!.id });
		expect(await status(followUp)).toMatchObject({ status: "done", answer: answers[2]!.id });
		await harness.close(context);
	});

	it("ends a handed-off run at a queued reset and runs earlier follow-ups after it", async () => {
		const setup = chatSetup();
		const gate = deferred();
		holdTool(setup, gate, { output: [], control: { handoff: "continue here" } });
		const requests: string[][] = [];
		setup.faux.setResponses([HOLD, recordRequest(requests, "fresh")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "a" }, context);
		await toolRunning(harness, root);
		const followUp = await root.submit({ type: "input", content: "f" }, context);
		await root.reset(undefined, context);
		gate.resolve();
		await followUp.wait(context);
		expect(await status(input)).toMatchObject({ status: "unanswered", reason: "reset" });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:continue here",
			"nycode.reset",
			"nycode.user:f",
			"nycode.assistant:fresh",
		]);
		expect(requests).toEqual([["system:", "user:f"]]);
		expect(setup.faux.state.callCount).toBe(2);
		await harness.close(context);
	});

	it("hands off again in a later round of the same run", async () => {
		const setup = chatSetup();
		let handoffs = 0;
		addTool(
			setup.registry,
			defineTool({
				name: "hold",
				description: "Hands off",
				parameters: obj({}),
				execute: async () => ({ output: [], control: { handoff: `h${++handoffs}` } }),
			}),
		);
		setup.faux.setResponses([HOLD, HOLD, answer("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const settled = await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		const entries = await allEntries(root);
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:h1",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:h2",
			"nycode.assistant:done",
		]);
		expect(settled).toMatchObject({ status: "done", answer: entries.at(-1)!.id });
		const messages = (await root.context(context)).messages;
		expect(messages.map((message) => `${message.role}:${textOf(message) ?? ""}`)).toEqual([
			"system:",
			"user:h2",
			"assistant:done",
		]);
		await harness.close(context);
	});

	it("ends the run after the handoff when the round also terminates", async () => {
		const setup = chatSetup();
		const gate = deferred();
		gate.resolve();
		holdTool(setup, gate, { output: [], control: { handoff: "continue here", terminate: true } });
		setup.faux.setResponses([HOLD]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const settled = await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		const entries = await allEntries(root);
		const calling = entries.find((entry) => entry.kind === "nycode.assistant")!;
		expect(settled).toMatchObject({ status: "done", answer: calling.id });
		expect(transcript(entries)).toEqual([
			"nycode.user:a",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.reset:continue here",
		]);
		expect(setup.faux.state.callCount).toBe(1);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("drops an onYield continuation when the final boundary selects a follow-up", async () => {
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
		const followUp = await root.submit({ type: "input", content: "f" }, context);
		first.release();
		await followUp.wait(context);
		expect(await status(input)).toMatchObject({ status: "done" });
		expect(transcript(await allEntries(root))).toEqual([
			"nycode.user:a",
			"nycode.assistant:first",
			"nycode.user:f",
			"nycode.assistant:second",
		]);
		await harness.close(context);
	});
});
