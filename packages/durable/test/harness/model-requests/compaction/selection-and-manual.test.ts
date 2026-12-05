// Compaction range selection, serialization, and manual compaction.

import { fauxAssistantMessage, fauxToolCall, type Message } from "@nycode/ai";
import { defineTool, MemoryStorage, ProviderDoc, UsageDoc } from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { orderToolResults } from "../../../../src/harness/context.ts";
import { selectCut, serializeConversation } from "../../../../src/harness/model-requests/compaction.ts";
import { allEntries, chatSetup, openChat, toolsNamed, waitFor } from "../../../support/chat-support.ts";
import { addTool } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import {
	answer,
	assistant,
	entry,
	failure,
	firstUserText,
	gated,
	history,
	kinds,
	live,
	MANUAL,
	open,
	result,
	script,
	summary,
	text,
	toolResult,
	turn,
	user,
	userText,
	view,
} from "./compaction-test-support.ts";

describe("range selection", () => {
	it("keeps about keepRecentTokens and cuts at the first candidate at or after the budget (spec §8.7 example)", () => {
		const entries = [
			entry("nycode.user", [user(text("1", 10))]),
			entry("nycode.assistant", [assistant("2", ["c1"])]),
			entry("nycode.tool-result", [toolResult("c1", text("3", 3000))]),
			entry("nycode.assistant", [assistant(text("4", 10))]),
			entry("nycode.user", [user(text("5", 10))]),
			entry("nycode.assistant", [assistant(text("6", 10))]),
		];
		expect(selectCut(view(entries), 2000)).toBe(3);
	});

	it("cuts at a user entry", () => {
		const entries = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant(text("a1", 100))]),
			entry("nycode.user", [user(text("u2", 100))]),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		expect(selectCut(view(entries), 150)).toBe(2);
	});

	it("cuts at an assistant in the middle of one long run and never at a tool result", () => {
		const entries = [entry("nycode.user", [user("do it")])];
		for (let index = 0; index < 5; index++) {
			entries.push(entry("nycode.assistant", [assistant(`step ${index}`, [`c${index}`])]));
			entries.push(entry("nycode.tool-result", [toolResult(`c${index}`, text(`r${index}`, 100))]));
		}
		const cut = selectCut(view(entries), 150)!;
		// The budget is reached at the fourth result; the cut is the last call, whose result it keeps.
		expect(entries[cut]!.kind).toBe("nycode.assistant");
		expect(cut).toBe(9);
	});

	it("never cuts at a display-only entry where the budget is reached (#10407)", () => {
		const entries = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant(text("a1", 100))]),
			entry("chat.message", []),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		// The budget is reached at a1; the display-only entry after it is skipped for the assistant a2.
		expect(selectCut(view(entries), 150)).toBe(1);
		expect(selectCut(view(entries), 50)).toBe(3);
	});

	it("keeps a huge last tool result together with its assistant", () => {
		const entries = [
			entry("nycode.user", [user("u")]),
			entry("nycode.assistant", [assistant("a", ["c"])]),
			entry("nycode.tool-result", [toolResult("c", text("big", 5000))]),
		];
		expect(selectCut(view(entries), 100)).toBe(1);
	});

	it("never cuts at a system entry or an excluded error or aborted answer", () => {
		const entries = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant(text("a1", 100))]),
			entry("nycode.system", [{ role: "system", content: "", sections: { s: text("s", 100) }, timestamp: 0 }]),
			entry("nycode.assistant", [assistant(text("err", 100), [], "error")]),
			entry("nycode.assistant", [assistant(text("stopped", 100), [], "aborted")]),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		// The walk reaches 150 at the system entry; the excluded answers after it contribute nothing.
		expect(selectCut(view(entries), 150)).toBe(5);
	});

	it("follows edited contributions: an omitted entry adds nothing and is no candidate", () => {
		const entries = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant(text("a1", 100))]),
			entry("nycode.user", [user(text("u2", 100))]),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		const plain = view(entries);
		expect(selectCut(plain, 150)).toBe(2);
		const contributions = plain.contributions.map((messages, index) => (index === 2 ? [] : messages));
		const omitted = { ...plain, contributions, messages: orderToolResults(contributions.flat()) };
		expect(selectCut(omitted, 150)).toBe(1);
	});

	it("does not cut at a user entry that a result of the preceding call still follows", () => {
		const entries = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant("a", ["c"])]),
			entry("nycode.user", [user(text("steer", 100))]),
			entry("nycode.tool-result", [toolResult("c", text("r", 100))]),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		// The budget is reached at the steer; its result follows it, so the cut moves to the next assistant.
		expect(selectCut(view(entries), 250)).toBe(4);
	});

	it("finds nothing when the budget is never reached or only the marker precedes the cut", () => {
		const small = [entry("nycode.user", [user("hi")]), entry("nycode.assistant", [assistant("hello")])];
		expect(selectCut(view(small), 150)).toBeUndefined();
		const marker = entry("nycode.compaction", [user("summary")], 0);
		// The budget is reached at the only entry after the marker, so the marker alone would be summarized.
		expect(selectCut(view([entry("nycode.user", [user(text("u", 200))])], marker), 150)).toBeUndefined();
	});

	it("summarizes an earlier summary marker first", () => {
		const marker = entry("nycode.compaction", [user("EARLIER")], 0);
		const kept = [
			entry("nycode.user", [user(text("u1", 100))]),
			entry("nycode.assistant", [assistant(text("a1", 100))]),
			entry("nycode.user", [user(text("u2", 100))]),
			entry("nycode.assistant", [assistant(text("a2", 100))]),
		];
		const selected = view(kept, marker);
		expect(selectCut(selected, 150)).toBe(3);
		expect(serializeConversation(selected.contributions.slice(0, 3).flat())).toMatch(/^\[User\]: EARLIER/);
	});
});

describe("serialization", () => {
	it("writes a transcript, truncates tool results, and omits system messages and thinking", () => {
		const call = fauxToolCall("read", { path: "a.ts" }, { id: "c" });
		const messages: Message[] = [
			{ role: "system", content: "", sections: { s: "hidden" }, timestamp: 0 },
			user("hello"),
			{
				...fauxAssistantMessage([{ type: "thinking", thinking: "hmm" }, { type: "text", text: "sure" }, call]),
			},
			toolResult("c", "y".repeat(2500)),
		];
		const serialized = serializeConversation(messages);
		expect(serialized).not.toContain("hidden");
		expect(serialized).toContain("[User]: hello");
		expect(serialized).not.toContain("hmm");
		expect(serialized).not.toContain("[Assistant thinking]");
		expect(serialized).toContain("[Assistant]: sure");
		expect(serialized).toContain('[Assistant tool calls]: read(path="a.ts")');
		expect(serialized).toContain(`[Tool result]: ${"y".repeat(2000)}\n\n[... 500 more characters truncated]`);
	});

	it("never cuts a tool result inside a surrogate pair", () => {
		// The limit falls between the two halves of the emoji; a lone surrogate makes a provider reject the request.
		const serialized = serializeConversation([toolResult("c", `${"y".repeat(1999)}😀${"z".repeat(10)}`)]);
		expect(() => encodeURIComponent(serialized)).not.toThrow();
		expect(serialized).toContain(`[Tool result]: ${"y".repeat(1999)}\n\n[... 12 more characters truncated]`);
	});
});

// ─── Manual compaction ────────────────────────────────────────────────────

describe("manual compaction", () => {
	it("places the summary at once when idle and keeps raw history", async () => {
		const chat = await open();
		await history(chat);
		const before = await allEntries(chat.root);
		const usageBefore = (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!;
		chat.faux.summaries.push(summary());

		const id = await chat.root.compact("focus on files", context);
		const outcome = await result(chat, id);
		expect(outcome.status).toBe("completed");
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId : undefined;
		const placed = await (await chat.harness.submission(submissionId!, context))!.wait(context);
		expect(placed.status).toBe("done");

		// Raw history is unchanged; one summary entry heads the first kept entry, u3.
		const after = await allEntries(chat.root);
		expect(after.slice(0, before.length)).toEqual(before);
		const marker = after.at(-1)!;
		const u3 = before.find((record) => userText(record.model?.[0]).startsWith("u3"))!;
		expect(marker).toMatchObject({ kind: "nycode.compaction", head: u3.id, data: { reason: "manual" } });
		expect(placed.status === "done" && placed.entry).toBe(marker.id);
		expect(userText(marker.model?.[0])).toBe(
			"The conversation history before this point was compacted into the following summary:\n\n<summary>\nSUMMARY\n</summary>",
		);

		// The model context is the summary followed by the kept entries.
		const view = await chat.root.context(context);
		expect(view.messages.map(userText)).toEqual([userText(marker.model?.[0]), text("u3", 100), text("a3", 100)]);

		// The summarizer saw the serialized prefix, the prompt, and the instructions, without tools or caching.
		const request = chat.faux.summaryRequests[0]!;
		expect(request.messages).toHaveLength(2);
		const prompt = userText(request.messages[1]);
		expect(prompt).toMatch(/^<conversation>\n\[User\]: u1 /);
		expect(prompt).toContain("[Assistant]: a2 ");
		expect(prompt).not.toContain("u3 ");
		expect(prompt).toContain("## Goal");
		expect(prompt.endsWith("\n\nAdditional focus: focus on files")).toBe(true);
		expect(request.options).toMatchObject({
			cacheRetention: "none",
			maxTokens: 800,
			sessionId: (await chat.harness.snapshot(ProviderDoc, chat.root.id, context))!.sessionId,
		});
		expect(request.options?.deferred).toBeUndefined();

		// The summarizer's spend is in the ledger, and nothing counts it again later.
		const usage = (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!;
		expect(usage.input).toBeGreaterThan(usageBefore.input);
		await turn(chat, "next", "done");
		const agent = chat.faux.agentRequests.at(-1)!.messages;
		// The next request: one complete system baseline leading the summary, the kept turn, and the new input (#10904).
		expect(agent.map((message) => message.role)).toEqual(["system", "user", "user", "assistant", "user"]);
		expect(agent[0]).toMatchObject({ sections: { preamble: "You are helpful." } });
		await chat.harness.close(context);
	});

	// Regression coverage for #10424.
	it("creates provider state before a legacy conversation's summarization request", async () => {
		const chat = await open();
		await history(chat);
		await chat.root.commit((tx) => tx.retireDoc(ProviderDoc, chat.root.id), context);
		expect(await chat.harness.snapshot(ProviderDoc, chat.root.id, context)).toBeUndefined();
		chat.faux.summaries.push(summary());
		expect((await result(chat, await chat.root.compact(undefined, context))).status).toBe("completed");
		const stored = await chat.harness.snapshot(ProviderDoc, chat.root.id, context);
		expect(stored?.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
		expect(chat.faux.summaryRequests[0]!.options?.sessionId).toBe(stored?.sessionId);
		await chat.harness.close(context);
	});

	it("keeps working while busy and places the summary at the next final boundary", async () => {
		const chat = await open();
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.agent.push(gated(gate, answer("late answer"), reached));
		const input = await chat.root.submit({ type: "input", content: "busy" }, context);
		await reached.promise;
		chat.faux.summaries.push(summary());
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect((await (await chat.harness.submission(submissionId!, context))!.status(context)).status).toBe("queued");
		gate.resolve();
		expect((await input.wait(context)).status).toBe("done");
		const placed = await (await chat.harness.submission(submissionId!, context))!.wait(context);
		expect(placed.status).toBe("done");
		// The summary follows the answer; the kept range still includes the busy turn.
		expect((await kinds(chat.root)).slice(-3)).toEqual(["nycode.user", "nycode.assistant", "nycode.compaction"]);
		await chat.harness.close(context);
	});

	it("places a queued summary at postTools and the run continues in the compacted context", async () => {
		const chat = await open();
		addTool(
			chat.setup.registry,
			defineTool({
				name: "wait",
				description: "wait",
				parameters: obj({}),
				execute: async () => ({ output: [{ type: "text", text: "waited" }] }),
			}),
		);
		await chat.root.configure({ tools: toolsNamed(chat.setup, "wait") }, context);
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.agent.push(
			gated(gate, fauxAssistantMessage([fauxToolCall("wait", {})], { stopReason: "toolUse" }), reached),
		);
		chat.faux.agent.push(answer("after tools"));
		const input = await chat.root.submit({ type: "input", content: "use a tool" }, context);
		await reached.promise;
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		gate.resolve();
		expect((await input.wait(context)).status).toBe("done");
		// The continuation request starts with the new baseline, then the summary, ahead of the kept tool call (#10904).
		const continuation = chat.faux.agentRequests.at(-1)!.messages;
		expect(continuation[0]?.role).toBe("system");
		expect(userText(continuation[1])).toContain("<summary>\nSUMMARY\n</summary>");
		expect((await kinds(chat.root)).slice(-4)).toEqual([
			"nycode.tool-result",
			"nycode.compaction",
			"nycode.system",
			"nycode.assistant",
		]);
		await chat.harness.close(context);
	});

	it("runs follow-ups left by a failed run after placing the summary", async () => {
		const chat = await open();
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.agent.push(gated(gate, failure("bad request"), reached));
		const failed = await chat.root.submit({ type: "input", content: "fails" }, context);
		await reached.promise;
		const followUp = await chat.root.submit({ type: "input", content: "follow-up" }, context);
		gate.resolve();
		expect((await failed.wait(context)).status).toBe("unanswered");
		expect((await followUp.status(context)).status).toBe("queued");

		chat.faux.summaries.push(summary());
		chat.faux.agent.push(answer("followed"));
		await result(chat, await chat.root.compact(undefined, context));
		expect((await followUp.wait(context)).status).toBe("done");
		const request = chat.faux.agentRequests.at(-1)!.messages;
		expect(firstUserText(request)).toContain("SUMMARY");
		expect(request.some((message) => userText(message) === "follow-up")).toBe(true);
		await chat.harness.close(context);
	});

	it("settles stale when a reset lands while it summarizes", async () => {
		const chat = await open();
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		await chat.root.reset(undefined, context);
		gate.resolve();
		const outcome = await result(chat, id);
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect(await (await chat.harness.submission(submissionId!, context))!.status(context)).toMatchObject({
			status: "unanswered",
			reason: "stale",
		});
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.reset");
		await chat.harness.close(context);
	});

	it("does not make the conversation busy: a submission during summarization starts its run at once", async () => {
		const chat = await open();
		await history(chat);
		const summaryGate = deferred();
		const summaryReached = deferred();
		chat.faux.summaries.push(gated(summaryGate, summary(), summaryReached));
		const id = await chat.root.compact(undefined, context);
		await summaryReached.promise;
		const answerGate = deferred();
		const answerReached = deferred();
		chat.faux.agent.push(gated(answerGate, answer("a4"), answerReached));
		const input = await chat.root.submit({ type: "input", content: "u4" }, context);
		// Placed and answered immediately with the uncompacted context, not queued behind the compaction.
		expect((await input.status(context)).status).toBe("placed");
		await answerReached.promise;
		expect(firstUserText(chat.faux.agentRequests.at(-1)!.messages)).toBe(text("u1", 100));
		// The summary is ready while the run is busy, so it queues and lands after the answer.
		summaryGate.resolve();
		const outcome = await result(chat, id);
		const submission = (await chat.harness.submission(
			(outcome.status === "completed" ? outcome.result.submissionId : undefined)!,
			context,
		))!;
		expect((await submission.status(context)).status).toBe("queued");
		answerGate.resolve();
		expect((await input.wait(context)).status).toBe("done");
		expect((await submission.wait(context)).status).toBe("done");
		expect((await kinds(chat.root)).slice(-3)).toEqual(["nycode.user", "nycode.assistant", "nycode.compaction"]);
		await chat.harness.close(context);
	});

	it("counts the spend of a summary that ends stale, and writes no entry for it", async () => {
		const chat = await open();
		await history(chat);
		const input = async () =>
			(await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!.input;
		const before = await input();
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		await chat.root.reset(undefined, context);
		gate.resolve();
		const outcome = await result(chat, id);
		const submission = (await chat.harness.submission(
			(outcome.status === "completed" ? outcome.result.submissionId : undefined)!,
			context,
		))!;
		expect(await submission.status(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect(await input()).toBeGreaterThan(before);
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		await chat.harness.close(context);
	});

	it("lets the compaction that cuts furthest win, whatever finishes first", async () => {
		const chat = await open();
		await history(chat);
		const first = deferred();
		const firstReached = deferred();
		chat.faux.summaries.push(gated(first, summary("FIRST"), firstReached));
		const early = await chat.root.compact(undefined, context);
		await firstReached.promise;
		await turn(chat, text("u4", 100), text("a4", 100));
		chat.faux.summaries.push(summary("SECOND"));
		const later = await result(chat, await chat.root.compact(undefined, context));
		expect(later.status).toBe("completed");
		first.resolve();
		const outcome = await result(chat, early);
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		// The early compaction cut at u3, before the later cut at u4.
		expect(await (await chat.harness.submission(submissionId!, context))!.status(context)).toMatchObject({
			status: "unanswered",
			reason: "stale",
		});
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("SECOND");
		await chat.harness.close(context);
	});

	it("places an older-selected summary that cuts later than the newer one", async () => {
		const chat = await open();
		await history(chat);
		// A: small budget, late cut; selected first, finishes last.
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary("A"), reached));
		const a = await chat.root.compact(undefined, context);
		await reached.promise;
		// B: larger budget, earlier cut; placed first.
		chat.setup.settings.compaction = { ...MANUAL, keepRecentTokens: 350 };
		chat.faux.summaries.push(summary("B"));
		await result(chat, await chat.root.compact(undefined, context));
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("B");
		gate.resolve();
		const outcome = await result(chat, a);
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect((await (await chat.harness.submission(submissionId!, context))!.status(context)).status).toBe("done");
		const messages = (await chat.root.context(context)).messages;
		expect(firstUserText(messages)).toContain("<summary>\nA\n</summary>");
		expect(messages.slice(1).map(userText)).toEqual([text("u3", 100), text("a3", 100)]);
		await chat.harness.close(context);
	});

	for (const [order, keeps, stale] of [
		["before", [150, 350], true],
		["at", [150, 150], false],
		["after", [350, 150], false],
	] as const) {
		it(`places two queued summaries in one boundary when the second cuts ${order} the first`, async () => {
			const chat = await open();
			await history(chat);
			const gate = deferred();
			const reached = deferred();
			chat.faux.agent.push(gated(gate, answer("done"), reached));
			const input = await chat.root.submit({ type: "input", content: "busy" }, context);
			await reached.promise;
			const submissions = [];
			for (const [index, keep] of keeps.entries()) {
				chat.setup.settings.compaction = { ...MANUAL, keepRecentTokens: keep };
				chat.faux.summaries.push(summary(`S${index}`));
				const outcome = await result(chat, await chat.root.compact(undefined, context));
				submissions.push(outcome.status === "completed" ? outcome.result.submissionId! : undefined);
			}
			gate.resolve();
			await input.wait(context);
			const statuses = [];
			for (const id of submissions)
				statuses.push((await (await chat.harness.submission(id!, context))!.wait(context)).status);
			expect(statuses).toEqual(["done", stale ? "unanswered" : "done"]);
			await chat.harness.close(context);
		});
	}

	it("is aborted by Conversation.abort(); an already queued summary survives it", async () => {
		const chat = await open();
		await history(chat);
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		expect((await live(chat)).compactions).toHaveLength(1);
		await chat.root.abort(context);
		expect((await result(chat, id)).status).toBe("aborted");
		expect((await live(chat)).compactions).toBeUndefined();
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);

		// Queued while busy, then Esc: the queued write stays and lands with the next run's boundary.
		const gate = deferred();
		const busy = deferred();
		chat.faux.agent.push(gated(gate, answer("never"), busy));
		await chat.root.submit({ type: "input", content: "busy" }, context);
		await busy.promise;
		chat.faux.summaries.push(summary());
		const queued = await result(chat, await chat.root.compact(undefined, context));
		await chat.root.abort(context);
		const submissionId = queued.status === "completed" ? queued.result.submissionId! : undefined;
		const submission = (await chat.harness.submission(submissionId!, context))!;
		expect((await submission.status(context)).status).toBe("queued");
		expect(await submission.abort(context)).toBe("aborted");
		await turn(chat, "next", "ok");
		expect(await submission.status(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		await chat.harness.close(context);
	});

	it("is ordinary work: idle waits include it", async () => {
		const chat = await open();
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		let idle = false;
		const wait = chat.root.waitForIdle(context).then(() => {
			idle = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(idle).toBe(false);
		gate.resolve();
		await wait;
		expect((await chat.harness.getTask(id, context))?.state.status).toBe("terminal");
		await chat.harness.close(context);
	});

	it("enables scheduling right after open", async () => {
		const setup = chatSetup();
		const faux = script(setup);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		setup.settings.compaction = { ...MANUAL, keepRecentTokens: 10 };
		const id = await root.compact(undefined, context);
		// getTask() only reads, so progress here comes from compact() itself.
		await waitFor(async () => (await harness.getTask(id, context))?.state.status === "terminal");
		expect((await harness.getTask(id, context))?.state).toMatchObject({
			outcome: { status: "completed", result: {} },
		});
		expect(faux.summaryRequests).toHaveLength(0);
		await harness.close(context);
	});
});
