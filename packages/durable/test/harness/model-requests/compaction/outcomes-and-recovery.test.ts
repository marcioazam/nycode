// Compaction outcomes, live status, and recovery.

import { DatabaseSync } from "node:sqlite";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@nycode/ai";
import { CompactionTask, defineTool, type EntryRecord, type LiveState, ProviderDoc, UsageDoc } from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { allEntries, type ChatSetup, chatSetup, openChat, toolsNamed, waitFor } from "../../../support/chat-support.ts";
import { addHooks, addSection, addTool } from "../../../support/harness-support.ts";
import { viewHistory } from "../../../support/live-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, deferred } from "../../../support/task-support.ts";
import {
	answer,
	BLOCKING,
	type Chat,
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
	type Script,
	script,
	sqlitePath,
	summary,
	text,
	turn,
	userText,
} from "./compaction-test-support.ts";

describe("compaction outcomes", () => {
	it("completes without a summary when there is nothing to compact", async () => {
		const chat = await open();
		await turn(chat, "hi", "hello");
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		expect(outcome).toEqual({ status: "completed", result: {} });
		expect(chat.faux.summaryRequests).toHaveLength(0);
		expect((await live(chat)).compactions).toBeUndefined();
		await chat.harness.close(context);
	});

	it("asks beforeCompact: the first decision wins, a throw is reported and skipped", async () => {
		const chat = await open();
		const seen: unknown[] = [];
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: () => {
				throw new Error("hook broke");
			},
		});
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: (compaction) => {
				seen.push(compaction);
				return { kind: "summary", summary: "FROM HOOK" };
			},
		});
		addHooks(chat.setup.registry, CompactionTask, { beforeCompact: () => ({ kind: "decline" }) });
		await history(chat);
		const outcome = await result(chat, await chat.root.compact("why", context));
		expect(outcome.status).toBe("completed");
		expect(chat.faux.summaryRequests).toHaveLength(0);
		expect(firstUserText((await chat.root.context(context)).messages)).toContain("<summary>\nFROM HOOK\n</summary>");
		expect(chat.setup.reports).toEqual([expect.objectContaining({ message: "hook broke" })]);
		const compaction = seen[0] as { entries: EntryRecord[]; messages: Message[]; firstKept: number };
		expect(compaction).toMatchObject({ reason: "manual", instructions: "why" });
		expect(compaction.entries.map((record) => record.kind)).toEqual([
			"nycode.user",
			"nycode.system",
			"nycode.assistant",
			"nycode.user",
			"nycode.assistant",
		]);
		expect(compaction.messages.filter((message) => message.role !== "system").map(userText)).toEqual([
			text("u1", 100),
			text("a1", 100),
			text("u2", 100),
			text("a2", 100),
		]);
		await chat.harness.close(context);
	});

	it("completes without a summary when a hook declines", async () => {
		const chat = await open();
		addHooks(chat.setup.registry, CompactionTask, { beforeCompact: () => ({ kind: "decline" }) });
		await history(chat);
		expect(await result(chat, await chat.root.compact(undefined, context))).toEqual({
			status: "completed",
			result: {},
		});
		expect(chat.faux.summaryRequests).toHaveLength(0);
		await chat.harness.close(context);
	});

	it("fails with no_model without a configured model", async () => {
		const chat = await open();
		await history(chat);
		await chat.root.configure({ model: null }, context);
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		expect(outcome).toMatchObject({ status: "failed", error: { detail: { reason: "no_model" } } });
		expect((await live(chat)).compactions).toBeUndefined();
		await chat.harness.close(context);
	});

	/** Input tokens a compaction added to the ledger. */
	async function compactionInput(chat: Chat, run: () => Promise<unknown>): Promise<number> {
		const input = async () =>
			(await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!.input;
		const before = await input();
		await run();
		return (await input()) - before;
	}

	it("retries a retryable error with the pinned request and counts every attempt once", async () => {
		const single = await open();
		await history(single);
		await single.root.configure({ thinkingLevel: "high" }, context);
		single.faux.summaries.push(summary());
		const once = await compactionInput(single, async () =>
			result(single, await single.root.compact(undefined, context)),
		);
		expect(once).toBeGreaterThan(0);
		await single.harness.close(context);

		const chat = await open();
		await history(chat);
		await chat.root.configure({ thinkingLevel: "high" }, context);
		chat.setup.settings.stream = { timeoutMs: 1234, deferred: true };
		chat.faux.summaries.push(async () => {
			// Changed during the attempt: the retry still uses the pinned request.
			await chat.root.configure({ thinkingLevel: "low" }, context);
			chat.setup.settings.stream = { timeoutMs: 1 };
			return failure("overloaded");
		});
		chat.faux.summaries.push(summary());
		const twice = await compactionInput(chat, async () => {
			expect((await result(chat, await chat.root.compact(undefined, context))).status).toBe("completed");
		});
		expect(chat.faux.summaryRequests).toHaveLength(2);
		expect(twice).toBe(2 * once);
		const sessionId = (await chat.harness.snapshot(ProviderDoc, chat.root.id, context))!.sessionId;
		for (const request of chat.faux.summaryRequests) {
			expect(request.options).toMatchObject({
				reasoning: "high",
				timeoutMs: 1234,
				cacheRetention: "none",
				sessionId,
			});
			expect(request.options?.deferred).toBeUndefined();
		}
		await chat.harness.close(context);
	});

	it("adds no usage when a hook declines or supplies the summary", async () => {
		for (const decision of [{ kind: "decline" } as const, { kind: "summary", summary: "HOOK" } as const]) {
			const chat = await open();
			addHooks(chat.setup.registry, CompactionTask, { beforeCompact: () => decision });
			await history(chat);
			expect(
				await compactionInput(chat, async () => result(chat, await chat.root.compact(undefined, context))),
			).toBe(0);
			await chat.harness.close(context);
		}
	});

	it("caps maxTokens at the model's output limit and sends no tools", async () => {
		const chat = await open();
		addTool(
			chat.setup.registry,
			defineTool({
				name: "read",
				description: "read",
				parameters: obj({}),
				execute: async () => ({ output: [] }),
			}),
		);
		await chat.root.configure({ tools: toolsNamed(chat.setup, "read") }, context);
		await history(chat);
		chat.setup.settings.compaction = { ...MANUAL, reserveTokens: 2000 };
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		const request = chat.faux.summaryRequests[0]!;
		// 0.8 * 2000 = 1600, above the model's 900.
		expect(request.options?.maxTokens).toBe(900);
		expect(request.messages).toHaveLength(2);
		expect(request.messages.some((message) => message.role === "system" && message.toolsAdded !== undefined)).toBe(
			false,
		);
		await chat.harness.close(context);
	});

	for (const [name, response, message] of [
		["retries run out", failure("overloaded"), "Summarization failed: overloaded"],
		["a non-retryable error", failure("bad request"), "Summarization failed: bad request"],
		[
			"a length stop",
			fauxAssistantMessage("partial", { stopReason: "length" }),
			"Summarization hit the token limit; the summary is incomplete",
		],
		[
			"a tool call",
			fauxAssistantMessage([fauxToolCall("read", {})], { stopReason: "stop" }),
			"Summarization attempted to call a tool",
		],
		["empty text", answer("  "), "Summarization produced no text"],
	] as const) {
		it(`fails with model_error on ${name}`, async () => {
			const chat = await open();
			await history(chat);
			for (let index = 0; index < 3; index++) chat.faux.summaries.push(response);
			const outcome = await result(chat, await chat.root.compact(undefined, context));
			expect(outcome).toMatchObject({ status: "failed", error: { message, detail: { reason: "model_error" } } });
			// The retry policy allows two retries after the first attempt.
			expect(chat.faux.summaryRequests).toHaveLength(name === "retries run out" ? 3 : 1);
			expect((await live(chat)).compactions).toBeUndefined();
			expect((await kinds(chat.root)).includes("nycode.compaction")).toBe(false);
			await chat.harness.close(context);
		});
	}
});

describe("compaction live status", () => {
	it("lists a compaction from start to end, with its retry backoff in a late joiner's view", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.retry = { enabled: true, maxRetries: 2, baseDelayMs: 60_000 };
		const views = await viewHistory(chat.harness, chat.root.id);
		chat.faux.summaries.push(failure("overloaded"));
		const id = await chat.root.compact(undefined, context);
		await waitFor(async () => (await live(chat)).compactions?.[0]?.retry !== undefined);
		const late = await chat.root.watch(context);
		expect((late.value.docs["nycode.live"] as LiveState).compactions).toEqual([
			{
				taskId: id,
				trigger: "manual",
				blocking: false,
				attempt: 1,
				retry: { at: expect.any(Number), error: "overloaded" },
			},
		]);
		await late.stop();
		await chat.harness.abortTask(id, context);
		await waitFor(async () => (await live(chat)).compactions === undefined);
		views.detach();
		const listed = views.live().flatMap((state) => state.compactions ?? []);
		expect(listed[0]).toEqual({ taskId: id, trigger: "manual", blocking: false, attempt: 1 });
		// An abort is not a failure.
		expect(views.live().at(-1)!.compactionFailure).toBeUndefined();
		await chat.harness.close(context);
	});

	it("lists concurrent compactions in task ID order", async () => {
		const chat = await open();
		await history(chat);
		const first = deferred();
		const second = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), first), gated(deferred(), summary(), second));
		const a = await chat.root.compact(undefined, context);
		const b = await chat.root.compact(undefined, context);
		await Promise.all([first.promise, second.promise]);
		expect((await live(chat)).compactions?.map((status) => status.taskId)).toEqual([a, b]);
		await chat.root.abort(context);
		expect((await live(chat)).compactions).toBeUndefined();
		await chat.harness.close(context);
	});
});

// ─── Recovery ─────────────────────────────────────────────────────────────

describe("compaction recovery", () => {
	async function reopen(path: string, setup: ChatSetup, faux: Script): Promise<Chat> {
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		harness.resume();
		return { harness, root, setup, faux };
	}

	async function first(path: string) {
		const setup = chatSetup();
		addSection(setup.registry, "preamble", () => "You are helpful.", { tag: false });
		const faux = script(setup);
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		setup.settings.compaction = MANUAL;
		setup.settings.retry = { enabled: true, maxRetries: 2, baseDelayMs: 1 };
		harness.resume();
		const chat = { harness, root, setup, faux };
		await history(chat);
		return chat;
	}

	it("repeats nothing after reopen once the summary is placed", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		const entries = await allEntries(chat.root);
		const usage = await chat.harness.snapshot(UsageDoc, chat.root.id, context);
		await chat.harness.close(context);
		chat = await reopen(path, chat.setup, chat.faux);
		await chat.harness.waitForIdle(context);
		expect(chat.faux.summaryRequests).toHaveLength(1);
		expect(await allEntries(chat.root)).toEqual(entries);
		expect(await chat.harness.snapshot(UsageDoc, chat.root.id, context)).toEqual(usage);
		const inspection = await chat.harness.inspect(context);
		expect([inspection.tasks, inspection.submissions]).toEqual([[], []]);
		await chat.harness.close(context);
	});

	it("fails an overflow run with its text when its compaction fails after reopen", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		chat.setup.settings.compaction = { ...MANUAL, enabled: true };
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		chat.faux.agent.push(failure(OVERFLOW));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		await reached.promise;
		const generation = (await live(chat)).run!.taskId;
		expect((await chat.harness.getTask(generation, context))?.state).toMatchObject({
			status: "waiting",
			checkpoint: { phase: "prepare", overflow: OVERFLOW },
		});
		await chat.harness.close(context);
		chat = await reopen(path, chat.setup, chat.faux);
		chat.faux.summaries.push(failure("bad request"));
		const settled = await (await chat.harness.submission(input.id, context))!.wait(context);
		expect(settled).toMatchObject({ status: "unanswered", reason: "model_error", detail: OVERFLOW });
		await chat.harness.close(context);
	});

	it("reruns select and its hook after a crash in select", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		let calls = 0;
		const reached = deferred();
		addHooks(chat.setup.registry, CompactionTask, {
			beforeCompact: async (_compaction, _api, hookContext) => {
				calls++;
				if (calls === 1) {
					reached.resolve();
					await aborted(hookContext.abortSignal!);
				}
				return undefined;
			},
		});
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		await chat.harness.close(context);
		chat = await reopen(path, chat.setup, chat.faux);
		chat.faux.summaries.push(summary());
		expect((await result(chat, id)).status).toBe("completed");
		expect(calls).toBe(2);
		await chat.harness.close(context);
	});

	it("resends an interrupted summarization once and counts only the answered attempt", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		const id = await chat.root.compact(undefined, context);
		await reached.promise;
		const usageBefore = (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!;
		expect((await chat.harness.getTask(id, context))?.state).toMatchObject({ checkpoint: { phase: "summarize" } });
		await chat.harness.close(context);
		chat = await reopen(path, chat.setup, chat.faux);
		chat.faux.summaries.push(summary());
		expect((await result(chat, id)).status).toBe("completed");
		expect(chat.faux.summaryRequests).toHaveLength(2);
		const [, resent] = chat.faux.summaryRequests;
		expect(resent!.messages).toEqual(
			chat.faux.summaryRequests[0]!.messages.map((message) => ({ ...message, timestamp: expect.any(Number) })),
		);
		const usage = (await chat.harness.snapshot(UsageDoc, chat.root.id, context))!.models["faux/faux-1"]!;
		expect(usage.input).toBeGreaterThan(usageBefore.input);
		expect(usage.output - usageBefore.output).toBe(2);
		await chat.harness.close(context);
	});

	it("resumes a retry backoff after reopen", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		let now = Date.now();
		chat.setup.now = () => now;
		chat.setup.settings.retry = { enabled: true, maxRetries: 2, baseDelayMs: 60_000 };
		chat.faux.summaries.push(failure("overloaded"));
		const id = await chat.root.compact(undefined, context);
		await waitFor(async () => (await chat.harness.getTask(id, context))?.state.status === "sleeping");
		const until = now + 60_000;
		expect((await chat.harness.getTask(id, context))?.state).toMatchObject({
			status: "sleeping",
			checkpoint: { phase: "retry", attempt: 1, until },
			until,
		});
		await chat.harness.close(context);
		// Earlier versions slept inside a running `retry` phase: reopened before its time, it sleeps again.
		const database = new DatabaseSync(path);
		database
			.prepare(
				"UPDATE tasks SET status = 'running', record = json_set(json_remove(record, '$.state.until'), '$.state.status', 'running') WHERE id = ?",
			)
			.run(id);
		database.close();
		chat = await reopen(path, chat.setup, chat.faux);
		await waitFor(async () => (await chat.harness.getTask(id, context))?.state.status === "sleeping");
		expect(chat.faux.summaryRequests).toHaveLength(1);
		await chat.harness.close(context);
		now += 120_000;
		chat = await reopen(path, chat.setup, chat.faux);
		chat.faux.summaries.push(summary());
		expect((await result(chat, id)).status).toBe("completed");
		expect(chat.faux.summaryRequests).toHaveLength(2);
		await chat.harness.close(context);
	});

	it("keeps a generation waiting on its blocking compaction across reopen", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		const setup = chat.setup;
		const reached = deferred();
		chat.faux.summaries.push(gated(deferred(), summary(), reached));
		// The faux model window is 128k; this blocking threshold needs a small context window.
		chat.setup.settings.compaction = { ...BLOCKING, reserveTokens: 128_000 - 700 };
		const input = await chat.root.submit({ type: "input", content: text("u4", 200) }, context);
		await reached.promise;
		await chat.harness.close(context);
		chat = await reopen(path, setup, chat.faux);
		chat.faux.summaries.push(summary());
		chat.faux.agent.push(answer("a4"));
		expect((await (await chat.harness.submission(input.id, context))!.wait(context)).status).toBe("done");
		expect((await kinds(chat.root)).slice(-3)).toEqual(["nycode.compaction", "nycode.system", "nycode.assistant"]);
		await chat.harness.close(context);
	});

	it("keeps a queued summary across reopen and places it at the next boundary", async () => {
		const path = await sqlitePath();
		let chat = await first(path);
		const reached = deferred();
		chat.faux.agent.push(gated(deferred(), answer("never"), reached));
		const input = await chat.root.submit({ type: "input", content: "busy" }, context);
		await reached.promise;
		chat.faux.summaries.push(summary());
		const outcome = await result(chat, await chat.root.compact(undefined, context));
		await chat.harness.close(context);
		chat = await reopen(path, chat.setup, chat.faux);
		chat.faux.agent.push(answer("answered"));
		expect((await (await chat.harness.submission(input.id, context))!.wait(context)).status).toBe("done");
		const submissionId = outcome.status === "completed" ? outcome.result.submissionId! : undefined;
		expect((await (await chat.harness.submission(submissionId!, context))!.wait(context)).status).toBe("done");
		await chat.harness.close(context);
	});
});
