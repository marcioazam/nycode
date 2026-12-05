// afterRun: requested tasks, history reads, cut-off finishes, follow-ups, forks, restart and turn limits; endRun.

import { fauxAssistantMessage } from "@nycode/ai";
import type { Draft } from "@nycode/chord/delta";
import {
	CompactionTask,
	defineExtension,
	defineTask,
	defineTool,
	GenerationTask,
	hook,
	hookTask,
	InboxDoc,
	LiveDoc,
	type LiveState,
	MemoryStorage,
	type TaskId,
	type Tx,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { endRun } from "../../../../src/harness/documents/live.ts";
import { allEntries, chatSetup, openChat, textOf } from "../../../support/chat-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, completed, type Deferred, deferred, eventually, settled } from "../../../support/task-support.ts";
import {
	call,
	install,
	kindOf,
	openKillable,
	Parameters,
	probe,
	sqlitePath,
	testsTask,
	tools,
	userTexts,
} from "./after-run-test-support.ts";

describe("afterRun", () => {
	// #11141
	it("creates a requested task from the installed definition, calling its initial() once, off the line", async () => {
		const setup = chatSetup();
		const calls = { installed: 0, token: 0 };
		const define = (version: number, count: () => void) =>
			defineTask<null, { phase: "run" }, null>({
				name: "test.versioned",
				version,
				initial: () => {
					count();
					return { phase: "run" };
				},
				phases: { run: async (_task, runtime, ctx) => runtime.commit(() => completed(null), ctx) },
				abort: async () => {},
			});
		const Installed = define(2, () => calls.installed++);
		// The hook's extension holds an older copy of the task.
		const Stale = define(1, () => calls.token++);
		setup.registry.install(defineExtension({ name: "tasks", tasks: [Installed] }));
		setup.registry.install(
			defineExtension({
				name: "asker",
				hooks: [hook(GenerationTask, { afterRun: async () => ({ tasks: [hookTask(Stale, null)] }) })],
			}),
		);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		const created = await harness.commit(
			(tx) => tx.scanTasks({ conversationId: root.id, kind: "test.versioned" }, 10),
			context,
		);
		expect(created.items).toHaveLength(1);
		expect(created.items[0]).toMatchObject({ version: 2, state: { status: "terminal" } });
		expect(calls).toEqual({ installed: 1, token: 0 });
		await harness.close(context);
	});

	// #11141
	it("lets a hook read the run's history, tool results included", async () => {
		const setup = chatSetup();
		const kinds: string[] = [];
		setup.registry.install(tools);
		setup.registry.install(
			defineExtension({
				name: "reader",
				hooks: [
					hook(GenerationTask, {
						afterRun: async (run, api, ctx) => {
							const page = await api.entries(
								{ minEntryId: run.first, maxEntryId: run.last, order: "ascending" },
								100,
								undefined,
								ctx,
							);
							kinds.push(...page.items.map((entry) => entry.kind));
							expect((await api.entry(run.answer, ctx))?.kind).toBe("nycode.assistant");
							return undefined;
						},
					}),
				],
			}),
		);
		setup.faux.setResponses([call("edit", "a"), fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		expect(kinds.filter((kind) => kind !== "nycode.system")).toEqual([
			"nycode.user",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.assistant",
		]);
		await harness.close(context);
	});

	// #11141
	it("lets a hook read the run's history after a compaction summarized the start of the run", async () => {
		const setup = chatSetup();
		setup.settings.compaction = { enabled: false, reserveTokens: 1000, keepRecentTokens: 1, backgroundTokens: 0 };
		const gate = deferred();
		const started = deferred();
		const runs: string[][] = [];
		setup.registry.install(
			defineExtension({
				name: "slow",
				tools: [
					defineTool({
						name: "edit",
						description: "Edit a file",
						parameters: Parameters,
						execute: async () => {
							started.resolve();
							await gate.promise;
							return { output: [{ type: "text", text: "edited" }] };
						},
					}),
				],
				hooks: [
					hook(CompactionTask, { beforeCompact: async () => ({ kind: "summary", summary: "earlier work" }) }),
					hook(GenerationTask, {
						afterRun: async (run, api, ctx) => {
							const page = await api.entries(
								{ minEntryId: run.first, maxEntryId: run.last, order: "ascending" },
								100,
								undefined,
								ctx,
							);
							runs.push(page.items.map((entry) => entry.kind));
							return undefined;
						},
					}),
				],
			}),
		);
		setup.faux.setResponses([call("edit", "a"), fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await started.promise;
		// Its summary is placed at the round's post-tools boundary, in the middle of the run.
		const compaction = await root.compact(undefined, context);
		await harness.waitForTask(compaction, context);
		gate.resolve();
		await submission.wait(context);
		await root.waitForIdle(context);
		const active = (await root.context(context)).entries.map((entry) => entry.kind);
		// The active context lost the run's input to the summary; the run's history did not.
		expect(active).not.toContain("nycode.user");
		expect(runs).toHaveLength(1);
		expect(runs[0]!.filter((kind) => kind !== "nycode.system")).toEqual([
			"nycode.user",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.compaction",
			"nycode.assistant",
		]);
		await harness.close(context);
	});

	// #11141
	it("ends an answered run completed, without a failure, once finish was cut off restartLimit times", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		setup.settings.restartLimit = 1;
		const state = probe();
		state.hookGate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.asked.length === 1);
		await opened.root.submit({ type: "input", content: "later" }, context);
		opened.kill();
		opened = await openKillable(path, setup);
		await opened.root.waitForIdle(context);
		expect(state.asked).toHaveLength(1);
		const live = await opened.harness.snapshot(LiveDoc, opened.root.id, context);
		expect(live?.run).toBeUndefined();
		expect(live?.runFailure).toBeUndefined();
		// Queued items stay, as after a failed run.
		expect((await opened.harness.snapshot(InboxDoc, opened.root.id, context))?.items).toHaveLength(1);
		expect(setup.infos).toContainEqual(
			expect.objectContaining({ kind: "task_interrupted", reason: "restart_limit" }),
		);
		await opened.harness.close(context);
	});

	// #11141
	it("keeps the run busy while an after-run task cannot run, until Stop orphans it", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);
		opened.kill();
		// Reopened without the extension: its task is blocked.
		const bare = chatSetup();
		opened = await openKillable(path, bare);
		opened.harness.resume();
		const live = (await opened.harness.snapshot(LiveDoc, opened.root.id, context))!;
		expect(live.run?.afterRun?.tasks).toHaveLength(1);
		await eventually(async () =>
			(await opened.harness.inspect(context)).tasks.some((task) => task.state.kind === "blocked"),
		);
		expect(await settled(opened.root.waitForIdle(context))).toBe(false);
		await opened.root.abort(context);
		const after = await opened.harness.snapshot(LiveDoc, opened.root.id, context);
		expect(after?.run).toBeUndefined();
		expect(after?.runFailure).toBeUndefined();
		expect((await opened.harness.getTask(live.run!.afterRun!.tasks![0]!, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "orphaned" },
		});
		await opened.harness.close(context);
	});

	// #11141
	it("starts a fix run with a follow-up a task admits, after the tasks", async () => {
		const setup = chatSetup();
		const state = probe();
		const Tests = testsTask(state);
		setup.registry.install(
			defineExtension({
				name: "after-run",
				tasks: [Tests],
				hooks: [
					hook(GenerationTask, {
						afterRun: async (run) => {
							state.asked.push(run);
							return state.asked.length === 1 ? { tasks: [hookTask(Tests, { label: "run 1" })] } : undefined;
						},
					}),
				],
			}),
		);
		state.admit = (handle, tx) =>
			handle.admit(tx, { type: "input", content: "fix the tests", requestId: "fix-1", whenBusy: "followUp" });
		setup.faux.setResponses([fauxAssistantMessage("done"), fauxAssistantMessage("fixed")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		const entries = await allEntries(root);
		expect(entries.filter((entry) => entry.kind !== "nycode.system").map((entry) => entry.kind)).toEqual([
			"nycode.user",
			"nycode.assistant",
			"test.tests",
			"nycode.user",
			"nycode.assistant",
		]);
		expect(userTexts(entries)).toEqual(["go", "fix the tests"]);
		expect(state.asked).toHaveLength(2);
		// The fix run's history starts with its own input.
		expect(state.asked[1]!.first).toBe(kindOf(entries, "nycode.user")[1]!.id);
		await harness.close(context);
	});

	// #11141
	it("gives a continue after a failed run the failed run's history", async () => {
		const setup = chatSetup();
		const state = probe();
		install(setup, state);
		setup.registry.install(tools);
		setup.faux.setResponses([call("edit", "a"), fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await root.configure({ maxTurns: 1 }, context);
		const failed = await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		expect(failed.status).toBe("unanswered");
		const user = kindOf(await allEntries(root), "nycode.user")[0]!;
		expect((await harness.snapshot(LiveDoc, root.id, context))?.runFailure).toMatchObject({
			reason: "turn_limit",
			first: user.id,
		});
		expect(state.asked).toEqual([]);
		await harness.commit((tx) => root.admit(tx, { type: "continue" }), context);
		await root.waitForIdle(context);
		const answer = kindOf(await allEntries(root), "nycode.assistant").at(-1)!;
		expect(state.asked).toEqual([{ reason: "answer", first: user.id, answer: answer.id, last: answer.id }]);
		await harness.close(context);
	});

	// #11141
	it("ends the run without asking when the hooks are deselected before finish runs", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		const state = probe();
		state.hookGate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.asked.length === 1);
		opened.kill();
		setup.registry.uninstall(defineExtension({ name: "after-run" }));
		opened = await openKillable(path, setup);
		await opened.root.waitForIdle(context);
		expect(state.asked).toHaveLength(1);
		expect(state.runs).toEqual([]);
		expect(await opened.harness.snapshot(LiveDoc, opened.root.id, context)).toEqual({});
		await opened.harness.close(context);
	});

	// #11141
	it("starts a fork of a conversation running its after-run tasks idle", async () => {
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);
		await root.submit({ type: "input", content: "later" }, context);
		const answer = kindOf(await allEntries(root), "nycode.assistant").at(-1)!;
		const fork = await root.fork(answer.id, { ownership: { kind: "ownerless" } }, context);
		expect((await harness.snapshot(LiveDoc, fork.id, context))?.run).toBeUndefined();
		expect((await harness.snapshot(InboxDoc, fork.id, context))?.items ?? []).toEqual([]);
		state.gate.resolve();
		await root.waitForIdle(context);
		await harness.close(context);
	});

	// #11141
	it("gives a run without a recorded first entry its answer as first", async () => {
		const setup = chatSetup();
		const state = probe();
		install(setup, state);
		let root: Awaited<ReturnType<typeof openChat>>["root"] | undefined;
		setup.registry.install(
			defineExtension({
				name: "legacy",
				hooks: [
					hook(GenerationTask, {
						// As a run started before `first` existed.
						onYield: async () => {
							await root!.commit(async (tx) => {
								delete (await tx.doc(LiveDoc, root!.id)).run!.first;
							}, context);
							return undefined;
						},
					}),
				],
			}),
		);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const opened = await openChat(new MemoryStorage(), setup);
		root = opened.root;
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		const answer = kindOf(await allEntries(root), "nycode.assistant").at(-1)!;
		expect(state.asked).toEqual([{ reason: "answer", first: answer.id, answer: answer.id, last: answer.id }]);
		await opened.harness.close(context);
	});

	// #11141
	it("ends the run normally when its after-run task is cut off restartLimit times", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		setup.settings.restartLimit = 1;
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);
		const generation = (await opened.harness.snapshot(LiveDoc, opened.root.id, context))!.run!.taskId;
		// The task is cut off, and the waiting generation is not: the scheduler faults the task, and the run ends.
		opened.kill();
		delete state.gate;
		opened = await openKillable(path, setup);
		await opened.root.waitForIdle(context);
		expect((await opened.harness.getTask(generation, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "completed" },
		});
		expect((await opened.harness.snapshot(LiveDoc, opened.root.id, context))?.runFailure).toBeUndefined();
		expect(state.runs).toEqual(["run 1"]);
		expect(setup.infos).toContainEqual(expect.objectContaining({ kind: "task_faulted", reason: "restart_limit" }));
		await opened.harness.close(context);
	});

	// #11141
	it("reports no task_interrupted for a task that ends normally after the limit was lowered", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		const state = { started: 0 };
		const Worker = defineTask<null, { phase: "run" }, null>({
			name: "test.worker",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (_task, runtime, ctx) => {
					state.started++;
					if (state.started === 1) return new Promise(() => {}); // the run a crash cuts off
					// The host lowers the limit while the rerun runs.
					setup.settings.restartLimit = 1;
					await runtime.commit(() => completed(null), ctx);
				},
			},
			abort: async () => {},
		});
		setup.registry.install(defineExtension({ name: "worker", tasks: [Worker] }));
		let opened = await openKillable(path, setup);
		const id = await opened.root.commit(
			(tx) => tx.createTask(Worker, null, { ownership: { kind: "conversation" } }),
			context,
		);
		opened.harness.resume();
		await eventually(() => state.started === 1);
		opened.kill();
		opened = await openKillable(path, setup);
		expect((await opened.harness.waitForTask(id, context)).state.outcome.status).toBe("completed");
		expect(setup.infos.filter((info) => info.kind === "task_interrupted")).toEqual([]);
		delete setup.settings.restartLimit;
		await opened.harness.close(context);
	});

	// #11141
	it("reports no task_interrupted for a generation that ends normally after the limit was lowered in finish", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		const state = probe();
		state.hookGate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.asked.length === 1);
		opened.kill(); // `finish` cut off once
		const rerun = deferred();
		state.hookGate = rerun;
		opened = await openKillable(path, setup);
		opened.harness.resume();
		await eventually(() => state.asked.length === 2);
		// The host lowers the limit while the hook runs; the phase had started under the old one and ends normally.
		setup.settings.restartLimit = 1;
		rerun.resolve();
		await opened.root.waitForIdle(context);
		expect(state.runs).toEqual(["run 2"]);
		expect(setup.infos.filter((info) => info.kind === "task_interrupted")).toEqual([]);
		await opened.harness.close(context);
	});

	// #11141
	it("asks after a terminate round at the turn limit: terminate wins", async () => {
		const setup = chatSetup();
		const state = probe();
		install(setup, state);
		setup.registry.install(tools);
		setup.faux.setResponses([call("finish", "a")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await root.configure({ maxTurns: 1 }, context);
		expect((await (await root.submit({ type: "input", content: "go" }, context)).wait(context)).status).toBe("done");
		await root.waitForIdle(context);
		expect(state.asked).toMatchObject([{ reason: "terminate" }]);
		expect(state.runs).toEqual(["run 1"]);
		expect((await harness.snapshot(LiveDoc, root.id, context))?.runFailure).toBeUndefined();
		await harness.close(context);
	});

	// #11141
	it("starts a continue's history at its first tool round when nothing failed and nothing was placed", async () => {
		const setup = chatSetup();
		const kinds: string[][] = [];
		setup.registry.install(tools);
		setup.registry.install(
			defineExtension({
				name: "reader",
				hooks: [
					hook(GenerationTask, {
						afterRun: async (run, api, ctx) => {
							const range = { minEntryId: run.first, maxEntryId: run.last, order: "ascending" } as const;
							kinds.push((await api.entries(range, 100, undefined, ctx)).items.map((entry) => entry.kind));
							return undefined;
						},
					}),
				],
			}),
		);
		setup.faux.setResponses([call("edit", "a"), fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		// A host writes the user message itself, then continues.
		await root.submit(
			{ type: "write", entry: { kind: "app.prompt", model: [{ role: "user", content: "go", timestamp: 1 }] } },
			context,
		);
		await (await root.submit({ type: "continue" }, context)).wait(context);
		await root.waitForIdle(context);
		expect(kinds).toEqual([["nycode.assistant", "nycode.tool-result", "nycode.assistant"]]);
		await harness.close(context);
	});

	// #11141
	it("leaves a summary queued during the tasks stale behind a terminate round's handoff", async () => {
		const setup = chatSetup();
		setup.settings.compaction = { enabled: false, reserveTokens: 1000, keepRecentTokens: 1, backgroundTokens: 0 };
		const state = probe();
		install(setup, state);
		const gate = deferred();
		const started = deferred();
		setup.registry.install(
			defineExtension({
				name: "slow-handoff",
				tools: [
					defineTool({
						name: "handoff",
						description: "End the run in a new context",
						parameters: Parameters,
						execute: async () => {
							started.resolve();
							await gate.promise;
							return {
								output: [{ type: "text", text: "handed off" }],
								control: { terminate: true, handoff: "fresh start" },
							};
						},
					}),
				],
				hooks: [
					hook(CompactionTask, { beforeCompact: async () => ({ kind: "summary", summary: "earlier work" }) }),
				],
			}),
		);
		setup.faux.setResponses([call("handoff", "a")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await started.promise;
		const compaction = await root.compact(undefined, context);
		await harness.waitForTask(compaction, context);
		gate.resolve();
		await submission.wait(context);
		await root.waitForIdle(context);
		const entries = await allEntries(root);
		// The handoff's reset landed with the answer; the summary, cutting before it, settled stale at the run's end.
		expect(kindOf(entries, "nycode.compaction")).toEqual([]);
		expect(entries.map((entry) => entry.kind).slice(-2)).toEqual(["nycode.reset", "test.tests"]);
		expect(state.asked[0]).toMatchObject({ reason: "terminate", last: kindOf(entries, "nycode.reset")[0]!.id });
		await harness.close(context);
	});

	// #11141
	it("stores the answer's held progress with commit A, and asks again after an orderly close in finish", async () => {
		const path = await sqlitePath();
		const setup = chatSetup({ tokensPerSecond: 200, tokenSize: { min: 1, max: 1 } });
		setup.settings.progress = { persistWithinMs: Number.POSITIVE_INFINITY };
		const state = probe();
		const Tests = testsTask(state);
		let hookGate: Deferred | undefined = deferred();
		setup.registry.install(
			defineExtension({
				name: "after-run",
				tasks: [Tests],
				hooks: [
					hook(GenerationTask, {
						afterRun: async (run, _api, ctx) => {
							state.asked.push(run);
							if (hookGate !== undefined) await Promise.race([hookGate.promise, aborted(ctx.abortSignal!)]);
							return { tasks: [hookTask(Tests, { label: "run" })] };
						},
					}),
				],
			}),
		);
		setup.faux.setResponses([fauxAssistantMessage("x".repeat(40))]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.asked.length === 1);
		opened.kill();
		opened = await openKillable(path, setup);
		const stored = (await opened.harness.snapshot(LiveDoc, opened.root.id, context))!;
		expect(stored.generation).toBeUndefined();
		expect(stored.run?.afterRun).toEqual({});
		expect(textOf(kindOf(await allEntries(opened.root), "nycode.assistant")[0]!.model![0])).toBe("x".repeat(40));
		opened.harness.resume();
		await eventually(() => state.asked.length === 2);
		await opened.harness.close(context);
		hookGate = undefined;
		opened = await openKillable(path, setup);
		await opened.root.waitForIdle(context);
		expect(state.asked).toHaveLength(3);
		expect(state.runs).toEqual(["run"]);
		await opened.harness.close(context);
	});
});

describe("endRun", () => {
	const tx = { settleSubmission: () => {} } as unknown as Tx;

	// #11141
	it("leaves a run it does not own alone, and ends an answered run without a failure", () => {
		const live = {
			run: { taskId: 1 as TaskId, inputs: [], turns: 0, afterRun: { tasks: [5 as TaskId] } },
		} as unknown as Draft<LiveState>;
		endRun(tx, live, 2 as TaskId, { status: "unanswered", reason: "faulted" });
		expect(live.run?.afterRun).toEqual({ tasks: [5] });
		endRun(tx, live, 1 as TaskId, { status: "unanswered", reason: "aborted" });
		expect(live.run).toBeUndefined();
		expect(live.runFailure).toBeUndefined();
	});

	// #11141
	it("copies a failed run's first entry into runFailure", () => {
		const live = { run: { taskId: 1 as TaskId, inputs: [], turns: 0, first: 7 } } as unknown as Draft<LiveState>;
		endRun(tx, live, 1 as TaskId, { status: "unanswered", reason: "model_error" });
		expect(live.runFailure).toMatchObject({ reason: "model_error", first: 7 });
	});
});
