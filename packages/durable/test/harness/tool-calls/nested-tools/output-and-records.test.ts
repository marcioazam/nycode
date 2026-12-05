// Nested tool calls' output, progress, slots and results, and tool task records of versions 1 and 2.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@nycode/ai";
import { applyImmutable } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import {
	AssistantEntry,
	type ConversationView,
	LiveDoc,
	type LiveState,
	MemoryStorage,
	type NestedToolExecutionResult,
	type TaskId,
	ToolTask,
	type ToolTaskInput,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { commitWrites } from "../../../../src/testing/storage/commit-writes.ts";
import { allEntries, type ChatSetup, chatSetup, openChat } from "../../../support/chat-support.ts";
import { addHooks, addTool } from "../../../support/harness-support.ts";
import { nestedResultOf, nestedResults, viewHistory } from "../../../support/live-support.ts";
import { context, onValue } from "../../../support/session-support.ts";
import { aborted, deferred, eventually } from "../../../support/task-support.ts";
import { withUndefinedKey } from "../../../support/undefined-key.ts";
import {
	call,
	DONE,
	directories,
	echoTool,
	results,
	runOnce,
	text,
	tool,
	toolTasks,
} from "./nested-tools-test-support.ts";

describe("nested tool calls", () => {
	it("reports the output of several running nested calls, and shows them to a late subscriber", async () => {
		const setup = chatSetup();
		const release = deferred();
		const running = { one: deferred(), two: deferred() };
		const wrote = { one: deferred(), two: deferred() };
		addTool(
			setup.registry,
			tool("slow", async (args, api, callContext) => {
				const name = args.text as "one" | "two";
				running[name].resolve();
				await wrote[name].promise;
				api.output(`${name}\n`);
				await api.details({ name }, callContext);
				await release.promise;
				return {};
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await Promise.all([
					api.executeTool("slow", { text: "one" }, callContext),
					api.executeTool("slow", { text: "two" }, callContext),
				]);
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await Promise.all([running.one.promise, running.two.promise]);
		const watch = await root.watch(context);
		const nestedOf = (view: ConversationView) => (view.docs["nycode.live"] as LiveState).nestedTools ?? [];
		expect(nestedOf(watch.value).map((slot) => [slot.callId, slot.status])).toEqual([
			["c1/1", "running"],
			["c1/2", "running"],
		]);
		// Each value's operations rebuild the next one, the late subscriber's starting value included.
		let replayed = watch.value;
		const outputs: [string | undefined, string | undefined][] = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				replayed = applyImmutable(replayed, ops);
				expect(replayed).toEqual(value);
				const [one, two] = nestedOf(value);
				outputs.push([one?.output, two?.output]);
			}),
		);
		// The second slot writes first, so a wrong slot index in the update path would show.
		wrote.two.resolve();
		await eventually(() => outputs.at(-1)?.[1] === "two\n");
		expect(outputs.at(-1)).toEqual([undefined, "two\n"]);
		wrote.one.resolve();
		await eventually(() => outputs.at(-1)?.[0] === "one\n");
		expect(outputs.at(-1)).toEqual(["one\n", "two\n"]);
		release.resolve();
		await submission.wait(context);
		await watch.stop();
		await harness.close(context);
	});

	it("commits only the status of a nested call made with progress: false, and keeps its output in the result", async () => {
		const setup = chatSetup();
		const running = deferred();
		const release = deferred();
		addTool(
			setup.registry,
			tool("chatty", async (_args, api, callContext) => {
				api.output("line\n");
				api.diagnostic({ severity: "info", message: "note" });
				await api.details({ step: 1 }, callContext);
				running.resolve();
				await release.promise;
				return {};
			}),
		);
		let result: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				result = await api.executeTool("chatty", {}, callContext, { progress: false });
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		// `details()` resolved before this, so a progress commit would have landed already.
		await running.promise;
		const [slot] = (await harness.snapshot(LiveDoc, root.id, context))!.nestedTools!;
		expect(slot).toEqual({
			callId: "c1/1",
			parentCallId: "c1",
			parentTaskId: expect.any(Number),
			name: "chatty",
			taskId: expect.any(Number),
			arguments: {},
			status: "running",
		});
		release.resolve();
		await submission.wait(context);
		expect(result).toMatchObject({
			structuredOutput: "line\n",
			details: { step: 1 },
			diagnostics: [{ severity: "info", message: "note" }],
		});
		await harness.close(context);
	});

	it("loses the running output of a nested call made with progress: false when it is aborted", async () => {
		const setup = chatSetup();
		const running = deferred();
		addTool(
			setup.registry,
			tool("chatty", async (_args, api, callContext) => {
				api.output("line\n");
				api.diagnostic({ severity: "info", message: "note" });
				await api.details({ step: 1 }, callContext);
				running.resolve();
				return aborted(callContext.abortSignal!);
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				void api.executeTool("chatty", {}, callContext, { progress: false }).catch(() => {});
				await running.promise;
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		const nested = nestedResults(harness);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await harness.waitForIdle(context);
		history.detach();
		// The abort's result is built from the slot, which never got the output.
		const result = nestedResultOf(history.live(), nested, "c1/1")!;
		expect(result).toMatchObject({ isError: true });
		expect(result).not.toHaveProperty("structuredOutput");
		expect(result).not.toHaveProperty("details");
		expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["aborted"]);
		await harness.close(context);
	});

	it("shows a nested call's arguments in its slot: as made, then, unbounded, as it runs with them", async () => {
		const setup = chatSetup();
		const hookEntered = deferred();
		const hookRelease = deferred();
		const running = deferred();
		const release = deferred();
		const large = "x".repeat(64 * 1024);
		addTool(
			setup.registry,
			tool("slow", async () => {
				running.resolve();
				await release.promise;
				return {};
			}),
		);
		addHooks(setup.registry, ToolTask, {
			beforeTool: async (hookCall) => {
				if (hookCall.parent === undefined) return undefined;
				hookEntered.resolve();
				await hookRelease.promise;
				return { arguments: { text: large } };
			},
		});
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("slow", { text: "asked" }, callContext);
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		const slot = async () => (await harness.snapshot(LiveDoc, root.id, context))!.nestedTools![0]!;
		await hookEntered.promise;
		expect(await slot()).toMatchObject({ status: "pending", arguments: { text: "asked" } });
		hookRelease.resolve();
		await running.promise;
		expect(await slot()).toMatchObject({ status: "running", arguments: { text: large } });
		release.resolve();
		await submission.wait(context);
		await harness.waitForIdle(context);
		// The slot showed the arguments the call runs with; the task input keeps the ones it was made with.
		const nested = (await toolTasks(harness)).find((task) => (task.input as ToolTaskInput).kind === "nested");
		expect(nested!.input as ToolTaskInput).toMatchObject({ call: { arguments: { text: "asked" } } });
		await harness.close(context);
	});

	it("runs a nested call whose repaired arguments set an optional property to undefined", async () => {
		const setup = chatSetup();
		const seen: unknown[] = [];
		addTool(
			setup.registry,
			tool(
				"repaired",
				async (args) => {
					seen.push(args);
					return {};
				},
				{ prepareArguments: () => withUndefinedKey({}, "text") },
			),
		);
		let result: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				result = await api.executeTool("repaired", { text: "x" }, callContext);
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(result).toMatchObject({ isError: false });
		expect(seen).toEqual([{}]);
		await harness.close(context);
	});

	it("finds each nested call's slot after slots in the middle were removed", async () => {
		const setup = chatSetup();
		addTool(setup.registry, echoTool().registration);
		addTool(
			setup.registry,
			tool("inner", async (_args, api, callContext) => {
				await api.executeTool("echo", { text: "m1" }, callContext);
				await api.executeTool("echo", { text: "m2" }, callContext);
				return {};
			}),
		);
		const before = deferred();
		const checked = deferred();
		let slots: { callId: string; status: string; summary?: unknown }[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("echo", { text: "n1" }, callContext);
				// n2 makes m1 and m2 and settles, which removes them from between n2 and n3.
				await api.executeTool("inner", {}, callContext);
				await api.executeTool("echo", { text: "n3" }, callContext);
				await api.executeTool("echo", { text: "n4" }, callContext);
				const live = await api.snapshot(LiveDoc, api.conversationId, callContext);
				slots = (live?.nestedTools ?? []).map(({ callId, status, summary }) => ({ callId, status, summary }));
				before.resolve();
				await checked.promise;
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await before.promise;
		const done = { status: "done", summary: { isError: false, durationMs: expect.any(Number) } };
		expect(slots).toEqual(["c1/1", "c1/2", "c1/3", "c1/4"].map((callId) => ({ callId, ...done })));
		checked.resolve();
		await submission.wait(context);
		await harness.close(context);
	});

	it("gives callers a result with its task ID and only diagnostics for a nested call the scheduler faulted", async () => {
		const setup = chatSetup();
		// Details that are not JSON make the result commit throw, so the task faults and stores no result.
		addTool(
			setup.registry,
			tool("echo", async () => ({ details: { count: 1n } as unknown as JsonValue })),
		);
		let result: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				result = await api.executeTool("echo", { text: "a" }, callContext);
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		const [, child] = await toolTasks(harness);
		expect(child!.state).toMatchObject({ status: "terminal", outcome: { status: "faulted" } });
		expect(result).toEqual({
			taskId: child!.id,
			isError: true,
			diagnostics: [{ severity: "error", code: "faulted", message: expect.stringContaining("Tool echo failed") }],
		});
		await harness.close(context);
	});

	it("gives callers what a schema-less tool streamed before it threw", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("fails", async (_args, api) => {
				api.output("half way\n");
				throw new Error("broke");
			}),
		);
		let result: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				result = await api.executeTool("fails", {}, callContext);
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(result).toMatchObject({
			isError: true,
			structuredOutput: "half way\n",
			diagnostics: [{ code: "tool_error", message: "broke" }],
		});
		await harness.close(context);
	});

	it("shows a finished nested call as a done slot with its summary until its caller settles", async () => {
		const setup = chatSetup();
		const release = deferred();
		const checked = deferred();
		// Diagnostics win over output for the error text, which is cut to 500 characters.
		addTool(
			setup.registry,
			tool("verbose", async () => ({
				output: [{ type: "text", text: "ignored" }],
				isError: true,
				diagnostics: [{ severity: "error", message: "e".repeat(600) }],
			})),
		);
		const usage: Usage = {
			input: 1,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 3,
			cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
		};
		addTool(setup.registry, echoTool().registration);
		addTool(
			setup.registry,
			tool("paid", async () => ({ usage })),
		);
		// An error with mixed content: programs get the list, the summary its text.
		addTool(
			setup.registry,
			tool("broken", async () => ({
				output: [
					{ type: "text", text: "bad image" },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
				],
				isError: true,
			})),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("echo", { text: "a" }, callContext);
				await api.executeTool("missing", {}, callContext);
				await api.executeTool("paid", {}, callContext);
				await api.executeTool("broken", {}, callContext);
				await api.executeTool("verbose", {}, callContext);
				checked.resolve();
				await release.promise;
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await checked.promise;
		const slots = (await harness.snapshot(LiveDoc, root.id, context))!.nestedTools!;
		expect(slots.map(({ callId, status, summary }) => ({ callId, status, summary }))).toEqual([
			{ callId: "c1/1", status: "done", summary: { isError: false, durationMs: expect.any(Number) } },
			{
				callId: "c1/2",
				status: "done",
				summary: { isError: true, durationMs: expect.any(Number), error: "Tool missing is not available" },
			},
			{ callId: "c1/3", status: "done", summary: { isError: false, durationMs: expect.any(Number), usage } },
			{
				callId: "c1/4",
				status: "done",
				summary: { isError: true, durationMs: expect.any(Number), error: "bad image" },
			},
			{
				callId: "c1/5",
				status: "done",
				summary: { isError: true, durationMs: expect.any(Number), error: "e".repeat(500) },
			},
		]);
		release.resolve();
		await submission.wait(context);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("migrates version 1 tool task input to a model-issued call", () => {
		const migrate = ToolTask.definition.migrate!;
		expect(migrate({ assistant: 3, callId: "c1" }, { phase: "call" }, 1)).toEqual({
			input: { kind: "model", assistant: 3, callId: "c1" },
			checkpoint: { phase: "call" },
		});
	});

	// #11043
	it("keeps version 2 tool task input as it is", () => {
		const migrate = ToolTask.definition.migrate!;
		const model = { kind: "model", assistant: 3, callId: "c1" };
		const nested = {
			kind: "nested",
			parent: 7,
			parentCallId: "c1",
			key: "k",
			call: { type: "toolCall", id: "c1/k", name: "echo", arguments: {} },
		};
		expect(migrate(model, { phase: "call" }, 2).input).toEqual(model);
		expect(migrate(nested, { phase: "call" }, 2).input).toEqual(nested);
	});
});

describe("tool task version 1 and 2 records", () => {
	/**
	 * Store a live tool task for call `c1` of an assistant entry, close, and rewrite its record as `version` stored it,
	 * with `checkpoint`: version 1 had `{ assistant, callId }` input, version 2 added `kind`. Returns the storage path
	 * and the task ID.
	 */
	async function storeVersion(
		setup: ChatSetup,
		checkpoint: JsonValue,
		version: 1 | 2 = 1,
	): Promise<{ path: string; id: TaskId }> {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-tool-v1-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		// No submission, so the Harness never starts scheduling and the task stays pending.
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		const id = await root.commit(async (tx) => {
			const entry = await tx.appendEntry(AssistantEntry, root.id, { model: [call("echo", { text: "old" })] });
			return tx.createTask(
				ToolTask,
				{ kind: "model", assistant: entry.id, callId: "c1" },
				{ ownership: { kind: "conversation" } },
			);
		}, context);
		await harness.close(context);
		const storage = await openNodeSqliteStorage(path);
		const record = (await storage.task(id, context))!;
		const { kind: _kind, ...version1 } = record.input as Extract<ToolTaskInput, { kind: "model" }>;
		const input = version === 1 ? version1 : record.input;
		const state = { ...record.state, checkpoint } as typeof record.state;
		await commitWrites(
			storage,
			[{ type: "task", value: { ...record, version, input, state } as typeof record }],
			context,
		);
		await storage.close(context);
		return { path, id };
	}

	it("migrates a pending version 1 task and runs it as a model-issued call", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const { path, id } = await storeVersion(setup, { phase: "call" });
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		expect((await harness.getTask(id, context))?.version).toBe(1);
		harness.resume();
		const settled = await harness.waitForTask(id, context);
		expect(settled.version).toBe(4);
		expect(settled.input).toMatchObject({ kind: "model", callId: "c1" });
		expect(settled.state.outcome).toMatchObject({ status: "completed", result: { kind: "model" } });
		expect(echo.state.runs).toBe(1);
		const [result] = results(await allEntries(root));
		expect([result!.toolCallId, text(result)]).toEqual(["c1", "echo old"]);
		await harness.close(context);
	});

	it("migrates a version 1 task interrupted after intent and settles it interrupted", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const intent = { phase: "execute", arguments: { text: "old" }, replay: "unsafe" };
		const { path, id } = await storeVersion(setup, intent);
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		harness.resume();
		const settled = await harness.waitForTask(id, context);
		expect(settled.version).toBe(4);
		expect(settled.state.outcome).toMatchObject({ status: "failed", result: { kind: "model" } });
		expect(echo.state.runs).toBe(0);
		const [result] = results(await allEntries(root));
		expect(result).toMatchObject({ toolCallId: "c1", isError: true });
		expect(text(result)).toContain("Tool echo was interrupted");
		await harness.close(context);
	});

	// #11043
	it("reserves a stored version 2 task under version 4 and runs it as a model-issued call", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const { path, id } = await storeVersion(setup, { phase: "call" }, 2);
		const { harness, root } = await openChat(await openNodeSqliteStorage(path), setup);
		expect((await harness.getTask(id, context))?.version).toBe(2);
		harness.resume();
		const settled = await harness.waitForTask(id, context);
		expect(settled.version).toBe(4);
		expect(settled.input).toEqual({ kind: "model", assistant: expect.any(Number), callId: "c1" });
		expect(settled.state.outcome).toMatchObject({ status: "completed", result: { kind: "model" } });
		expect(echo.state.runs).toBe(1);
		const [result] = results(await allEntries(root));
		expect([result!.toolCallId, text(result)]).toEqual(["c1", "echo old"]);
		await harness.close(context);
	});
});
