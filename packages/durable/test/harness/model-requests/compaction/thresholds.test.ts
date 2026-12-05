// Threshold compaction: background, blocking, overflow, with manual compaction, pinning, late policy changes, blocked.

import { type AssistantMessage, fauxAssistantMessage } from "@nycode/ai";
import {
	type CompactionPolicy,
	type CompactionResult,
	CompactionTask,
	LiveDoc,
	type LiveState,
	type TaskId,
	UsageDoc,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { allEntries, chatSetup, openChat, waitFor } from "../../../support/chat-support.ts";
import { addHooks, addSection } from "../../../support/harness-support.ts";
import { viewHistory } from "../../../support/live-support.ts";
import { context } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import {
	answer,
	BACKGROUND,
	BLOCKING,
	type Chat,
	compactionTasks,
	failure,
	firstUserText,
	gated,
	history,
	kinds,
	live,
	MANUAL,
	OVERFLOW,
	open,
	result,
	script,
	sqlitePath,
	summary,
	text,
	turn,
	userText,
} from "./compaction-test-support.ts";

describe("background threshold compaction", () => {
	it("starts above the background threshold without blocking the run; idle waits and Esc ignore it", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		await turn(chat, text("u4", 100), text("a4", 100));
		await reached.promise;
		const [task] = await compactionTasks(chat);
		expect(task).toMatchObject({ background: true, input: { reason: "threshold" } });
		expect(task!.owner).toBeUndefined();
		expect((await live(chat)).compactions).toEqual([
			{ taskId: task!.id, trigger: "threshold", blocking: false, attempt: 1 },
		]);
		// Background work: neither conversation idle nor Esc waits for or stops it.
		await chat.root.waitForIdle(context);
		await chat.root.abort(context);
		expect((await chat.harness.getTask(task!.id, context))?.state.status).toBe("running");
		gate.resolve();
		const outcome = await result(chat, task!.id as TaskId<CompactionResult>);
		expect(outcome.status).toBe("completed");
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.compaction");
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("SUMMARY");
		await chat.harness.close(context);
	});

	for (const [name, policy] of [
		["disabled", { ...BACKGROUND, enabled: false }],
		["backgroundTokens is 0", { ...BACKGROUND, backgroundTokens: 0 }],
		["there is no cut", { ...BACKGROUND, keepRecentTokens: 100_000 }],
	] as const) {
		it(`does not start when ${name}`, async () => {
			const chat = await open({ contextWindow: 2000 });
			await history(chat);
			chat.setup.settings.compaction = policy;
			await turn(chat, text("u4", 100), text("a4", 100));
			expect(await compactionTasks(chat)).toEqual([]);
			expect(chat.faux.summaryRequests).toHaveLength(0);
			await chat.harness.close(context);
		});
	}

	it("does not start while another compaction is listed", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const manual = await chat.root.compact(undefined, context);
		await reached.promise;
		chat.setup.settings.compaction = BACKGROUND;
		await turn(chat, text("u4", 100), text("a4", 100));
		expect((await compactionTasks(chat)).map((task) => task.id)).toEqual([manual]);
		await chat.harness.abortTask(manual, context);
		await chat.harness.close(context);
	});

	it("records a failure in nycode.live, in the commit that ends the compaction, until a summary is produced", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		const views = await viewHistory(chat.harness, chat.root.id);
		chat.faux.summaries.push(failure("bad request"));
		await turn(chat, text("u4", 100), text("a4", 100));
		await waitFor(async () => (await live(chat)).compactionFailure !== undefined);
		const recorded = (await live(chat)).compactionFailure;
		expect(recorded).toMatchObject({ trigger: "threshold", error: "Summarization failed: bad request" });
		// The value that drops the compaction's status records its failure.
		const ended = (taskId: TaskId) => {
			const states = views.live();
			const listed = states.findIndex((state) => state.compactions?.some((status) => status.taskId === taskId));
			return states.find(
				(state, index) => index > listed && !state.compactions?.some((status) => status.taskId === taskId),
			)!;
		};
		expect(ended(recorded!.taskId).compactionFailure).toEqual(recorded);
		// A late watch starts with it.
		const late = await chat.root.watch(context);
		expect((late.value.docs["nycode.live"] as LiveState).compactionFailure).toEqual(recorded);
		await late.stop();
		// A compaction that produces a summary removes the failure in the commit that ends it.
		chat.setup.settings.compaction = MANUAL;
		chat.faux.summaries.push(summary());
		const manual = await chat.root.compact(undefined, context);
		expect((await result(chat, manual)).status).toBe("completed");
		expect((await live(chat)).compactionFailure).toBeUndefined();
		expect(ended(manual).compactionFailure).toBeUndefined();
		views.detach();
		await chat.harness.close(context);
	});

	it("stops through abortTask() and Conversation.abort() with background", async () => {
		for (const stop of ["task", "conversation"] as const) {
			const chat = await open({ contextWindow: 2000 });
			await history(chat);
			chat.setup.settings.compaction = BACKGROUND;
			const reached = deferred();
			chat.faux.summaries.push(gated(deferred(), summary(), reached));
			await turn(chat, text("u4", 100), text("a4", 100));
			await reached.promise;
			const [task] = await compactionTasks(chat);
			if (stop === "task") await chat.harness.abortTask(task!.id, context);
			else await chat.root.abort(context, { background: true });
			expect((await result(chat, task!.id as TaskId<CompactionResult>)).status).toBe("aborted");
			expect((await live(chat)).compactions).toBeUndefined();
			await chat.harness.close(context);
		}
	});
});

describe("blocking threshold compaction", () => {
	it("waits for its compaction, which appends the summary before the request", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		// A new section: preparation has a system entry to append, but must not append it before the wait.
		addSection(chat.setup.registry, "extra", () => "EXTRA");
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		chat.faux.agent.push(answer("a4"));
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		await reached.promise;
		const [child] = await compactionTasks(chat);
		const generation = (await live(chat)).run!.taskId;
		expect(child).toMatchObject({ owner: generation, background: false, input: { reason: "threshold" } });
		expect((await chat.harness.getTask(generation, context))?.state).toMatchObject({
			status: "waiting",
			on: [child!.id],
			checkpoint: { phase: "prepare", attempt: 1, compacted: child!.id },
		});
		expect((await live(chat)).compactions).toEqual([
			{ taskId: child!.id, trigger: "threshold", blocking: true, attempt: 1 },
		]);
		// Nothing was appended before the wait.
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.user");
		gate.resolve();
		expect((await input.wait(context)).status).toBe("done");
		expect((await result(chat, child!.id as TaskId<CompactionResult>)).status).toBe("completed");
		expect((await kinds(chat.root)).slice(-3)).toEqual(["nycode.compaction", "nycode.system", "nycode.assistant"]);
		const request = chat.faux.agentRequests.at(-1)!.messages;
		expect(firstUserText(request)).toContain("SUMMARY");
		const systems = request.filter((message) => message.role === "system");
		expect(systems).toHaveLength(1);
		expect(systems[0]).toMatchObject({
			sections: { preamble: "You are helpful.", extra: "<extra>\nEXTRA\n</extra>" },
		});
		await chat.harness.close(context);
	});

	it("sends the request once, without a second compaction, when the kept part is still above the threshold", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = { ...BLOCKING, keepRecentTokens: 700 };
		chat.faux.summaries.push(summary());
		await turn(chat, text("u4", 400), "a4");
		expect(chat.faux.summaryRequests).toHaveLength(1);
		expect((await kinds(chat.root)).filter((kind) => kind === "nycode.compaction")).toHaveLength(1);
		await chat.harness.close(context);
	});

	it("sends the request anyway when its compaction declines", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		addHooks(chat.setup.registry, CompactionTask, { beforeCompact: () => ({ kind: "decline" }) });
		await turn(chat, text("u4", 200), "a4");
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		expect(firstUserText(chat.faux.agentRequests.at(-1)!.messages)).toBe(text("u1", 100));
		expect((await live(chat)).compactionFailure).toBeUndefined();
		await chat.harness.close(context);
	});

	// A failed compaction leaves a context it judged too large; sending it once filled a 1M window and got an empty
	// `length` answer on every turn while the failure stayed invisible.
	it("fails the run with the compaction's error, without a request, when its compaction fails", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		chat.faux.summaries.push(failure("bad request"));
		const requests = chat.faux.agentRequests.length;
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Compaction failed: Summarization failed: bad request",
		});
		expect(chat.faux.agentRequests).toHaveLength(requests);
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.user");
		const state = await live(chat);
		expect(state.compactions).toBeUndefined();
		expect(state.compactionFailure).toMatchObject({
			trigger: "threshold",
			error: "Summarization failed: bad request",
		});
		await chat.harness.close(context);
	});

	it("fails the run when its compaction is aborted directly", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const requests = chat.faux.agentRequests.length;
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		await reached.promise;
		const [child] = await compactionTasks(chat);
		await chat.harness.abortTask(child!.id, context);
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Compaction was aborted",
		});
		expect(chat.faux.agentRequests).toHaveLength(requests);
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		// Aborting is not a failure.
		expect((await live(chat)).compactionFailure).toBeUndefined();
		await chat.harness.close(context);
	});

	it("is aborted with its generation by Esc, before the generation's abort handler", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const views = await viewHistory(chat.harness, chat.root.id);
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		await reached.promise;
		const [child] = await compactionTasks(chat);
		await chat.root.abort(context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await chat.harness.getTask(child!.id, context))?.state).toMatchObject({ outcome: { status: "aborted" } });
		views.detach();
		// The compaction's status leaves before the run ends.
		const states = views.live();
		const busy = states.findIndex((state) => state.compactions !== undefined);
		const compactionEnd = states.findIndex((state, index) => index > busy && state.compactions === undefined);
		const runEnd = states.findIndex((state, index) => index > busy && state.run === undefined);
		expect(busy).toBeGreaterThan(0);
		expect(compactionEnd).toBeLessThan(runEnd);
		expect(states[runEnd]!.runFailure).toMatchObject({ inputs: [input.id], reason: "aborted" });
		await chat.harness.close(context);
	});

	it("wins over a background compaction still in flight, which then settles stale", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary("BACKGROUND"), reached));
		await turn(chat, text("u4", 100), text("a4", 100));
		await reached.promise;
		const [background] = await compactionTasks(chat);
		chat.faux.summaries.push(summary("BLOCKING"));
		await turn(chat, text("u5", 1000), "a5");
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("BLOCKING");
		gate.resolve();
		const outcome = await result(chat, background!.id as TaskId<CompactionResult>);
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect(await (await chat.harness.submission(submissionId!, context))!.status(context)).toMatchObject({
			status: "unanswered",
			reason: "stale",
		});
		await chat.harness.close(context);
	});
});

describe("overflow compaction", () => {
	const ENABLED: CompactionPolicy = { ...MANUAL, enabled: true };

	it("compacts and retries with the same attempt, leaving the error out of the retry", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = ENABLED;
		chat.faux.summaries.push(summary());
		let attempt: number | undefined;
		chat.faux.agent.push(failure(OVERFLOW));
		chat.faux.agent.push(async () => {
			attempt = (await live(chat)).generation?.attempt;
			return answer("fits");
		});
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect((await input.wait(context)).status).toBe("done");
		expect(attempt).toBe(1);
		expect((await kinds(chat.root)).slice(-5)).toEqual([
			"nycode.user",
			"nycode.assistant",
			"nycode.compaction",
			"nycode.system",
			"nycode.assistant",
		]);
		const [compaction] = (await allEntries(chat.root)).filter((record) => record.kind === "nycode.compaction");
		expect(compaction).toMatchObject({ data: { reason: "overflow" } });
		const retry = chat.faux.agentRequests.at(-1)!.messages;
		expect(retry[0]?.role).toBe("system");
		expect(userText(retry[1])).toContain("SUMMARY");
		expect(retry.some((message) => message.role === "assistant" && message.stopReason === "error")).toBe(false);
		await chat.harness.close(context);
	});

	it("fails a second overflow with its error entry", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = ENABLED;
		chat.faux.summaries.push(summary());
		chat.faux.agent.push(failure(OVERFLOW), failure(OVERFLOW));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: OVERFLOW,
		});
		expect((await kinds(chat.root)).filter((kind) => kind === "nycode.compaction")).toHaveLength(1);
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.assistant");
		await chat.harness.close(context);
	});

	it("fails without compacting when compaction is disabled, even for a retryable-looking overflow", async () => {
		const chat = await open();
		await history(chat);
		chat.faux.agent.push(failure(`overloaded: ${OVERFLOW}`));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "model_error" });
		expect(chat.faux.agentRequests).toHaveLength(4);
		expect(chat.faux.summaryRequests).toHaveLength(0);
		await chat.harness.close(context);
	});

	it("fails after a blocking threshold compaction in the same generation", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		chat.faux.summaries.push(summary());
		chat.faux.agent.push(failure(OVERFLOW));
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "model_error" });
		expect(chat.faux.summaryRequests).toHaveLength(1);
		await chat.harness.close(context);
	});

	for (const [name, prepare, requests] of [
		[
			"declines",
			(chat: Chat) => addHooks(chat.setup.registry, CompactionTask, { beforeCompact: () => ({ kind: "decline" }) }),
			0,
		],
		["fails", (chat: Chat) => chat.faux.summaries.push(failure("bad request")), 1],
		// Classification finds no cut, so no compaction starts and the ordinary failure carries the text.
		[
			"cannot cut",
			(chat: Chat) => {
				chat.setup.settings.compaction = { ...ENABLED, keepRecentTokens: 100_000 };
			},
			0,
		],
	] as const) {
		it(`fails with the overflow text when compaction ${name}`, async () => {
			const chat = await open();
			await turn(chat, text("u1", 100), text("a1", 100));
			chat.setup.settings.compaction = ENABLED;
			await prepare(chat);
			chat.faux.agent.push(failure(OVERFLOW));
			const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
			expect(await input.wait(context)).toMatchObject({
				status: "unanswered",
				reason: "model_error",
				detail: OVERFLOW,
			});
			expect(chat.faux.summaryRequests).toHaveLength(requests);
			await chat.harness.close(context);
		});
	}
});

describe("blocking and manual compaction together", () => {
	/** A run whose generation waits on a blocking compaction whose summary is held; returns the input and gate. */
	async function blockingRun(chat: Chat) {
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary("BLOCKING"), reached));
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		await reached.promise;
		const [blocking] = await compactionTasks(chat);
		return { input, gate, blocking: blocking!.id as TaskId<CompactionResult> };
	}

	it("places a manual summary selected before the blocking one landed; its equal cut replaces it", async () => {
		const chat = await open({ contextWindow: 1000 });
		const run = await blockingRun(chat);
		// Selected from the same context as the blocking compaction, so it cuts at the same entry.
		chat.faux.summaries.push(summary("MANUAL"));
		const manual = await result(chat, await chat.root.compact(undefined, context));
		const submission = (await chat.harness.submission(
			(manual.status === "completed" ? manual.result.submissionId : undefined)!,
			context,
		))!;
		expect((await submission.status(context)).status).toBe("queued");
		chat.faux.agent.push(answer("a4"));
		run.gate.resolve();
		expect((await run.input.wait(context)).status).toBe("done");
		// The request after the blocking compaction used its summary; the manual one landed at the final boundary.
		expect(firstUserText(chat.faux.agentRequests.at(-1)!.messages)).toContain("BLOCKING");
		expect((await submission.wait(context)).status).toBe("done");
		const markers = (await allEntries(chat.root)).filter((record) => record.kind === "nycode.compaction");
		expect(markers).toHaveLength(2);
		expect(markers[1]!.head).toBe(markers[0]!.head);
		const messages = (await chat.root.context(context)).messages;
		expect(firstUserText(messages)).toContain("MANUAL");
		expect(messages.some((message) => userText(message).includes("BLOCKING"))).toBe(false);
		await chat.harness.close(context);
	});

	it("finds nothing to compact for a manual compaction selected after the blocking summary landed", async () => {
		const chat = await open({ contextWindow: 1000 });
		const run = await blockingRun(chat);
		const answerGate = deferred();
		const answerReached = deferred();
		chat.faux.agent.push(gated(answerGate, answer("a4"), answerReached));
		run.gate.resolve();
		await answerReached.promise;
		expect(await result(chat, await chat.root.compact(undefined, context))).toEqual({
			status: "completed",
			result: {},
		});
		expect(chat.faux.summaryRequests).toHaveLength(1);
		answerGate.resolve();
		expect((await run.input.wait(context)).status).toBe("done");
		await chat.harness.close(context);
	});

	it("aborts the run and both compactions on Esc and appends nothing", async () => {
		const chat = await open({ contextWindow: 1000 });
		const run = await blockingRun(chat);
		const manualReached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary("MANUAL"), manualReached));
		const manual = await chat.root.compact(undefined, context);
		await manualReached.promise;
		expect((await live(chat)).compactions?.map((status) => status.blocking)).toEqual([true, false]);
		await chat.root.abort(context);
		expect(await run.input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await result(chat, run.blocking)).status).toBe("aborted");
		expect((await result(chat, manual)).status).toBe("aborted");
		expect((await live(chat)).compactions).toBeUndefined();
		expect((await live(chat)).run).toBeUndefined();
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		expect((await chat.harness.inspect(context)).submissions).toEqual([]);
		await chat.harness.close(context);
	});

	it("places a summary that survived Esc at the next submission, before its input", async () => {
		const chat = await open();
		await history(chat);
		const reached = deferred();
		chat.faux.agent.push(gated(deferred(), answer("never"), reached));
		const busy = await chat.root.submit({ type: "input", content: "busy" }, context);
		await reached.promise;
		chat.faux.summaries.push(summary());
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		const submission = (await chat.harness.submission(
			(outcome.status === "completed" ? outcome.result.submissionId : undefined)!,
			context,
		))!;
		await chat.root.abort(context);
		expect(await busy.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect((await submission.status(context)).status).toBe("queued");
		await turn(chat, "u5", "a5");
		expect((await submission.status(context)).status).toBe("done");
		const request = chat.faux.agentRequests.at(-1)!.messages;
		expect(firstUserText(request)).toContain("SUMMARY");
		expect(request.map(userText)).toContain("u5");
		const tail = (await allEntries(chat.root)).slice(-4).map((record) => record.kind);
		expect(tail).toEqual(["nycode.compaction", "nycode.user", "nycode.system", "nycode.assistant"]);
		await chat.harness.close(context);
	});
});

describe("compaction pinning, silent overflow, and late policy changes", () => {
	it("keeps the pinned model through a retry and advances the live attempt", async () => {
		const setup = chatSetup({
			models: [
				{ id: "faux-1", contextWindow: 100_000, maxTokens: 900 },
				{ id: "faux-2", contextWindow: 100_000, maxTokens: 900 },
			],
		});
		const chat = await open({}, setup);
		await history(chat);
		let attempt: number | undefined;
		chat.faux.summaries.push(async () => {
			// Switched during the attempt: the retry still uses the pinned model.
			await chat.root.configure({ model: { provider: "faux", modelId: "faux-2" } }, context);
			return failure("overloaded");
		});
		chat.faux.summaries.push(async () => {
			attempt = (await live(chat)).compactions?.[0]?.attempt;
			return summary();
		});
		expect((await result(chat, await chat.root.compact(undefined, context))).status).toBe("completed");
		expect(chat.faux.summaryRequests.map((request) => request.model)).toEqual(["faux-1", "faux-1"]);
		expect(attempt).toBe(2);
		const usage = (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models;
		expect(Object.keys(usage)).toEqual(["faux/faux-1"]);
		await chat.harness.close(context);
	});

	it("shows a late joiner a compaction that is summarizing", async () => {
		const chat = await open();
		await history(chat);
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		const watch = await chat.root.watch(context);
		expect((watch.value.docs["nycode.live"] as LiveState).compactions).toEqual([
			{ taskId: id, trigger: "manual", blocking: false, attempt: 1 },
		]);
		await watch.stop();
		await chat.harness.abortTask(id, context);
		await chat.harness.close(context);
	});

	for (const [name, response] of [
		["a stop whose input exceeds the window", answer("fine")],
		["a length stop that fills the window without output", fauxAssistantMessage("", { stopReason: "length" })],
	] as const) {
		it(`treats silent overflow as an ordinary answer: ${name}`, async () => {
			const chat = await open({ contextWindow: 300 });
			await history(chat);
			// Thresholds out of reach, so only overflow classification could compact.
			chat.setup.settings.compaction = {
				enabled: true,
				reserveTokens: -100_000,
				keepRecentTokens: 150,
				backgroundTokens: 0,
			};
			chat.faux.agent.push(response);
			const input = await chat.root.submit({ type: "input", content: "go" }, context);
			expect((await input.wait(context)).status).toBe("done");
			const [last] = (await allEntries(chat.root)).slice(-1);
			const message = last!.model![0] as AssistantMessage;
			expect(message.usage.input).toBeGreaterThanOrEqual(300);
			expect(chat.faux.summaryRequests).toHaveLength(0);
			await chat.harness.close(context);
		});
	}

	it("sends the request when a blocking compaction finds nothing under a policy changed after preparation", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		let changed = false;
		addSection(chat.setup.registry, "policy", async () => {
			// Rendering runs after preparation read the policy; the compaction reads this one.
			if (!changed) {
				changed = true;
				chat.setup.settings.compaction = { ...BLOCKING, keepRecentTokens: 100_000 };
			}
			return "p";
		});
		await turn(chat, text("u4", 200), "a4");
		const compactions = (await chat.harness.inspect(context)).tasks.filter(
			(task) => task.record.kind === "nycode.compaction",
		);
		expect(compactions).toEqual([]);
		expect(chat.faux.summaryRequests).toHaveLength(0);
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		await chat.harness.close(context);
	});
});

describe("blocked compaction", () => {
	it("survives reopen blocked and is orphaned on abort with its status removed", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		let { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		// A compaction stored by a newer version than this process registers, for example after a downgrade.
		const newer = { definition: { ...CompactionTask.definition, version: 2 } } as typeof CompactionTask;
		const id = await root.commit(async (tx) => {
			const taskId = await tx.createTask(newer, { reason: "manual" }, { ownership: { kind: "conversation" } });
			const live = await tx.doc(LiveDoc, root.id);
			live.compactions = [{ taskId, trigger: "manual", blocking: false, attempt: 1 }];
			return taskId;
		}, context);
		await harness.close(context);
		({ harness, root } = await openChat(await openNodeSqliteStorage(path), setup));
		harness.resume();
		const chat = { harness, root, setup, faux: script(setup) };
		const inspection = await chat.harness.inspect(context);
		expect(inspection.tasks.find((task) => task.record.id === id)?.state).toEqual({
			kind: "blocked",
			reason: "task_too_old",
		});
		await chat.harness.abortTask(id, context);
		expect((await chat.harness.waitForTask(id, context)).state.outcome).toEqual({
			status: "orphaned",
			reason: "task_too_old",
		});
		expect((await live(chat)).compactions).toBeUndefined();
		expect((await live(chat)).compactionFailure).toEqual({ taskId: id, trigger: "manual", error: "task_too_old" });
		await chat.harness.close(context);
	});
});
