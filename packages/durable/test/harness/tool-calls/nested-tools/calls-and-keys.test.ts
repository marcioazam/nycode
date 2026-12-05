// Nested tool calls: tasks, hooks, keys, aborts with the caller, usage and reports.

import type { Usage } from "@nycode/ai";
import {
	defineTool,
	LiveDoc,
	MemoryStorage,
	NestedCallDoc,
	type NestedToolExecutionResult,
	type TaskId,
	type ToolHookCall,
	ToolTask,
	type ToolTaskInput,
	UsageDoc,
} from "@nycode/durable";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { allEntries, chatSetup, openChat } from "../../../support/chat-support.ts";
import { addHooks, addTool } from "../../../support/harness-support.ts";
import {
	endedAt,
	nestedResultOf,
	nestedResults,
	slotsOf,
	startOrder,
	viewHistory,
} from "../../../support/live-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, deferred } from "../../../support/task-support.ts";
import {
	call,
	DONE,
	echoTool,
	nestedText,
	results,
	runOnce,
	text,
	tool,
	toolTasks,
} from "./nested-tools-test-support.ts";

describe("nested tool calls", () => {
	it("stores one document per nested call, keyed by its key, written only by that call", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await Promise.all([
					api.executeTool("echo", { text: "a" }, callContext),
					api.executeTool("echo", { text: "b" }, callContext, { key: "named" }),
				]);
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const storage = new MemoryStorage();
		// Per document written, the keys of the nested calls it holds.
		const written: { kind: string; key: string | undefined }[] = [];
		const commit = storage.commit.bind(storage);
		storage.commit = (batches, receive, commitContext) => {
			for (const write of batches.flat()) {
				if (write.type === "document.create") written.push({ kind: write.record.kind, key: write.record.key });
			}
			return commit(batches, receive, commitContext);
		};
		const { harness, root } = await openChat(storage, setup);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		const nested = written.filter((write) => write.kind.startsWith("nycode.tool."));
		expect(nested).toEqual([
			{ kind: NestedCallDoc.definition.kind, key: "1" },
			{ kind: NestedCallDoc.definition.kind, key: "named" },
		]);
		await harness.close(context);
	});

	it("rejects a nested call of an aborted caller and leaves no document for it", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const started = deferred();
		const marked = deferred();
		let rejected: unknown;
		let caller: TaskId | undefined;
		addTool(
			setup.registry,
			tool("late", async (_args, api) => {
				caller = api.taskId;
				started.resolve();
				await marked.promise;
				// Its context is aborted too, so pass one that is not: the admission itself must refuse.
				try {
					await api.executeTool("echo", { text: "a" }, context);
				} catch (error) {
					rejected = error;
				}
				return {};
			}),
		);
		setup.faux.setResponses([call("late"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await started.promise;
		await harness.commit(async (tx) => {
			const record = (await tx.task(caller!))!;
			(tx as unknown as { setTask(value: unknown): void }).setTask({ ...record, abortRequested: true });
		}, context);
		marked.resolve();
		await submission.wait(context);
		expect(String(rejected)).toMatch(/abort mark|aborted|has settled/);
		expect(await harness.snapshot(NestedCallDoc, caller!, "1", context)).toBeUndefined();
		await harness.close(context);
	});

	it("runs a nested call as its own tool task and returns its result to the caller, not the transcript", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		let nested: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				nested = await api.executeTool("echo", { text: "a" }, callContext);
				return { output: [{ type: "text", text: `got ${nestedText(nested)}` }] };
			}),
		);
		const { harness, root, status, entries } = await runOnce(setup, [call("batch"), DONE]);
		expect(status).toBe("done");
		const [parent, child] = await toolTasks(harness);
		expect(nested).toEqual({
			taskId: child!.id,
			structuredOutput: "echo a",
			isError: false,
			diagnostics: [],
			durationMs: expect.any(Number),
		});
		// One result entry: the model-issued call's, which records nothing of its nested calls.
		expect(results(entries).map((result) => [result.toolCallId, text(result)])).toEqual([["c1", "got echo a"]]);
		expect(results(entries)[0]).not.toHaveProperty("nestedCalls");
		expect(parent!.input).toMatchObject({ kind: "model", callId: "c1" });
		expect(child!.owner).toBe(parent!.id);
		expect(child!.input as ToolTaskInput).toEqual({
			kind: "nested",
			parent: parent!.id,
			parentCallId: "c1",
			key: "1",
			call: { type: "toolCall", id: "c1/1", name: "echo", arguments: { text: "a" } },
		});
		// The receipt stays small: the result lived in the caller's documents, which retired with it.
		expect(child!.state).toEqual({
			status: "terminal",
			outcome: { status: "completed", result: { kind: "nested" } },
		});
		expect(await harness.snapshot(NestedCallDoc, parent!.id, "1", context)).toBeUndefined();
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("gives each nested call its own task and call ID", async () => {
		const setup = chatSetup();
		const seen: { taskId: TaskId; callId: string }[] = [];
		addTool(
			setup.registry,
			tool("who", async (_args, api) => {
				seen.push({ taskId: api.taskId, callId: api.callId });
				return {};
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await Promise.all([
					api.executeTool("who", {}, callContext, { key: "a" }),
					api.executeTool("who", {}, callContext, { key: "b" }),
				]);
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(seen.map((each) => each.callId).sort()).toEqual(["c1/a", "c1/b"]);
		expect(new Set(seen.map((each) => each.taskId)).size).toBe(2);
		await harness.close(context);
	});

	it("runs the tool hooks on nested calls, which see their parent", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const parents: ToolHookCall["parent"][] = [];
		addHooks(setup.registry, ToolTask, {
			beforeTool: (hookCall) => {
				parents.push(hookCall.parent);
				return hookCall.parent !== undefined && hookCall.arguments.text === "secret"
					? { block: "no secrets" }
					: undefined;
			},
			afterTool: (hookCall, result) =>
				hookCall.parent === undefined ? undefined : { ...result, output: [{ type: "text", text: "rewritten" }] },
		});
		const nested: NestedToolExecutionResult[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				nested.push(await api.executeTool("echo", { text: "secret" }, callContext));
				nested.push(await api.executeTool("echo", { text: "public" }, callContext));
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		const [parent] = await toolTasks(harness);
		expect(parents).toEqual([undefined, { taskId: parent!.id, callId: "c1" }, { taskId: parent!.id, callId: "c1" }]);
		expect(nested[0]).toMatchObject({
			isError: true,
			diagnostics: [{ severity: "error", code: "blocked", message: "Tool call blocked: no secrets" }],
		});
		expect(nestedText(nested[1])).toBe("rewritten");
		expect(echo.state.runs).toBe(1);
		await harness.close(context);
	});

	it("returns an error result for an unavailable tool and invalid arguments", async () => {
		const setup = chatSetup();
		addTool(setup.registry, echoTool().registration);
		const nested: NestedToolExecutionResult[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				nested.push(await api.executeTool("missing", {}, callContext));
				nested.push(await api.executeTool("echo", { text: { not: "a string" } }, callContext));
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(nested.map((result) => [result.isError, result.diagnostics[0]?.code])).toEqual([
			[true, "tool_unavailable"],
			[true, "invalid_arguments"],
		]);
		await harness.close(context);
	});

	it("returns the call a key already names, and rejects reusing the key for another call", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		let reused: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("echo", { text: "a" }, callContext, { key: "k" });
				reused = await api.executeTool("echo", { text: "a" }, callContext, { key: "k" });
				await api.executeTool("echo", { text: "b" }, callContext, { key: "k" });
				return {};
			}),
		);
		const { harness, entries } = await runOnce(setup, [call("batch"), DONE]);
		expect(echo.state.runs).toBe(1);
		expect(nestedText(reused)).toBe("echo a");
		expect(text(results(entries)[0])).toContain(
			"Nested call c1/k was already made with another tool or other arguments",
		);
		await harness.close(context);
	});

	it("matches a reused key's arguments regardless of key order", async () => {
		const setup = chatSetup();
		let runs = 0;
		addTool(
			setup.registry,
			defineTool({
				name: "pair",
				description: "pair",
				parameters: obj({ a: str(), b: str() }),
				execute: async (args) => {
					runs++;
					return { output: [{ type: "text", text: `${args.a}${args.b}` }] };
				},
			}),
		);
		const nested: NestedToolExecutionResult[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				nested.push(await api.executeTool("pair", { a: "x", b: "y" }, callContext, { key: "k" }));
				nested.push(await api.executeTool("pair", { b: "y", a: "x" }, callContext, { key: "k" }));
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(runs).toBe(1);
		expect(nested.map((result) => nestedText(result))).toEqual(["xy", "xy"]);
		await harness.close(context);
	});

	it("aborts the nested calls a caller left running when it returns, keeping their details", async () => {
		const setup = chatSetup();
		const running = deferred();
		addTool(
			setup.registry,
			tool("hang", async (_args, api, callContext) => {
				api.output("partial\n");
				await api.details({ step: 1 }, callContext);
				running.resolve();
				return aborted(callContext.abortSignal!);
			}),
		);
		let abandoned: Promise<NestedToolExecutionResult> | undefined;
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				abandoned = api.executeTool("hang", {}, callContext);
				abandoned.catch(() => {});
				await running.promise;
				return { output: [{ type: "text", text: "returned early" }] };
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		const nested = nestedResults(harness);
		const settled = await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		expect(settled.status).toBe("done");
		await harness.waitForIdle(context);
		history.detach();
		const [result] = results(await allEntries(root));
		expect(text(result)).toBe("returned early");
		const [, child] = await toolTasks(harness);
		expect(child!.state).toMatchObject({
			status: "terminal",
			outcome: { status: "aborted", result: { kind: "nested" } },
		});
		// The aborted call's result keeps its details; programs get no partial output, which only the model read.
		const childResult = nestedResultOf(history.live(), nested, "c1/1");
		expect(childResult).toMatchObject({ isError: true, details: { step: 1 } });
		expect(childResult).not.toHaveProperty("structuredOutput");
		// The nested call ends before its caller.
		const live = history.live();
		expect(endedAt(live, "c1/1")).toBeGreaterThan(0);
		expect(endedAt(live, "c1/1")).toBeLessThan(endedAt(live, "c1"));
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("records a nested call's usage under its tool", async () => {
		const setup = chatSetup();
		const usage: Usage = {
			input: 1,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 3,
			cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
		};
		addTool(
			setup.registry,
			tool("paid", async () => ({ usage })),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("paid", {}, callContext);
				return {};
			}),
		);
		const { harness, root } = await runOnce(setup, [call("batch"), DONE]);
		expect((await harness.snapshot(UsageDoc, root.id, context))?.tools).toEqual({ paid: usage });
		await harness.close(context);
	});

	it("reports nested calls in nycode.live.nestedTools with their parent", async () => {
		const setup = chatSetup();
		const release = deferred();
		const running = deferred();
		addTool(
			setup.registry,
			tool("slow", async (_args, api, callContext) => {
				api.output("working\n");
				await api.details({ step: 1 }, callContext);
				running.resolve();
				await release.promise;
				return { output: [{ type: "text", text: "slow done" }] };
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				const result = await api.executeTool("slow", {}, callContext);
				return { output: [{ type: "text", text: nestedText(result) }] };
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		expect(history.live()[0]!.nestedTools).toBeUndefined();
		const nested = nestedResults(harness);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await running.promise;
		const live = await harness.snapshot(LiveDoc, root.id, context);
		expect(live?.nestedTools).toEqual([
			{
				callId: "c1/1",
				parentCallId: "c1",
				parentTaskId: expect.any(Number),
				name: "slow",
				taskId: expect.any(Number),
				arguments: {},
				status: "running",
				output: "working\n",
				details: { step: 1 },
			},
		]);
		release.resolve();
		await submission.wait(context);
		await harness.waitForIdle(context);
		history.detach();
		const states = history.live();
		expect(startOrder(states)).toEqual(["c1", "c1/1"]);
		expect(endedAt(states, "c1/1")).toBeLessThan(endedAt(states, "c1"));
		expect(nestedResultOf(states, nested, "c1/1")).toMatchObject({ structuredOutput: "slow done", isError: false });
		// Slots name the call's task and, for a nested call, the calling one.
		const [parent, child] = await toolTasks(harness);
		expect(slotsOf(states, "c1/1").find((slot) => slot !== undefined)).toMatchObject({
			taskId: child!.id,
			parentCallId: "c1",
			parentTaskId: parent!.id,
		});
		expect(slotsOf(states, "c1").find((slot) => slot?.taskId !== undefined)).toMatchObject({ taskId: parent!.id });
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("aborts nested calls with their caller", async () => {
		const setup = chatSetup();
		const running = deferred();
		addTool(
			setup.registry,
			tool("hang", async (_args, _api, callContext) => {
				running.resolve();
				return aborted(callContext.abortSignal!);
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("hang", {}, callContext);
				return {};
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const submission = await root.submit({ type: "input", content: "go" }, context);
		await running.promise;
		await root.abort(context);
		expect((await submission.wait(context)).status).toBe("unanswered");
		const [parent, child] = await toolTasks(harness);
		const outcome = (record: typeof parent) =>
			record!.state.status === "terminal" ? record!.state.outcome : undefined;
		expect(outcome(child)).toMatchObject({ status: "aborted", result: { kind: "nested" } });
		expect(outcome(parent)).toMatchObject({ status: "aborted", result: { kind: "model" } });
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({
			runFailure: expect.objectContaining({ reason: "aborted" }),
		});
		await harness.close(context);
	});

	it("aborts a running nested call when its caller throws", async () => {
		const setup = chatSetup();
		const running = deferred();
		addTool(
			setup.registry,
			tool("hang", async (_args, _api, callContext) => {
				running.resolve();
				return aborted(callContext.abortSignal!);
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				void api.executeTool("hang", {}, callContext).catch(() => {});
				await running.promise;
				throw new Error("caller failed");
			}),
		);
		const { harness, status, entries } = await runOnce(setup, [call("batch"), DONE]);
		expect(status).toBe("done");
		expect(text(results(entries)[0])).toContain("caller failed");
		const [, child] = await toolTasks(harness);
		expect(child!.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
		await harness.close(context);
	});
});
