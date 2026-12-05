// Compaction estimates and interactions, the inbox, and edge cases.

import { fauxAssistantMessage, fauxToolCall, type Message } from "@nycode/ai";
import { type CompactionResult, CompactionTask, defineTask, defineTool, type TaskId, UsageDoc } from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { allEntries, chatSetup, openChat, toolsNamed, waitFor } from "../../../support/chat-support.ts";
import { addHooks, addSection, addTask, addTool } from "../../../support/harness-support.ts";
import { viewHistory } from "../../../support/live-support.ts";
import { ControlledStorage, context } from "../../../support/session-support.ts";
import { type Deferred, deferred } from "../../../support/task-support.ts";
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
	summary,
	text,
	turn,
	user,
	userText,
} from "./compaction-test-support.ts";

describe("compaction estimates and interactions", () => {
	for (const clock of ["real", "fixed"] as const) {
		it(`ignores usage measured before a summary placed mid-run (${clock} clock)`, async () => {
			const setup = chatSetup({ models: [{ id: "faux-1", contextWindow: 2000, maxTokens: 900 }] });
			if (clock === "fixed") setup.now = () => 1_000;
			const chat = await open({ contextWindow: 2000 }, setup);
			const toolGate = deferred();
			const toolReached = deferred();
			addTool(
				chat.setup.registry,
				defineTool({
					name: "slow",
					description: "slow",
					parameters: obj({}),
					execute: async () => {
						toolReached.resolve();
						await toolGate.promise;
						return { output: [{ type: "text", text: text("result", 200) }] };
					},
				}),
			);
			await chat.root.configure({ tools: toolsNamed(chat.setup, "slow") }, context);
			await turn(chat, text("u1", 220), text("a1", 220));
			await turn(chat, text("u2", 220), text("a2", 220));
			await turn(chat, text("u3", 220), text("a3", 220));
			// Background at 900, blocking at 1500: the tool call's usage plus its result would cross 1500.
			chat.setup.settings.compaction = { ...BACKGROUND, backgroundTokens: 600 };
			// The request starts a background compaction; its tool call's usage measures the whole context.
			chat.faux.agent.push(fauxAssistantMessage([fauxToolCall("slow", {})], { stopReason: "toolUse" }));
			chat.faux.agent.push(answer("done"));
			const summaryGate = deferred();
			const summaryReached = deferred();
			chat.faux.summaries.push(gated(summaryGate, summary(), summaryReached));
			const input = await chat.root.submit({ type: "input", content: text("u4", 50) }, context);
			await Promise.all([toolReached.promise, summaryReached.promise]);
			const [background] = await compactionTasks(chat);
			summaryGate.resolve();
			// Queued: the run is busy in its tool round.
			const queued = await result(chat, background!.id as TaskId<CompactionResult>);
			const submissionId = queued.status === "completed" ? queued.result.submissionId! : undefined;
			expect((await (await chat.harness.submission(submissionId!, context))!.status(context)).status).toBe("queued");
			toolGate.resolve();
			expect((await input.wait(context)).status).toBe("done");
			// The summary landed at postTools; the successor saw a small context and did not compact again.
			expect(chat.faux.summaryRequests).toHaveLength(1);
			expect(await compactionTasks(chat)).toEqual([]);
			expect(firstUserText(chat.faux.agentRequests.at(-1)!.messages)).toContain("SUMMARY");
			await chat.harness.close(context);
		});
	}

	it("rebaselines the system prompt over kept system deltas", async () => {
		const chat = await open();
		let mood = "cheerful";
		addSection(chat.setup.registry, "mood", () => mood, { tag: false });
		await turn(chat, text("u1", 100), text("a1", 100));
		await turn(chat, text("u2", 100), text("a2", 100));
		mood = "terse";
		await turn(chat, text("u3", 100), text("a3", 100));
		chat.setup.settings.compaction = { ...MANUAL, keepRecentTokens: 250 };
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		// The kept range holds the delta for the terse mood; the next request has one complete baseline.
		expect((await chat.root.context(context)).entries.some((record) => record.kind === "nycode.system")).toBe(true);
		await turn(chat, "next", "ok");
		const systems = chat.faux.agentRequests.at(-1)!.messages.filter((message) => message.role === "system");
		expect(systems).toHaveLength(1);
		expect(systems[0]).toMatchObject({ sections: { preamble: "You are helpful.", mood: "terse" } });
		await chat.harness.close(context);
	});

	it("summarizes a replaced entry's replacement and shows it to the hook", async () => {
		const chat = await open();
		await history(chat);
		const [u1] = await allEntries(chat.root);
		await chat.root.submit(
			{
				type: "write",
				entry: {
					kind: "app.redact",
					edits: [
						{
							target: u1!.id,
							action: "replace",
							messages: [{ role: "user", content: "REDACTED", timestamp: 0 }],
						},
					],
				},
			},
			context,
		);
		let messages: readonly Message[] = [];
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: (compaction) => {
				messages = compaction.messages;
				return undefined;
			},
		});
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		expect(firstUserText(messages)).toBe("REDACTED");
		expect(userText(chat.faux.summaryRequests[0]!.messages[1])).toContain("[User]: REDACTED");
		await chat.harness.close(context);
	});

	it("compacts a fork whose cut falls on a parent entry", async () => {
		const chat = await open();
		await history(chat);
		const entries = await allEntries(chat.root);
		const fork = await chat.root.fork(entries.at(-1)!.id, { ownership: { kind: "ownerless" } }, context);
		chat.faux.summaries.push(summary());
		const outcome = await result(chat, await fork.compact(undefined, context));
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect((await (await chat.harness.submission(submissionId!, context))!.wait(context)).status).toBe("done");
		const u3 = entries.find((record) => userText(record.model?.[0]).startsWith("u3"))!;
		const view = await fork.context(context);
		expect(view.head).toMatchObject({ kind: "nycode.compaction", head: u3.id, conversationId: fork.id });
		expect(view.messages.slice(1).map(userText)).toEqual([text("u3", 100), text("a3", 100)]);
		// The parent is untouched.
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		// The fork's view shows the parent entries in ID order, the summary after them, its head on a parent entry.
		const watch = await fork.watch(context);
		expect(watch.value.entries).toEqual(await allEntries(fork));
		expect(watch.value.entries.at(-1)).toEqual(view.head);
		expect(watch.value.entries.some((entry) => entry.id === u3.id)).toBe(true);
		await watch.stop();
		await chat.harness.close(context);
	});

	it("settles stale in a fork reset while it summarizes", async () => {
		const chat = await open();
		await history(chat);
		const entries = await allEntries(chat.root);
		const fork = await chat.root.fork(entries.at(-1)!.id, { ownership: { kind: "ownerless" } }, context);
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		const id = await fork.compact(undefined, context);
		await reached.promise;
		await fork.reset(undefined, context);
		gate.resolve();
		const outcome = await result(chat, id);
		const submission = (await chat.harness.submission(
			(outcome.status === "completed" ? outcome.result.submissionId : undefined)!,
			context,
		))!;
		expect(await submission.status(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		expect((await fork.context(context)).head?.kind).toBe("nycode.reset");
		await chat.harness.close(context);
	});

	it("places an older queued summary and the current one together when idle admission drains the inbox", async () => {
		const chat = await open();
		await history(chat);
		const gate = deferred();
		const reached = deferred();
		chat.faux.agent.push(gated(gate, failure("bad request"), reached));
		const failed = await chat.root.submit({ type: "input", content: "fails" }, context);
		await reached.promise;
		chat.faux.summaries.push(summary("OLDER"));
		const older = await result(chat, await chat.root.compact(undefined, context));
		gate.resolve();
		await failed.wait(context);
		// Idle now, with the older summary still queued; the current one queues behind it and a final boundary runs.
		chat.faux.summaries.push(summary("CURRENT"));
		const current = await result(chat, await chat.root.compact(undefined, context));
		const statuses = [];
		for (const outcome of [older, current]) {
			const id = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
			statuses.push((await (await chat.harness.submission(id!, context))!.status(context)).status);
		}
		expect(statuses).toEqual(["done", "done"]);
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("CURRENT");
		await chat.harness.close(context);
	});

	it("places a hook's summary and holds while work the hook created runs", async () => {
		const chat = await open();
		const childGate = deferred();
		const Child = defineChildTask(childGate);
		addTask(chat.setup.registry, Child);
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: async (_compaction, api, hookContext) => {
				await chat.harness.commit(async (tx) => {
					await tx.createTask(
						Child,
						{},
						{ ownership: { kind: "task", taskId: api.taskId }, conversationId: chat.root.id },
					);
				}, hookContext);
				return { kind: "summary", summary: "HOOK" };
			},
		});
		await history(chat);
		const id = await chat.root.compact(undefined, context);
		await waitFor(async () => (await chat.harness.getTask(id, context))?.state.status === "completing");
		// The summary and the status removal landed at the hold.
		expect((await kinds(chat.root)).at(-1)).toBe("nycode.compaction");
		expect((await live(chat)).compactions).toBeUndefined();
		childGate.resolve();
		expect((await result(chat, id)).status).toBe("completed");
		await chat.harness.close(context);
	});

	it("removes the status of a faulted compaction", async () => {
		const chat = await open();
		await history(chat);
		const getModel = chat.setup.models.getModel.bind(chat.setup.models);
		chat.setup.models.getModel = () => {
			throw new Error("models broke");
		};
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		chat.setup.models.getModel = getModel;
		expect(outcome).toMatchObject({ status: "faulted", error: { message: "models broke" } });
		expect((await live(chat)).compactions).toBeUndefined();
		await chat.harness.close(context);
	});
});

function defineChildTask(gate: Deferred) {
	return defineTask<Record<string, never>, { phase: "run" }, null>({
		name: "test.child",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (_task, runtime, taskContext) => {
				await gate.promise;
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
					taskContext,
				);
			},
		},
		abort: async (_task, runtime, taskContext) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext);
		},
	});
}

describe("compaction and the inbox", () => {
	async function queuedSummary(chat: Chat, content = "SUMMARY") {
		chat.faux.summaries.push(summary(content));
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		return (await chat.harness.submission(
			(outcome.status === "completed" ? outcome.result.submissionId : undefined)!,
			context,
		))!;
	}

	async function busy(chat: Chat, reply = answer("done")) {
		const gate = deferred();
		const reached = deferred();
		chat.faux.agent.push(gated(gate, reply, reached));
		const input = await chat.root.submit({ type: "input", content: "busy" }, context);
		await reached.promise;
		return { input, release: () => gate.resolve() };
	}

	it("places a reset queued after the summary last, and makes a summary queued after a reset stale", async () => {
		for (const order of ["summary first", "reset first"] as const) {
			const chat = await open();
			await history(chat);
			const run = await busy(chat);
			let submission: Awaited<ReturnType<typeof queuedSummary>>;
			if (order === "summary first") {
				submission = await queuedSummary(chat);
				await chat.root.reset(undefined, context);
			} else {
				await chat.root.reset(undefined, context);
				submission = await queuedSummary(chat);
			}
			run.release();
			await run.input.wait(context);
			const settled = await submission.wait(context);
			expect(settled.status).toBe(order === "summary first" ? "done" : "unanswered");
			expect((await kinds(chat.root)).at(-1)).toBe("nycode.reset");
			expect((await chat.root.context(context)).head?.kind).toBe("nycode.reset");
			await chat.harness.close(context);
		}
	});

	it("places a summary left queued by a failed run at the next submission, before its input", async () => {
		const chat = await open();
		await history(chat);
		const run = await busy(chat, failure("bad request"));
		const submission = await queuedSummary(chat);
		run.release();
		expect((await run.input.wait(context)).status).toBe("unanswered");
		expect((await submission.status(context)).status).toBe("queued");
		await turn(chat, "again", "ok");
		expect((await submission.status(context)).status).toBe("done");
		const request = chat.faux.agentRequests.at(-1)!.messages;
		expect(firstUserText(request)).toContain("SUMMARY");
		expect(request.map(userText)).toContain("again");
		await chat.harness.close(context);
	});

	it("keeps the full retry budget after an overflow compaction", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = { ...MANUAL, enabled: true };
		chat.faux.summaries.push(summary());
		chat.faux.agent.push(
			failure("prompt is too long"),
			failure("overloaded"),
			failure("overloaded"),
			answer("finally"),
		);
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect((await input.wait(context)).status).toBe("done");
		await chat.harness.close(context);
	});

	it("loses an application edit placed while a compaction summarizes (spec §12)", async () => {
		const chat = await open();
		await history(chat);
		const [u1] = await allEntries(chat.root);
		const gate = deferred();
		const reached = deferred();
		chat.faux.summaries.push(gated(gate, summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		const edit = { target: u1!.id, action: "replace", messages: [user("REDACTED")] } as const;
		await chat.root.submit({ type: "write", entry: { kind: "app.redact", edits: [edit] } }, context);
		gate.resolve();
		await result(chat, id);
		// The summary was made from the unredacted entry, and the edit's target left the range.
		expect(userText(chat.faux.summaryRequests[0]!.messages[1])).toContain("[User]: u1 ");
		expect((await chat.root.context(context)).messages.map(userText)).not.toContain("REDACTED");
		await chat.harness.close(context);
	});

	it("appends the summary to the conversation view in place, its head on a kept entry", async () => {
		const chat = await open();
		await history(chat);
		const watch = await chat.root.watch(context);
		const before = watch.value.entries;
		watch.start(async () => {});
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		await waitFor(() => watch.value.entries.at(-1)?.kind === "nycode.compaction");
		// Nothing leaves the window: the summary is appended where it was written.
		expect(watch.value.entries.slice(0, before.length)).toEqual(before);
		expect(watch.value.entries).toEqual(await allEntries(chat.root));
		const head = (await chat.root.context(context)).head!;
		expect(watch.value.entries.at(-1)).toEqual(head);
		expect(watch.value.entries.some((entry) => entry.id === head.head)).toBe(true);
		await watch.stop();
		await chat.harness.close(context);
	});
});

describe("compaction edge cases", () => {
	it("keeps the one-compaction limit through a retry backoff", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		let asked = 0;
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: () => {
				asked++;
				return { kind: "decline" };
			},
		});
		chat.faux.agent.push(failure("overloaded"));
		await turn(chat, text("u4", 200), "a4");
		// One blocking compaction, declined; the retried preparation, still above the threshold, started no other.
		expect(asked).toBe(1);
		expect(chat.faux.agentRequests).toHaveLength(5);
		await chat.harness.close(context);
	});

	it("does not start a background compaction when a manual one was admitted during preparation", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		const rendering = deferred();
		const release = deferred();
		let hold = true;
		addSection(chat.setup.registry, "slow", async () => {
			if (hold) {
				hold = false;
				rendering.resolve();
				await release.promise;
			}
			return "slow";
		});
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		chat.faux.agent.push(answer("a4"));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		await rendering.promise;
		const manual = await chat.root.compact(undefined, context);
		await reached.promise;
		release.resolve();
		expect((await input.wait(context)).status).toBe("done");
		expect((await compactionTasks(chat)).map((task) => task.id)).toEqual([manual]);
		// A background compaction would have sent its own summarization request.
		expect(chat.faux.summaryRequests).toHaveLength(1);
		await chat.harness.abortTask(manual, context);
		await chat.harness.close(context);
	});

	it("starts no background compaction after a blocking one in the same generation", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		// Blocking at 1500, background at 200: the kept part stays above the background threshold.
		chat.setup.settings.compaction = { ...BACKGROUND, backgroundTokens: 1300, keepRecentTokens: 400 };
		chat.faux.summaries.push(summary());
		await turn(chat, text("u4", 1000), "a4");
		expect(chat.faux.summaryRequests).toHaveLength(1);
		expect(await compactionTasks(chat)).toEqual([]);
		await chat.harness.close(context);
	});

	it("fails the run when its blocking compaction faults, and records the fault", async () => {
		const chat = await open({ contextWindow: 1000 });
		await history(chat);
		chat.setup.settings.compaction = BLOCKING;
		const completeSimple = chat.setup.models.completeSimple.bind(chat.setup.models);
		chat.setup.models.completeSimple = () => {
			throw new Error("no credentials");
		};
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		expect(await input.wait(context)).toMatchObject({
			status: "unanswered",
			reason: "model_error",
			detail: "Compaction failed: no credentials",
		});
		chat.setup.models.completeSimple = completeSimple;
		expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
		const state = await live(chat);
		expect(state.compactions).toBeUndefined();
		expect(state.compactionFailure).toMatchObject({ trigger: "threshold", error: "no credentials" });
		await chat.harness.close(context);
	});

	it("fails an overflow run with its text when its compaction is aborted directly or itself overflows", async () => {
		for (const how of ["abort", "overflow"] as const) {
			const chat = await open();
			await history(chat);
			chat.setup.settings.compaction = { ...MANUAL, enabled: true };
			const reached = deferred();
			if (how === "abort") chat.faux.summaries.push(gated(deferred(), summary(), reached));
			else chat.faux.summaries.push(failure("prompt is too long for the summary"));
			chat.faux.agent.push(failure(OVERFLOW));
			const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
			if (how === "abort") {
				await reached.promise;
				const [child] = await compactionTasks(chat);
				await chat.harness.abortTask(child!.id, context);
			}
			expect(await input.wait(context)).toMatchObject({
				status: "unanswered",
				reason: "model_error",
				detail: OVERFLOW,
			});
			expect((await live(chat)).compactions).toBeUndefined();
			await chat.harness.close(context);
		}
	});

	it("treats a length stop as an ordinary answer, not an overflow", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = { ...MANUAL, enabled: true };
		chat.faux.agent.push(fauxAssistantMessage("cut short", { stopReason: "length", errorMessage: OVERFLOW }));
		const input = await chat.root.submit({ type: "input", content: "go" }, context);
		expect((await input.wait(context)).status).toBe("done");
		expect(chat.faux.summaryRequests).toHaveLength(0);
		await chat.harness.close(context);
	});

	it("places a summary at once in the commit that ends its compaction", async () => {
		const chat = await open();
		await history(chat);
		const views = await viewHistory(chat.harness, chat.root.id);
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		views.detach();
		const states = views.live();
		const listed = states.findIndex((state) => state.compactions !== undefined);
		const ended = states.findIndex((state, index) => index > listed && state.compactions === undefined);
		const before = views.views[ended - 1]!;
		const after = views.views[ended]!;
		expect(after.entries.slice(before.entries.length).map((entry) => entry.kind)).toEqual(["nycode.compaction"]);
		await chat.harness.close(context);
	});

	it("lists a background compaction in the preparation commit, with the entries it appends", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		const views = await viewHistory(chat.harness, chat.root.id);
		// A new section makes the preparation commit append a system entry next to the compaction's status.
		addSection(chat.setup.registry, "extra", () => "extra");
		chat.faux.summaries.push(gated(deferred(), summary()));
		await turn(chat, text("u4", 100), "a4");
		await waitFor(async () => (await live(chat)).compactions !== undefined);
		views.detach();
		const started = views.live().findIndex((state) => state.compactions !== undefined);
		const appended = views.views[started]!.entries.slice(views.views[started - 1]!.entries.length);
		expect(appended.map((entry) => entry.kind)).toEqual(["nycode.system"]);
		await chat.harness.abortTask((await compactionTasks(chat))[0]!.id, context);
		await chat.harness.close(context);
	});

	it("keeps a background summary queued through a retry backoff while a blocking compaction wins", async () => {
		const chat = await open({ contextWindow: 2000 });
		await history(chat);
		chat.setup.settings.compaction = BACKGROUND;
		chat.setup.settings.retry = { enabled: true, maxRetries: 2, baseDelayMs: 300 };
		const summaryGate = deferred();
		const summaryReached = deferred();
		chat.faux.summaries.push(gated(summaryGate, summary("BACKGROUND"), summaryReached));
		chat.faux.summaries.push(summary("BLOCKING"));
		const failed = deferred();
		chat.faux.agent.push(async () => {
			failed.resolve();
			return failure("overloaded");
		});
		chat.faux.agent.push(answer("a4"));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		await Promise.all([failed.promise, summaryReached.promise]);
		// During the backoff: the background summary queues, and the thresholds drop so the retry blocks.
		await waitFor(async () => (await live(chat)).generation?.retry !== undefined);
		const [background] = await compactionTasks(chat);
		summaryGate.resolve();
		const queued = await result(chat, background!.id as TaskId<CompactionResult>);
		const submission = (await chat.harness.submission(
			(queued.status === "completed" ? queued.result.submissionId : undefined)!,
			context,
		))!;
		expect((await submission.status(context)).status).toBe("queued");
		chat.setup.settings.compaction = { ...BACKGROUND, reserveTokens: 1500, keepRecentTokens: 50 };
		expect((await input.wait(context)).status).toBe("done");
		expect(firstUserText(chat.faux.agentRequests.at(-1)!.messages)).toContain("BLOCKING");
		expect(await submission.wait(context)).toMatchObject({ status: "unanswered", reason: "stale" });
		await chat.harness.close(context);
	});

	it("summarizes the previous summary in a second compaction", async () => {
		const chat = await open();
		await history(chat);
		chat.faux.summaries.push(summary("FIRST"));
		await result(chat, await chat.root.compact(undefined, context));
		await turn(chat, text("u4", 100), text("a4", 100));
		await turn(chat, text("u5", 100), text("a5", 100));
		chat.faux.summaries.push(summary("SECOND"));
		await result(chat, await chat.root.compact(undefined, context));
		const prompt = userText(chat.faux.summaryRequests[1]!.messages[1]);
		expect(prompt).toMatch(/^<conversation>\n\[User\]: The conversation history before this point was compacted/);
		expect(prompt).toContain("FIRST");
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("SECOND");
		await chat.harness.close(context);
	});

	it("leaves no usage, submission, or summary when the classifying commit fails, which fails the Harness", async () => {
		const storage = new ControlledStorage();
		const chat = await open({ storage });
		await history(chat);
		const usage = async () => (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"];
		const before = await usage();
		const failure = new Error("disk gone");
		chat.faux.summaries.push(async () => {
			storage.failNextCommit(failure);
			return summary();
		});
		const id = await chat.root.compact(undefined, context);
		expect(await chat.harness.closed).toEqual({ kind: "failed", error: failure });
		await chat.harness.close(context);
		// Nothing of the failed commit landed: the task is still live, without usage, entry, or submission.
		storage.reopen();
		expect(await storage.submissionByRequest(chat.root.id, `compaction:${id}`, context)).toBeUndefined();
		expect((await storage.task(id, context))?.state.status).not.toBe("terminal");
		const reopened = await openChat(storage, chat.setup);
		expect((await reopened.harness.snapshot(UsageDoc, reopened.root.id, context))!.models["faux/faux-1"]).toEqual(
			before,
		);
		expect((await kinds(reopened.root)).includes("nycode.compaction")).toBe(false);
		await reopened.harness.close(context);
	});
});
