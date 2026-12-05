// afterRun: waiting for the hooks' tasks, queued input, crashes, Stop, aborted tasks, broken requests.

import { fauxAssistantMessage } from "@nycode/ai";
import type { JsonValue } from "@nycode/chord/json";
import {
	ConversationBusy,
	defineExtension,
	defineTask,
	GenerationTask,
	type HookTask,
	hook,
	hookTask,
	InboxDoc,
	LiveDoc,
	MemoryStorage,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { allEntries, chatSetup, openChat } from "../../../support/chat-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, deferred, eventually, settled } from "../../../support/task-support.ts";
import {
	call,
	install,
	kindOf,
	openKillable,
	probe,
	sqlitePath,
	testsTask,
	tools,
	userTexts,
} from "./after-run-test-support.ts";

describe("afterRun", () => {
	// #11141
	it("waits for the tasks an answer's hooks ask for: inputs done at the answer, the run busy until they end", async () => {
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.registry.install(tools);
		setup.faux.setResponses([call("edit", "a"), fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		// The input settles with the answer, before the task finishes.
		expect((await submission.wait(context)).status).toBe("done");
		await eventually(() => state.runs.length === 1);
		const live = (await harness.snapshot(LiveDoc, root.id, context))!;
		expect(live.run?.inputs).toEqual([]);
		expect(live.run?.afterRun?.tasks).toHaveLength(1);
		const child = await harness.getTask(live.run!.afterRun!.tasks![0]!, context);
		expect(child?.owner).toBe(live.run!.taskId);
		expect(child?.background).toBe(false);
		const idle = root.waitForIdle(context);
		expect(await settled(idle)).toBe(false);

		const entries = await allEntries(root);
		const answer = kindOf(entries, "nycode.assistant").at(-1)!;
		expect(state.asked).toEqual([
			{ reason: "answer", first: kindOf(entries, "nycode.user")[0]!.id, answer: answer.id, last: answer.id },
		]);
		state.gate.resolve();
		await idle;
		expect((await harness.snapshot(LiveDoc, root.id, context))?.run).toBeUndefined();
		expect((await harness.snapshot(LiveDoc, root.id, context))?.runFailure).toBeUndefined();
		expect((await allEntries(root)).at(-1)?.kind).toBe("test.tests");
		const generation = await harness.getTask(live.run!.taskId, context);
		expect(generation?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "completed", result: { entryId: answer.id } },
		});
		await harness.close(context);
	});

	// #11141
	it("asks after a terminate round, the run's last entry its newest result or its handoff's reset", async () => {
		for (const [tool, lastKind] of [
			["finish", "nycode.tool-result"],
			["handoff", "nycode.reset"],
		] as const) {
			const setup = chatSetup();
			const state = probe();
			install(setup, state);
			setup.registry.install(tools);
			setup.faux.setResponses([call(tool, "a")]);
			const { harness, root } = await openChat(new MemoryStorage(), setup);
			await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
			await root.waitForIdle(context);
			const entries = await allEntries(root);
			const assistant = kindOf(entries, "nycode.assistant").at(-1)!;
			expect(state.asked).toEqual([
				{
					reason: "terminate",
					first: kindOf(entries, "nycode.user")[0]!.id,
					answer: assistant.id,
					last: kindOf(entries, lastKind).at(-1)!.id,
				},
			]);
			expect(state.runs).toEqual(["run 1"]);
			expect((await harness.snapshot(LiveDoc, root.id, context))?.run).toBeUndefined();
			await harness.close(context);
		}
	});

	// #11141
	it("ends the run in one commit without an afterRun hook, and after the hook when it asks for nothing", async () => {
		const plain = chatSetup();
		const state = probe();
		plain.registry.install(defineExtension({ name: "tasks-only", tasks: [testsTask(state)] }));
		plain.faux.setResponses([fauxAssistantMessage("done")]);
		const opened = await openChat(new MemoryStorage(), plain);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		// No hook: the answer's commit ended the run.
		expect(await opened.harness.snapshot(LiveDoc, opened.root.id, context)).toEqual({});
		await opened.harness.close(context);

		const setup = chatSetup();
		install(setup, state, async (run) => {
			state.asked.push(run);
			return undefined;
		});
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		expect(state.asked).toHaveLength(1);
		expect(state.runs).toEqual([]);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	// #11141
	it("queues input during the tasks and places it after them: writes first, then steers and follow-ups", async () => {
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		const Tests = testsTask(state);
		setup.registry.install(
			defineExtension({
				name: "after-run",
				tasks: [Tests],
				hooks: [
					hook(GenerationTask, {
						afterRun: async (run) => {
							state.asked.push(run);
							// Only the first run gets a task.
							return state.asked.length === 1 ? { tasks: [hookTask(Tests, { label: "run 1" })] } : undefined;
						},
					}),
				],
			}),
		);
		// The task admits its result for the model in its own commit.
		state.admit = (handle, tx) =>
			handle.admit(tx, {
				type: "write",
				entry: { kind: "test.result", model: [{ role: "user", content: "tests passed", timestamp: 1 }] },
			});
		setup.faux.setResponses([
			fauxAssistantMessage("first"),
			fauxAssistantMessage("second"),
			fauxAssistantMessage("third"),
		]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);

		const steer = await root.submit({ type: "input", content: "steer", whenBusy: "steer" }, context);
		const followUp = await root.submit({ type: "input", content: "later" }, context);
		await expect(root.submit({ type: "input", content: "x", whenBusy: "reject" }, context)).rejects.toBeInstanceOf(
			ConversationBusy,
		);
		await expect(root.submit({ type: "continue" }, context)).rejects.toBeInstanceOf(ConversationBusy);
		// Busy, so not idle: it queues and starts the next run after the tasks.
		const idleSteer = await root.submit(
			{ type: "input", content: "steer 2", whenBusy: "steer", whenIdle: "reject" },
			context,
		);
		const note = await root.submit({ type: "write", entry: { kind: "test.note" } }, context);
		expect((await note.status(context)).status).toBe("done");
		expect((await steer.status(context)).status).toBe("queued");
		expect(await harness.snapshot(InboxDoc, root.id, context)).toMatchObject({ items: { length: 3 } });

		state.gate.resolve();
		await root.waitForIdle(context);
		for (const submission of [steer, followUp, idleSteer]) {
			expect((await submission.wait(context)).status).toBe("done");
		}
		const entries = await allEntries(root);
		const kinds = entries.filter((entry) => entry.kind !== "nycode.system").map((entry) => entry.kind);
		expect(kinds).toEqual([
			"nycode.user",
			"nycode.assistant",
			"test.note",
			"test.tests",
			"test.result",
			"nycode.user",
			"nycode.user",
			"nycode.assistant",
			"nycode.user",
			"nycode.assistant",
		]);
		expect(userTexts(entries)).toEqual(["go", "tests passed", "steer", "later", "steer 2"]);
		await harness.close(context);
	});

	// #11141
	it("places a reset queued during the tasks after them", async () => {
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);
		await root.reset(undefined, context);
		expect(kindOf(await allEntries(root), "nycode.reset")).toEqual([]);
		state.gate.resolve();
		await root.waitForIdle(context);
		const kinds = (await allEntries(root)).map((entry) => entry.kind);
		expect(kinds.slice(-2)).toEqual(["test.tests", "nycode.reset"]);
		await harness.close(context);
	});

	// #11141
	it("asks once a run really ends: not while onYield continues it, and when a queued steer drops the continuation", async () => {
		const setup = chatSetup();
		const state = probe();
		install(setup, state);
		let yields = 0;
		setup.registry.install(
			defineExtension({
				name: "again",
				hooks: [
					hook(GenerationTask, {
						onYield: async () => (++yields <= 2 ? { kind: "continue", continue: "again" } : undefined),
					}),
				],
			}),
		);
		setup.faux.setResponses([fauxAssistantMessage("1"), fauxAssistantMessage("2"), fauxAssistantMessage("3")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		const entries = await allEntries(root);
		expect(state.asked).toEqual([
			{
				reason: "answer",
				first: kindOf(entries, "nycode.user")[0]!.id,
				answer: kindOf(entries, "nycode.assistant").at(-1)!.id,
				last: kindOf(entries, "nycode.assistant").at(-1)!.id,
			},
		]);
		await harness.close(context);

		// A steer queued while the answer's hooks run: the continuation is dropped, and the run ends after its task.
		const dropped = chatSetup();
		const second = probe();
		install(dropped, second);
		let root2: Awaited<ReturnType<typeof openChat>>["root"] | undefined;
		dropped.registry.install(
			defineExtension({
				name: "steering",
				hooks: [
					hook(GenerationTask, {
						onYield: async () => {
							if (second.asked.length > 0) return undefined;
							await root2!.submit({ type: "input", content: "steer", whenBusy: "steer" }, context);
							return { kind: "continue", continue: "again" };
						},
					}),
				],
			}),
		);
		dropped.faux.setResponses([fauxAssistantMessage("1"), fauxAssistantMessage("2")]);
		const opened = await openChat(new MemoryStorage(), dropped);
		root2 = opened.root;
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await opened.root.waitForIdle(context);
		expect(second.asked).toHaveLength(2);
		expect(second.runs).toEqual(["run 1", "run 2"]);
		expect(userTexts(await allEntries(opened.root))).toEqual(["go", "steer"]);
		await opened.harness.close(context);
	});

	// #11141
	it("asks the hooks again after a crash before the tasks exist, and never once they do", async () => {
		const path = await sqlitePath();
		const setup = chatSetup();
		const state = probe();
		state.hookGate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		let opened = await openKillable(path, setup);
		await (await opened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.asked.length === 1);
		opened.kill(); // a crash while the hook runs, in `finish`
		delete state.hookGate;
		state.gate = deferred();
		opened = await openKillable(path, setup);
		opened.harness.resume();
		await eventually(() => state.runs.length === 1);
		expect(state.asked).toHaveLength(2);
		opened.kill(); // a crash while the task runs, in `drain`
		delete state.gate;
		opened = await openKillable(path, setup);
		await opened.root.waitForIdle(context);
		// The task ran again; the hook was not asked again, and only one task exists.
		expect(state.asked).toHaveLength(2);
		expect(state.runs).toEqual(["run 2", "run 2"]);
		expect(kindOf(await allEntries(opened.root), "test.tests")).toHaveLength(1);
		const tasks = (await opened.harness.inspect(context)).tasks;
		expect(tasks).toEqual([]);
		await opened.harness.close(context);

		// An orderly close in `drain` resumes the same way.
		const closing = await sqlitePath();
		const other = probe();
		other.gate = deferred();
		const setup2 = chatSetup();
		install(setup2, other);
		setup2.faux.setResponses([fauxAssistantMessage("done")]);
		let reopened = await openKillable(closing, setup2);
		await (await reopened.root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => other.runs.length === 1);
		await reopened.harness.close(context);
		delete other.gate;
		reopened = await openKillable(closing, setup2);
		await reopened.root.waitForIdle(context);
		expect(other.asked).toHaveLength(1);
		expect(other.runs).toEqual(["run 1", "run 1"]);
		await reopened.harness.close(context);
	});

	// #11141
	it("ends an answered run without a failure when Stop comes while the hooks run or the tasks run", async () => {
		for (const stage of ["finish", "drain"] as const) {
			const setup = chatSetup();
			const state = probe();
			const Tests = testsTask(state);
			state.gate = deferred();
			setup.registry.install(
				defineExtension({
					name: "after-run",
					tasks: [Tests],
					hooks: [
						hook(GenerationTask, {
							afterRun: async (run, _api, ctx) => {
								state.asked.push(run);
								if (stage === "finish") await aborted(ctx.abortSignal!);
								return { tasks: [hookTask(Tests, { label: "run 1" })] };
							},
						}),
					],
				}),
			);
			setup.faux.setResponses([fauxAssistantMessage("done")]);
			const { harness, root } = await openChat(new MemoryStorage(), setup);
			const submission = await root.submit({ type: "input", content: "go" }, context);
			await submission.wait(context);
			await eventually(() => (stage === "finish" ? state.asked.length === 1 : state.runs.length === 1));
			await root.abort(context);
			const live = await harness.snapshot(LiveDoc, root.id, context);
			expect(live?.run).toBeUndefined();
			expect(live?.runFailure).toBeUndefined();
			expect((await submission.status(context)).status).toBe("done");
			expect(state.aborted).toBe(stage === "drain" ? 1 : 0);
			expect(state.runs).toEqual(stage === "drain" ? ["run 1"] : []);
			await harness.close(context);
		}
	});

	// #11141
	it("ends the run normally when one of its tasks is aborted on its own", async () => {
		const setup = chatSetup();
		const state = probe();
		state.gate = deferred();
		install(setup, state);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await eventually(() => state.runs.length === 1);
		const live = (await harness.snapshot(LiveDoc, root.id, context))!;
		await harness.abortTask(live.run!.afterRun!.tasks![0]!, context);
		await root.waitForIdle(context);
		expect(state.aborted).toBe(1);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		expect((await harness.getTask(live.run!.taskId, context))?.state).toMatchObject({
			status: "terminal",
			outcome: { status: "completed" },
		});
		await harness.close(context);
	});

	// #11141
	it("reports broken requests and hooks and creates the rest", async () => {
		const setup = chatSetup();
		const state = probe();
		const Tests = testsTask(state);
		const Throwing = defineTask<null, { phase: "run" }, null>({
			name: "test.throwing",
			version: 1,
			initial: () => {
				throw new Error("initial failed");
			},
			phases: { run: async () => {} },
			abort: async () => {},
		});
		// Its `initial()` starts at a phase the definition does not have.
		const BadStart = defineTask<null, { phase: "run" }, null>({
			name: "test.bad-start",
			version: 1,
			initial: () => ({ phase: "nowhere" }) as unknown as { phase: "run" },
			phases: { run: async () => {} },
			abort: async () => {},
		});
		const requests: HookTask[] = [
			{ task: { definition: { ...Tests.definition, name: "test.unknown" } }, input: null },
			{ task: GenerationTask, input: {} },
			{ task: Tests, input: { label: () => "not JSON" } as unknown as JsonValue },
			hookTask(Throwing, null),
			hookTask(BadStart, null),
			hookTask(Tests, { label: "ok" }),
		];
		setup.registry.install(
			defineExtension({
				name: "after-run",
				tasks: [Tests, Throwing, BadStart],
				hooks: [hook(GenerationTask, { afterRun: async () => ({ tasks: requests }) })],
			}),
		);
		setup.registry.install(
			defineExtension({
				name: "broken",
				hooks: [
					hook(GenerationTask, {
						afterRun: async () => {
							throw new Error("hook failed");
						},
					}),
				],
			}),
		);
		setup.registry.install(
			defineExtension({
				name: "not-a-list",
				hooks: [hook(GenerationTask, { afterRun: async () => ({ tasks: "x" as unknown as HookTask[] }) })],
			}),
		);
		setup.faux.setResponses([fauxAssistantMessage("done")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await root.waitForIdle(context);
		expect(state.runs).toEqual(["ok"]);
		// One report per hook, against the hook's extension; the requests of one hook come together.
		expect(setup.infos.filter((info) => info.kind === "extension_error")).toEqual([
			expect.objectContaining({ extension: "after-run" }),
			expect.objectContaining({ extension: "broken" }),
			expect.objectContaining({ extension: "not-a-list" }),
		]);
		const rejected = setup.reports[0] as AggregateError;
		expect(rejected.errors.map((error: Error) => error.message)).toEqual([
			"Task test.unknown is not installed",
			"A hook cannot start the built-in task nycode.generation",
			"Value contains a non-JSON function; expected strict JSON",
			"initial failed",
			"Task test.bad-start starts at the unknown phase nowhere",
		]);
		expect((setup.reports[1] as Error).message).toBe("hook failed");
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});
});
