// Tool rounds, also as the view shows them.

import { fauxAssistantMessage, fauxText, type Models, type ToolResultMessage } from "@nycode/ai";
import type { JsonValue } from "@nycode/chord/json";
import {
	type ConversationView,
	defineTool,
	GenerationTask,
	type Harness,
	LiveDoc,
	MemoryStorage,
	type StorageWrite,
	type TaskGraph,
	type TaskId,
	ToolResultEntry,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { allEntries, chatSetup, openChat } from "../../../support/chat-support.ts";
import { addHooks, addTask, addTool } from "../../../support/harness-support.ts";
import { generations, graphHistory, slotsOf, viewHistory } from "../../../support/live-support.ts";
import { ControlledStorage, context, refusingAt } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import {
	blockingTool,
	gate,
	log,
	Node,
	OWN_CONVERSATION,
	open,
	outcomeOf,
	owned,
	script,
	state,
	toolCalls,
} from "./structured-concurrency-test-support.ts";

describe("tool rounds", () => {
	it("owns its tool tasks, waits for them, and hands the run to a conversation-owned generation", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			defineTool({
				name: "noop",
				description: "Does nothing",
				parameters: obj({}),
				execute: async () => ({ output: [] }),
			}),
		);
		setup.faux.setResponses([toolCalls(["noop", "c1"], ["noop", "c2"]), fauxAssistantMessage([fauxText("done")])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		expect((await (await root.submit({ type: "input", content: "go" }, context)).wait(context)).status).toBe("done");
		const tasks = (await harness.commit((tx) => tx.scanTasks({ conversationId: root.id }, 20), context)).items;
		const [first, second] = tasks.filter((task) => task.kind === "nycode.generation");
		expect(tasks.filter((task) => task.kind === "nycode.tool").map((task) => task.owner)).toEqual([
			first!.id,
			first!.id,
		]);
		expect(first!.owner).toBeUndefined();
		expect(second!.owner).toBeUndefined();
		const assistant = (await allEntries(root)).find((entry) => entry.kind === "nycode.assistant")!;
		expect(first!.state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: { entryId: assistant.id } },
		});
		await harness.close(context);
	});

	it("aborts a parallel round with its generation: tools first, then the generation, with every result written", async () => {
		const setup = chatSetup();
		const one = blockingTool("one");
		const two = blockingTool("two");
		addTool(setup.registry, defineTool({ ...one.registration, executionMode: "parallel" }));
		addTool(setup.registry, defineTool({ ...two.registration, executionMode: "parallel" }));
		setup.faux.setResponses([toolCalls(["one", "c1"], ["two", "c2"])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await Promise.all([one.started, two.started]);
		const generation = (await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId;
		await harness.abortTask(generation, context);
		expect(await submission.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		const results = (await allEntries(root)).filter((entry) => ToolResultEntry.is(entry));
		expect(results.map((entry) => (entry.model![0] as ToolResultMessage).toolCallId)).toEqual(["c1", "c2"]);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({
			runFailure: { taskId: generation, inputs: [submission.id], reason: "aborted", first: expect.any(Number) },
		});
		expect((await harness.waitForTask(generation, context)).state.outcome.status).toBe("aborted");
		await harness.close(context);
	});

	it("answers the unstarted calls of an aborted sequential round with aborted results, in call order", async () => {
		const setup = chatSetup();
		const one = blockingTool("one");
		addTool(setup.registry, one.registration);
		addTool(setup.registry, defineTool({ ...blockingTool("two").registration, name: "two" }));
		setup.faux.setResponses([toolCalls(["one", "c1"], ["two", "c2"], ["two", "c3"])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await one.started;
		expect(
			(await harness.snapshot(LiveDoc, root.id, context))!.tools!.map((slot) => slot.taskId !== undefined),
		).toEqual([true, false, false]);
		const generation = (await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId;
		await harness.abortTask(generation, context);
		expect(await submission.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		const results = (await allEntries(root))
			.filter((entry) => ToolResultEntry.is(entry))
			.map((entry) => entry.model![0] as ToolResultMessage);
		expect(results.map((result) => result.toolCallId)).toEqual(["c1", "c2", "c3"]);
		expect(results.map((result) => result.isError)).toEqual([true, true, true]);
		expect(results[1]!.content).toEqual([
			{ type: "text", text: "<harness>\n[error] Tool two was aborted\n</harness>" },
		]);
		const tools = (
			await harness.commit((tx) => tx.scanTasks({ conversationId: root.id, kind: "nycode.tool" }, 20), context)
		).items;
		expect(tools).toHaveLength(1);
		await harness.close(context);
	});

	it("hands run control to the successor while the generation holds, and keeps it in the graph until it ends", async () => {
		const setup = chatSetup();
		addTask(setup.registry, Node);
		addTool(
			setup.registry,
			defineTool({
				name: "noop",
				description: "Does nothing",
				parameters: obj({}),
				execute: async () => ({ output: [] }),
			}),
		);
		// An extension's hook starts work owned by the generation, which holds it while the next turn runs.
		let opened: Harness | undefined;
		addHooks(setup.registry, GenerationTask, {
			afterTools: async (_assistant, _results, api, callContext) => {
				await opened!.commit((tx) => tx.createTask(Node, { name: "hooked" }, owned(api.taskId)), callContext);
			},
		});
		setup.faux.setResponses([toolCalls(["noop", "c1"]), fauxAssistantMessage([fauxText("done")])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		opened = harness;
		const graph = await graphHistory(harness);
		const history = await viewHistory(harness, root.id);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		const first = (await harness.commit((tx) => tx.scanTasks({ kind: "nycode.generation" }, 1), context)).items[0]!;
		expect((await state(harness, first.id)).status).toBe("completing");
		// The first generation's outcome is committed at its hold: the successor already runs the run, and the graph shows
		// the first one completing beside it.
		const handed = graph.graphs.find((value) => generations(value).length === 2)!;
		const [held, successor] = generations(handed);
		expect(held).toMatchObject({ id: first.id, state: { status: "completing" } });
		expect(successor!.state.status).not.toBe("completing");
		expect(history.live().some((live) => live.run?.taskId === successor!.id)).toBe(true);
		open("hooked");
		expect(await outcomeOf(harness, first.id)).toBe("completed");
		await eventually(() => graph.graphs.at(-1)!.tasks[String(first.id)] === undefined);
		graph.detach();
		history.detach();
		await harness.close(context);
	});

	it("keeps run control with a faulted generation until its owned work drains, and fails the Harness on a failed final commit", async () => {
		const base = chatSetup();
		const models = new Proxy(base.models, {
			get(target, property) {
				if (property === "streamSimple") return invalidFinalStream;
				const value = Reflect.get(target, property, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const setup = { ...base, models };
		// The partial is stored at once, so the failed final commit leaves it for the reopened run to convert; held, it would
		// be lost with the failed Session.
		setup.settings.progress = { persistWithinMs: 0 };
		addTask(setup.registry, Node);
		let opened: Harness | undefined;
		addHooks(setup.registry, GenerationTask, {
			beforeRequest: async (_request, api, callContext) => {
				await opened!.commit((tx) => tx.createTask(Node, { name: "hooked" }, owned(api.taskId)), callContext);
				return undefined;
			},
		});
		script("hooked", {
			abort: async (runtime, ctx) => {
				await gate("abort.hooked").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		let reject: TaskId | undefined;
		const failure = new Error("disk gone");
		class Failing extends ControlledStorage {
			override commit(
				batches: Parameters<MemoryStorage["commit"]>[0],
				receive: Parameters<MemoryStorage["commit"]>[1],
				ctx: Parameters<MemoryStorage["commit"]>[2],
			) {
				const refuses = (writes: readonly StorageWrite[]): boolean => {
					const finalizes = writes.some(
						(write) =>
							write.type === "task" && write.value.id === reject && write.value.state.status === "terminal",
					);
					if (finalizes) reject = undefined;
					return finalizes;
				};
				return refusingAt((...args) => super.commit(...args), batches, receive, ctx, refuses, failure);
			}
		}
		const storage = new Failing();
		const { harness, root } = await openChat(storage, setup);
		opened = harness;
		const submission = await root.submit({ type: "input", content: "hi" }, context);
		await eventually(async () => {
			const generation = (await harness.snapshot(LiveDoc, root.id, context))?.run?.taskId;
			return generation !== undefined && (await state(harness, generation)).status === "completing";
		});
		const generation = (await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId;
		expect(await state(harness, generation)).toMatchObject({ status: "completing", outcome: { status: "faulted" } });
		expect(await settled(submission.wait(context))).toBe(false);
		expect((await harness.snapshot(LiveDoc, root.id, context))!.run?.taskId).toBe(generation);
		// The faulted outcome is cancellation intent: the hooked work is aborted, then the run settles.
		await eventually(() => log.includes("abort:hooked"));
		reject = generation;
		open("abort.hooked");
		// The final commit, with the run's cleanup, fails: nothing of the cleanup lands, and the Harness fails.
		expect(await harness.closed).toEqual({ kind: "failed", error: failure });
		await expect(submission.wait(context)).rejects.toMatchObject({ name: "SessionFailed", cause: failure });
		await harness.close(context);
		// Reopening finalizes the run; the partial becomes one aborted entry.
		const reopened = await openChat(storage.reopen(), setup);
		opened = reopened.harness;
		const again = (await reopened.harness.submission(submission.id, context))!;
		expect(await again.wait(context)).toMatchObject({ status: "unanswered", reason: "faulted" });
		expect(await reopened.harness.snapshot(LiveDoc, reopened.root.id, context)).toEqual({
			runFailure: {
				taskId: expect.any(Number),
				inputs: [submission.id],
				reason: "faulted",
				detail: "Value contains a non-JSON function; expected strict JSON",
				first: expect.any(Number),
			},
		});
		expect((await allEntries(reopened.root)).map((entry) => entry.kind)).toEqual(["nycode.user", "nycode.assistant"]);
		await reopened.harness.close(context);
	});
});

/** A stream whose final message is not strict JSON, so the classification commit throws and the task faults. */
function invalidFinalStream(): ReturnType<Models["streamSimple"]> {
	const events = async function* () {
		yield { type: "start", partial: fauxAssistantMessage("partial", { stopReason: "pending" }) };
		await new Promise((resolve) => setTimeout(resolve, 300));
	};
	const final = { ...fauxAssistantMessage("final"), invalid: () => {} };
	return { [Symbol.asyncIterator]: events, result: async () => final } as unknown as ReturnType<
		Models["streamSimple"]
	>;
}

describe("tool rounds as the view shows them", () => {
	/** The tool result entries of a view, by call ID, in transcript order. */
	function resultsOf(view: ConversationView): string[] {
		return view.entries.flatMap((entry) => {
			const message = entry.model?.[0];
			return message?.role === "toolResult" ? [message.toolCallId] : [];
		});
	}

	it("ends an aborted sequential round's unstarted calls with their result entries, right before them", async () => {
		const setup = chatSetup();
		const one = blockingTool("one");
		addTool(setup.registry, one.registration);
		addTool(setup.registry, defineTool({ ...blockingTool("two").registration, name: "two" }));
		setup.faux.setResponses([toolCalls(["one", "c1"], ["two", "c2"], ["two", "c3"])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await one.started;
		await harness.abortTask((await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId, context);
		await submission.wait(context);
		history.detach();
		// The started call ends with its result entry; the commit that ends the run appends the unstarted calls' results,
		// in call order, and removes the round.
		const states = history.live();
		const c1Done = slotsOf(states, "c1").find((slot) => slot?.status === "done");
		const last = history.views.at(-1)!;
		expect(resultsOf(last)).toEqual(["c1", "c2", "c3"]);
		const c1Result = last.entries.find((entry) => {
			const message = entry.model?.[0];
			return message?.role === "toolResult" && message.toolCallId === "c1";
		});
		expect(c1Done?.entry).toBe(c1Result?.id);
		const ending = history.views.findIndex((view) => resultsOf(view).includes("c2"));
		expect(resultsOf(history.views[ending]!)).toEqual(["c1", "c2", "c3"]);
		expect(states[ending]!.run).toBeUndefined();
		expect(states[ending]!.tools).toBeUndefined();
		expect(states[ending - 1]!.tools?.map((slot) => [slot.callId, slot.status])).toEqual([
			["c1", "done"],
			["c2", "pending"],
			["c3", "pending"],
		]);
		await harness.close(context);
	});

	it("shows a held generation as completing to an observer attached while it holds", async () => {
		const setup = chatSetup();
		addTask(setup.registry, Node);
		addTool(
			setup.registry,
			defineTool({
				name: "noop",
				description: "Does nothing",
				parameters: obj({}),
				execute: async () => ({ output: [] }),
			}),
		);
		let opened: Harness | undefined;
		addHooks(setup.registry, GenerationTask, {
			afterTools: async (_assistant, _results, api, callContext) => {
				await opened!.commit((tx) => tx.createTask(Node, { name: "hooked" }, owned(api.taskId)), callContext);
			},
		});
		setup.faux.setResponses([toolCalls(["noop", "c1"]), fauxAssistantMessage([fauxText("done")])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		opened = harness;
		const early = await graphHistory(harness);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		const late = await graphHistory(harness);
		open("hooked");
		const [first] = (await harness.commit((tx) => tx.scanTasks({ kind: "nycode.generation" }, 1), context)).items;
		await harness.waitForTask(first!.id, context);
		// The early observer saw both generations; the late one starts with the held one, completing, and sees it leave.
		const seen = (graphs: readonly TaskGraph[]) =>
			new Set(graphs.flatMap((graph) => generations(graph).map((node) => node.id)));
		expect(seen(early.graphs).size).toBe(2);
		expect(generations(late.graphs[0]!)).toEqual([
			expect.objectContaining({ id: first!.id, state: expect.objectContaining({ status: "completing" }) }),
		]);
		expect(late.graphs.at(-1)!.tasks[String(first!.id)]).toBeUndefined();
		early.detach();
		late.detach();
		await harness.close(context);
	});

	it("lets a tool that owns live work finish its call at the hold while the generation waits for its final commit", async () => {
		const setup = chatSetup();
		addTask(setup.registry, Node);
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "Starts work in a conversation it owns",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					await api.commit(async (tx) => {
						const child = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						await tx.createTask(Node, { name: "sub" }, { ...OWN_CONVERSATION, conversationId: child.id });
					}, callContext);
					return { output: [{ type: "text", text: "started" }] };
				},
			}),
		);
		setup.faux.setResponses([toolCalls(["delegate", "c1"]), fauxAssistantMessage([fauxText("done")])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await eventually(async () => (await harness.snapshot(LiveDoc, root.id, context))?.tools?.[0]?.status === "done");
		const live = (await harness.snapshot(LiveDoc, root.id, context))!;
		const tool = live.tools![0]!.taskId!;
		expect(live.tools![0]!.entry).toBeDefined();
		expect((await state(harness, tool)).status).toBe("completing");
		expect((await state(harness, live.run!.taskId)).status).toBe("waiting");
		expect(await settled(submission.wait(context))).toBe(false);
		open("sub");
		expect((await submission.wait(context)).status).toBe("done");
		expect(await outcomeOf(harness, tool)).toBe("completed");
		await harness.close(context);
	});

	it("holds a faulted tool's slot and its graph node until the work it owns drained", async () => {
		const setup = chatSetup();
		addTask(setup.registry, Node);
		script("held", {
			abort: async (runtime, ctx) => {
				await gate("abort.held").promise;
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		addTool(
			setup.registry,
			defineTool({
				name: "broken",
				description: "Starts owned work, then returns a result that is not strict JSON",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					await api.commit((tx) => tx.createTask(Node, { name: "held" }, owned(api.taskId)), callContext);
					return { output: [], details: { fn: (() => 1) as unknown as JsonValue } };
				},
			}),
		);
		setup.faux.setResponses([toolCalls(["broken", "c1"]), fauxAssistantMessage([fauxText("done")])]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		const graph = await graphHistory(harness);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await eventually(() => log.includes("abort:held"));
		const live = (await harness.snapshot(LiveDoc, root.id, context))!;
		const tool = live.tools![0]!.taskId!;
		expect(await state(harness, tool)).toMatchObject({ status: "completing", outcome: { status: "faulted" } });
		expect(live.tools![0]!.status).not.toBe("done");
		// The graph shows the held fault; the task is not terminal yet.
		expect(graph.graphs.at(-1)!.tasks[String(tool)]?.state).toEqual({ status: "completing", outcome: "faulted" });
		open("abort.held");
		expect((await submission.wait(context)).status).toBe("done");
		expect(await outcomeOf(harness, tool)).toBe("faulted");
		await eventually(() => graph.graphs.at(-1)!.tasks[String(tool)] === undefined);
		// The slot ends done without a result entry.
		const done = slotsOf(history.live(), "c1").find((slot) => slot?.status === "done");
		expect(done).toBeDefined();
		expect(done).not.toHaveProperty("entry");
		history.detach();
		graph.detach();
		await harness.close(context);
	});
});
