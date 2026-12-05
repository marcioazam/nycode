// Owned conversations from tools and supervisors.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@nycode/ai";
import {
	type ConversationHandle,
	type ConversationId,
	configure,
	defineDoc,
	defineTask,
	defineTool,
	type EntryId,
	LiveDoc,
	MemoryStorage,
	type Submission,
	type TaskId,
} from "@nycode/durable";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { chatSetup, openChat } from "../../../support/chat-support.ts";
import { addTask, addTool } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, deferred } from "../../../support/task-support.ts";
import { directories, gated, Hold } from "./ownership-test-support.ts";

describe("owned conversations from tools and supervisors", () => {
	it("gives a tool an invocation-bound handle whose submissions stay durable after the call ends", async () => {
		const setup = chatSetup();
		let handle: ConversationHandle | undefined;
		// "unset" until the tool asks for a conversation that does not exist.
		let missing: ConversationHandle | undefined | "unset" = "unset";
		let submission: Submission | undefined;
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "Delegates",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					const child = await api.commit(async (tx) => {
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						await configure(tx, created.id, { model: { provider: "faux", modelId: "faux-1" } });
						return created.id;
					}, callContext);
					missing = await api.conversation(99_999 as ConversationId, callContext);
					handle = (await api.conversation(child, callContext))!;
					submission = await handle.submit(
						{ type: "input", content: "child task", requestId: "child" },
						callContext,
					);
					const settled = await submission.wait(callContext);
					return { output: [{ type: "text", text: settled.status }] };
				},
			}),
		);
		setup.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("delegate", {}, { id: "c1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("child answer")]),
			fauxAssistantMessage([fauxText("done")]),
		]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		expect(missing).toBeUndefined();
		// The call ended: the handle and its submission reject, while the submission record remains.
		await expect(handle!.submit({ type: "input", content: "again" }, context)).rejects.toThrow(
			"invocation has ended",
		);
		await expect(handle!.waitForIdle(context)).rejects.toThrow("invocation has ended");
		await expect(handle!.abort(context)).rejects.toThrow("invocation has ended");
		await expect(submission!.wait(context)).rejects.toThrow("invocation has ended");
		// Nothing was admitted or marked after the call ended.
		const childConversation = (await harness.conversation(handle!.id, context))!;
		const childEntries = (await childConversation.entries({}, 100, undefined, context)).items;
		expect(childEntries.filter((entry) => entry.kind === "nycode.user")).toHaveLength(1);
		const childTasks = (await harness.inspect(context)).tasks.filter(
			(task) => task.record.conversationId === handle!.id,
		);
		expect(childTasks).toEqual([]);
		expect((await (await harness.submission(submission!.id, context))!.status(context)).status).toBe("done");
		await harness.close(context);
	});

	it("runs a handle operation queued behind the abort mark before the mark's publication, and the cascade aborts it", async () => {
		const setup = chatSetup();
		const ready = deferred<{ child: ConversationId; taskId: TaskId }>();
		const go = deferred();
		const queued = deferred<{ submitting: Promise<Submission> }>();
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "Delegates late",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					const child = await api.commit(async (tx) => {
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						return created.id;
					}, callContext);
					const handle = (await api.conversation(child, callContext))!;
					ready.resolve({ child, taskId: api.taskId });
					await go.promise;
					// Called while the invocation is alive, with a context that is not the call's: the handle binds it to the
					// invocation. It reaches the line only after the abort mark.
					const submitting = handle.submit({ type: "input", content: "late" }, context);
					submitting.catch(() => {});
					queued.resolve({ submitting });
					return aborted(callContext.abortSignal!);
				},
			}),
		);
		setup.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("delegate", {}, { id: "c1" })], { stopReason: "toolUse" }),
		]);
		// Holds the storage call that writes the abort mark, so the mark is published only once the test lets it.
		let holdMark: TaskId | undefined;
		const stored = deferred();
		class HoldMark extends MemoryStorage {
			override async commit(
				batches: Parameters<MemoryStorage["commit"]>[0],
				receive: Parameters<MemoryStorage["commit"]>[1],
				ctx: Parameters<MemoryStorage["commit"]>[2],
			) {
				const marks = batches
					.flat()
					.some((write) => write.type === "task" && write.value.id === holdMark && write.value.abortRequested);
				if (marks) {
					holdMark = undefined;
					await stored.promise;
				}
				return super.commit(batches, receive, ctx);
			}
		}
		const { harness, root } = await openChat(new HoldMark(), setup);
		await root.submit({ type: "input", content: "go" }, context);
		const { child, taskId } = await ready.promise;
		holdMark = taskId;
		// Hold the Session line, queue the abort mark behind it, then let the tool queue its submit.
		const release = deferred();
		const holding = root.commit(async () => {
			await release.promise;
		}, context);
		const aborting = harness.abortTask(taskId, context);
		go.resolve();
		const { submitting } = await queued.promise;
		release.resolve();
		await holding;
		// The submit starts while the mark's storage call is in flight.
		await new Promise((resolve) => setTimeout(resolve, 0));
		stored.resolve();
		await aborting;
		// Cancellation is checked when a job starts: the submit touches nothing the mark writes, so it starts before the
		// mark is published and lands. The mark's cascade then aborts the run it started in the owned conversation.
		const submission = await submitting;
		const childConversation = (await harness.conversation(child, context))!;
		await childConversation.waitForIdle(context);
		expect(await (await harness.submission(submission.id, context))!.status(context)).toMatchObject({
			status: "unanswered",
			reason: "aborted",
		});
		expect((await childConversation.entries({}, 10, undefined, context)).items.map((entry) => entry.kind)).toEqual([
			"nycode.user",
		]);
		expect((await harness.inspect(context)).submissions.filter((record) => record.conversationId === child)).toEqual(
			[],
		);
		await harness.close(context);
	});

	it("aborts a subagent run with its parent's conversation, rejecting the waiting tool", async () => {
		const setup = chatSetup();
		let child: ConversationId | undefined;
		const toolWait = deferred<string>();
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "Delegates",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					child = await api.commit(async (tx) => {
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						await configure(tx, created.id, { model: { provider: "faux", modelId: "faux-1" } });
						return created.id;
					}, callContext);
					const submission = await (await api.conversation(child, callContext))!.submit(
						{ type: "input", content: "child task" },
						callContext,
					);
					try {
						return { output: [{ type: "text", text: (await submission.wait(callContext)).status }] };
					} catch (error) {
						toolWait.resolve(error instanceof Error ? error.message : String(error));
						throw error;
					}
				},
			}),
		);
		const childRun = gated(fauxAssistantMessage([fauxText("never")]));
		setup.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("delegate", {}, { id: "c1" })], { stopReason: "toolUse" }),
			childRun.step,
		]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const input = await root.submit({ type: "input", content: "go" }, context);
		await childRun.reached;
		await root.abort(context);
		expect(await input.wait(context)).toMatchObject({ status: "unanswered", reason: "aborted" });
		expect(await toolWait.promise).toBeTruthy();
		const childConversation = (await harness.conversation(child!, context))!;
		await childConversation.waitForIdle(context);
		const childLive = await harness.snapshot(LiveDoc, child!, context);
		expect(childLive).toEqual({ runFailure: expect.objectContaining({ reason: "aborted" }) });
		const childInputs = (await harness.inspect(context)).submissions.filter((s) => s.conversationId === child);
		expect(childInputs).toEqual([]);
		await harness.waitForIdle(context);
		await harness.close(context);
	});

	it("lets a running tool abort its owned child and continue", async () => {
		const setup = chatSetup();
		const childRun = gated(fauxAssistantMessage([fauxText("never")]));
		addTool(
			setup.registry,
			defineTool({
				name: "delegate",
				description: "Delegates and cancels",
				parameters: obj({}),
				execute: async (_args, api, callContext) => {
					const child = await api.commit(async (tx) => {
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						await configure(tx, created.id, { model: { provider: "faux", modelId: "faux-1" } });
						return created.id;
					}, callContext);
					const handle = (await api.conversation(child, callContext))!;
					const submission = await handle.submit({ type: "input", content: "child task" }, callContext);
					await childRun.reached;
					await handle.abort(callContext);
					const settledChild = await submission.wait(callContext);
					return { output: [{ type: "text", text: `child ${settledChild.status}` }] };
				},
			}),
		);
		setup.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("delegate", {}, { id: "c1" })], { stopReason: "toolUse" }),
			childRun.step,
			fauxAssistantMessage([fauxText("done")]),
		]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		expect((await (await root.submit({ type: "input", content: "go" }, context)).wait(context)).status).toBe("done");
		await harness.close(context);
	});

	it("aborts the children of a tool call that throws or is interrupted, while the run continues", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-tool-children-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const children: TaskId[] = [];
		const toolRunning = deferred();
		const setup = chatSetup();
		addTask(setup.registry, Hold);
		addTool(
			setup.registry,
			defineTool({
				name: "spawn",
				description: "Starts owned work, then throws or hangs",
				parameters: obj({ mode: str() }),
				execute: async (args, api, callContext) => {
					const child = await api.commit(async (tx) => {
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						return tx.createTask(
							Hold,
							{ name: `child.${api.callId}` },
							{ ownership: { kind: "conversation" }, conversationId: created.id },
						);
					}, callContext);
					children.push(child);
					if (args.mode === "throw") throw new Error("spawn failed");
					toolRunning.resolve();
					return aborted(callContext.abortSignal!);
				},
			}),
		);
		const call = (mode: string, id: string) =>
			fauxAssistantMessage([fauxToolCall("spawn", { mode }, { id })], { stopReason: "toolUse" });
		setup.faux.setResponses([
			call("throw", "c1"),
			fauxAssistantMessage([fauxText("after throw")]),
			call("hang", "c2"),
		]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		expect((await (await opened.root.submit({ type: "input", content: "one" }, context)).wait(context)).status).toBe(
			"done",
		);
		expect((await opened.harness.waitForTask(children[0]!, context)).state.outcome.status).toBe("aborted");

		// The second call hangs until the process stops; on reopen it is interrupted.
		const second = (await opened.root.submit({ type: "input", content: "two" }, context)).id;
		await toolRunning.promise;
		await opened.harness.close(context);
		setup.faux.setResponses([fauxAssistantMessage([fauxText("after interrupt")])]);
		opened = await openChat(await openNodeSqliteStorage(path), setup);
		opened.harness.resume();
		expect((await opened.harness.waitForTask(children[1]!, context)).state.outcome.status).toBe("aborted");
		expect((await (await opened.harness.submission(second, context))!.wait(context)).status).toBe("done");
		const tools = (await opened.harness.commit((tx) => tx.scanTasks({ kind: "nycode.tool" }, 10), context)).items;
		expect(tools.map((task) => task.state.status === "terminal" && task.state.outcome.status)).toEqual([
			"failed",
			"failed",
		]);
		await opened.harness.close(context);
	});

	it("reruns a replay-safe subagent tool after a restart with the same child and submission", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-safe-subagent-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const children: ConversationId[] = [];
		const setup = chatSetup();
		addTool(
			setup.registry,
			defineTool({
				name: "subagent",
				description: "Delegates",
				parameters: obj({}),
				replay: "safe",
				execute: async (_args, api, callContext) => {
					const child = await api.commit(async (tx) => {
						const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
						if (existing !== undefined) return existing.id;
						const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
						await configure(tx, created.id, { model: { provider: "faux", modelId: "faux-1" } });
						return created.id;
					}, callContext);
					children.push(child);
					const request = { type: "input", content: "child task", requestId: `subagent:${api.taskId}` } as const;
					const submission = await (await api.conversation(child, callContext))!.submit(request, callContext);
					const settled = await submission.wait(callContext);
					return { output: [{ type: "text", text: settled.status }] };
				},
			}),
		);
		const childRun = gated(fauxAssistantMessage([fauxText("never")]));
		setup.faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", {}, { id: "c1" })], { stopReason: "toolUse" }),
			childRun.step,
		]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		const input = (await opened.root.submit({ type: "input", content: "go" }, context)).id;
		await childRun.reached;
		await opened.harness.close(context);

		setup.faux.setResponses([
			fauxAssistantMessage([fauxText("child answer")]),
			fauxAssistantMessage([fauxText("done")]),
		]);
		opened = await openChat(await openNodeSqliteStorage(path), setup);
		expect((await (await opened.harness.submission(input, context))!.wait(context)).status).toBe("done");
		expect(children).toHaveLength(2);
		expect(children[1]).toBe(children[0]);
		const child = (await opened.harness.conversation(children[0]!, context))!;
		const entries = (await child.entries({}, 100, undefined, context)).items;
		expect(entries.filter((entry) => entry.kind === "nycode.user")).toHaveLength(1);
		const results = (await opened.root.context(context)).messages.filter((message) => message.role === "toolResult");
		expect(results.map((message) => message.isError)).toEqual([false]);
		await opened.harness.close(context);
	});

	it("lets a background supervisor resubmit after a restart without submitting twice", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-supervisor-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const Children = defineDoc<{ child?: ConversationId }>({
			checkpointWhen: () => false,
			kind: "test.children",
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({}),
		});
		const Supervisor = defineTask<{ parent: ConversationId }, { phase: "run" }, { answer: EntryId }>({
			name: "test.supervisor",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (task, runtime, ctx) => {
					const id = (await runtime.snapshot(Children, task.input.parent, ctx))!.child!;
					const child = (await runtime.conversation(id, ctx))!;
					const submission = await child.submit({ type: "input", content: "work", requestId: "stable" }, ctx);
					const settled = await submission.wait(ctx);
					if (settled.status !== "done" || settled.type !== "input") throw new Error(settled.status);
					await runtime.commit(
						() => ({ status: "terminal", outcome: { status: "completed", result: { answer: settled.answer } } }),
						ctx,
					);
				},
			},
			abort: (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
		});
		const setup = chatSetup();
		addTask(setup.registry, Supervisor);
		const first = gated(fauxAssistantMessage([fauxText("never")]));
		setup.faux.setResponses([first.step, fauxAssistantMessage([fauxText("answer")])]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		const root = opened.root;
		const { supervisor, child } = await root.commit(async (tx) => {
			const supervisor = await tx.createTask(
				Supervisor,
				{ parent: root.id },
				{ ownership: { kind: "conversation" }, background: true },
			);
			const created = await tx.createConversation({ ownership: { kind: "task", taskId: supervisor } });
			await configure(tx, created.id, { model: { provider: "faux", modelId: "faux-1" } });
			(await tx.doc(Children, root.id)).child = created.id;
			return { supervisor, child: created.id };
		}, context);
		opened.harness.resume();
		// The submission is admitted and its generation requested; then the process stops.
		await first.reached;
		await opened.harness.close(context);

		opened = await openChat(await openNodeSqliteStorage(path), setup);
		opened.harness.resume();
		const done = await opened.harness.waitForTask(supervisor, context);
		expect(done.state.outcome.status).toBe("completed");
		const childConversation = (await opened.harness.conversation(child, context))!;
		const entries = (await childConversation.entries({}, 100, undefined, context)).items;
		expect(entries.filter((entry) => entry.kind === "nycode.user")).toHaveLength(1);
		// The root never waited for the background supervisor.
		await opened.root.waitForIdle(context);
		await opened.harness.close(context);
	});
});
