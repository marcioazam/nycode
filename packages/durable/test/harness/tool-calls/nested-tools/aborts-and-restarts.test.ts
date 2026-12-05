// Nested tool calls across restarts, cancelled waits, concurrent keys, interrupted callers, nesting.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAbortSignal } from "@nycode/chord/context";
import {
	LiveDoc,
	MemoryStorage,
	type NestedToolExecutionResult,
	type ToolTaskInput,
	type ToolTaskResult,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { allEntries, chatSetup, openChat } from "../../../support/chat-support.ts";
import { addTool } from "../../../support/harness-support.ts";
import { endedAt, slotsOf, startOrder, viewHistory } from "../../../support/live-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, deferred } from "../../../support/task-support.ts";
import {
	call,
	DONE,
	directories,
	echoTool,
	nestedText,
	results,
	runOnce,
	text,
	tool,
	toolTasks,
} from "./nested-tools-test-support.ts";

describe("nested tool calls", () => {
	it("reattaches a replay-safe caller to the nested calls it made before a restart", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-nested-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		const blocked = deferred();
		let runs = 0;
		addTool(
			setup.registry,
			tool(
				"batch",
				async (_args, api, callContext) => {
					runs++;
					const first = await api.executeTool("echo", { text: "a" }, callContext);
					if (runs === 1) {
						blocked.resolve();
						await aborted(callContext.abortSignal!);
					}
					// A call new to the rerun: its slot, after the reattached one's, is found and finishes.
					const second = await api.executeTool("echo", { text: "b" }, callContext);
					return { output: [{ type: "text", text: `run ${runs}: ${nestedText(first)}, ${nestedText(second)}` }] };
				},
				{ replay: "safe" },
			),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		const id = (await opened.root.submit({ type: "input", content: "go" }, context)).id;
		await blocked.promise;
		await opened.harness.close(context);

		opened = await openChat(await openNodeSqliteStorage(path), setup);
		opened.harness.resume();
		expect((await (await opened.harness.submission(id, context))!.wait(context)).status).toBe("done");
		expect(runs).toBe(2);
		expect(echo.state.runs).toBe(2);
		expect(text(results(await allEntries(opened.root))[0])).toBe("run 2: echo a, echo b");
		const tasks = await toolTasks(opened.harness);
		expect(tasks.filter((task) => (task.input as ToolTaskInput).kind === "nested")).toHaveLength(2);
		const outcome = tasks[1]!.state.status === "terminal" ? tasks[1]!.state.outcome : undefined;
		expect((outcome?.result as ToolTaskResult | undefined)?.kind).toBe("nested");
		await opened.harness.close(context);
	});

	it("stops only the wait when a caller cancels it; the call runs on and its key returns its result", async () => {
		const setup = chatSetup();
		const cancel = new AbortController();
		const release = deferred();
		const attempts: string[] = [];
		let retry: NestedToolExecutionResult | undefined;
		addTool(
			setup.registry,
			tool("slow", async () => {
				cancel.abort(new Error("cancelled"));
				await release.promise;
				return { output: [{ type: "text", text: "slow done" }] };
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				const cancelled = withAbortSignal(cancel.signal, callContext);
				await api.executeTool("slow", {}, cancelled, { key: "same" }).then(
					() => attempts.push("first done"),
					() => attempts.push("first cancelled"),
				);
				release.resolve();
				retry = await api.executeTool("slow", {}, callContext, { key: "same" });
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(attempts).toEqual(["first cancelled"]);
		expect(retry).toMatchObject({ isError: false, structuredOutput: "slow done" });
		expect(await toolTasks(harness)).toHaveLength(2);
		await harness.close(context);
	});

	it("admits one nested call for a key used by concurrent calls", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		let both: NestedToolExecutionResult[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				both = await Promise.all([
					api.executeTool("echo", { text: "a" }, callContext, { key: "k" }),
					api.executeTool("echo", { text: "a" }, callContext, { key: "k" }),
				]);
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		expect(echo.state.runs).toBe(1);
		expect(both.map((result) => nestedText(result))).toEqual(["echo a", "echo a"]);
		expect(await toolTasks(harness)).toHaveLength(2);
		await harness.close(context);
	});

	it("aborts left-running nested calls of a caller interrupted while it cleaned them up", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-nested-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const setup = chatSetup();
		const running = deferred();
		const cleaning = deferred();
		const release = deferred();
		let hangRuns = 0;
		addTool(
			setup.registry,
			tool("hang", async (_args, api, callContext) => {
				hangRuns++;
				api.output("partial\n");
				await api.details({ step: 1 }, callContext);
				running.resolve();
				await aborted(callContext.abortSignal!).catch(() => {});
				// The caller's cleanup waits for this abort; hold it there until the Harness closes.
				cleaning.resolve();
				await release.promise;
				throw new Error("aborted");
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				void api.executeTool("hang", {}, callContext).catch(() => {});
				await running.promise;
				return { output: [{ type: "text", text: "returned early" }] };
			}),
		);
		setup.faux.setResponses([call("batch"), DONE]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		const id = (await opened.root.submit({ type: "input", content: "go" }, context)).id;
		await cleaning.promise;
		const closed = opened.harness.close(context);
		release.resolve();
		await closed;

		opened = await openChat(await openNodeSqliteStorage(path), setup);
		opened.harness.resume();
		expect((await (await opened.harness.submission(id, context))!.wait(context)).status).toBe("done");
		await opened.harness.waitForIdle(context);
		// The caller is replay-unsafe: it reports the interruption, and its cleanup aborts the nested call.
		const [result] = results(await allEntries(opened.root));
		expect(result).toMatchObject({ toolCallId: "c1", isError: true });
		expect(text(result)).toContain("Tool batch was interrupted");
		const [, child] = await toolTasks(opened.harness);
		expect(child!.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
		expect(hangRuns).toBe(1);
		expect(await opened.harness.snapshot(LiveDoc, opened.root.id, context)).toEqual({});
		await opened.harness.close(context);
	});

	it("aborts a nested call whose admission was still committing when its caller returned", async () => {
		const setup = chatSetup();
		addTool(setup.registry, echoTool().registration);
		addTool(
			setup.registry,
			tool("hang", async (_args, _api, callContext) => aborted(callContext.abortSignal!)),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				await api.executeTool("echo", { text: "warm" }, callContext, { key: "warm" });
				void api.executeTool("hang", {}, callContext, { key: "late" }).catch(() => {});
				return {};
			}),
		);
		const { harness, root, status } = await runOnce(setup, [call("batch"), DONE]);
		expect(status).toBe("done");
		const late = (await toolTasks(harness)).find((task) => {
			const input = task.input as ToolTaskInput;
			return input.kind === "nested" && input.call.name === "hang";
		});
		expect(late!.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	it("aborts every left-running nested call before waiting for any", async () => {
		const setup = chatSetup();
		const bAborted = deferred();
		const started = { a: deferred(), b: deferred() };
		// A only stops once B was told to stop.
		addTool(
			setup.registry,
			tool("a", async () => {
				started.a.resolve();
				await bAborted.promise;
				return {};
			}),
		);
		addTool(
			setup.registry,
			tool("b", async (_args, _api, callContext) => {
				started.b.resolve();
				await aborted(callContext.abortSignal!).catch(() => {});
				bAborted.resolve();
				throw new Error("aborted");
			}),
		);
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				void api.executeTool("a", {}, callContext, { key: "a" }).catch(() => {});
				void api.executeTool("b", {}, callContext, { key: "b" }).catch(() => {});
				await Promise.all([started.a.promise, started.b.promise]);
				return {};
			}),
		);
		const { harness, status } = await runOnce(setup, [call("batch"), DONE]);
		expect(status).toBe("done");
		const nested = (await toolTasks(harness)).filter((task) => (task.input as ToolTaskInput).kind === "nested");
		expect(nested.map((task) => task.state.status)).toEqual(["terminal", "terminal"]);
		await harness.close(context);
	});

	it("rejects explicit keys that are empty, have a slash, are __proto__, or are positive integers", async () => {
		const setup = chatSetup();
		addTool(setup.registry, echoTool().registration);
		const errors: string[] = [];
		addTool(
			setup.registry,
			tool("batch", async (_args, api, callContext) => {
				for (const key of ["", "a/b", "__proto__", "7"]) {
					await api
						.executeTool("echo", {}, callContext, { key })
						.catch((error: Error) => errors.push(error.message));
				}
				return {};
			}),
		);
		const { harness } = await runOnce(setup, [call("batch"), DONE]);
		const rule = 'must be non-empty, without "/", not "__proto__", and not a positive integer';
		expect(errors).toEqual([
			`Nested call key "" ${rule}`,
			`Nested call key "a/b" ${rule}`,
			`Nested call key "__proto__" ${rule}`,
			`Nested call key "7" ${rule}`,
		]);
		await harness.close(context);
	});

	it("runs nested calls of nested calls, and ends them children first", async () => {
		const setup = chatSetup();
		const echo = echoTool();
		addTool(setup.registry, echo.registration);
		addTool(
			setup.registry,
			tool("inner", async (_args, api, callContext) => {
				const result = await api.executeTool("echo", { text: "deep" }, callContext, { key: "x" });
				return { output: [{ type: "text", text: nestedText(result) }] };
			}),
		);
		addTool(
			setup.registry,
			tool("outer", async (_args, api, callContext) => {
				const result = await api.executeTool("inner", {}, callContext);
				return { output: [{ type: "text", text: nestedText(result) }] };
			}),
		);
		setup.faux.setResponses([call("outer"), DONE]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const history = await viewHistory(harness, root.id);
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		await harness.waitForIdle(context);
		history.detach();
		expect(text(results(await allEntries(root))[0])).toBe("echo deep");
		const [outer, inner, deep] = await toolTasks(harness);
		expect([inner!.owner, deep!.owner]).toEqual([outer!.id, inner!.id]);
		const states = history.live();
		expect(startOrder(states)).toEqual(["c1", "c1/1", "c1/1/x"]);
		expect(slotsOf(states, "c1/1/x").find((slot) => slot !== undefined)).toMatchObject({ parentCallId: "c1/1" });
		// Children end first.
		expect(endedAt(states, "c1/1/x")).toBeLessThan(endedAt(states, "c1/1"));
		expect(endedAt(states, "c1/1")).toBeLessThan(endedAt(states, "c1"));
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});
});
