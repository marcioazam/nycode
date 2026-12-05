// Tool rounds and tool results.

import type { AssistantMessage, FauxResponseStep, Models, SystemMessage } from "@nycode/ai";
import {
	AgentDoc,
	type Conversation,
	defineExtension,
	defineTask,
	GenerationTask,
	hook,
	LiveDoc,
	ToolResultEntry,
	ToolTask,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { allEntries, type ChatSetup, chatSetup } from "../../../support/chat-support.ts";
import { addHooks, addTool, type Installed } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { calls, DONE, type Execute, results, resultText, run, tool } from "./tools-test-support.ts";

describe("tool round", () => {
	it("runs input, tool call, tool result, and answer, and settles the input", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("echo", async (args) => ({
				output: [{ type: "text", text: `echo ${args.text}` }],
			})),
		);
		const { harness, root, entries, status } = await run(setup, [calls(["echo", { text: "hi" }, "c1"]), DONE]);
		expect(status).toBe("done");
		expect(entries.map((entry) => entry.kind)).toEqual([
			"nycode.user",
			"nycode.system",
			"nycode.assistant",
			"nycode.tool-result",
			"nycode.assistant",
		]);
		const system = entries[1]!.model![0] as SystemMessage;
		expect(system.toolsAdded).toEqual([
			{ name: "echo", description: "The echo tool", parameters: expect.any(Object) },
		]);
		const [result] = results(entries);
		expect(result).toMatchObject({ toolCallId: "c1", toolName: "echo", isError: false });
		expect(resultText(result!)).toBe("echo hi");
		expect(ToolResultEntry.is(entries[3]) && entries[3].data).toEqual({ diagnostics: [] });
		expect(entries[3]!.byTaskId).toBeDefined();
		// The second request sees the tool result right after its call.
		expect(setup.faux.state.callCount).toBe(2);
		expect(await harness.snapshot(LiveDoc, root.id, context)).toEqual({});
		await harness.close(context);
	});

	// #10395
	it("gives tools and hooks the Harness's models", async () => {
		const setup = chatSetup();
		const seen: unknown[] = [];
		addTool(
			setup.registry,
			tool("echo", async (_args, api) => {
				seen.push(api.models);
				return { output: [] };
			}),
		);
		addHooks(setup.registry, ToolTask, {
			beforeTool: (_call, api) => {
				seen.push(api.models);
				return undefined;
			},
		});
		const { harness, status } = await run(setup, [calls(["echo", {}, "c1"]), DONE]);
		expect(status).toBe("done");
		// One view of the host's Models that adds the Harness identity, shared by tools and hooks.
		expect(seen).toHaveLength(2);
		expect(seen[0]).toBe(seen[1]);
		expect((seen[0] as Models).getProviders()).toEqual(setup.models.getProviders());
		await harness.close(context);
	});

	it("answers calls to tools the request did not offer through a flagged tool task", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("echo", async () => ({ output: [] })),
		);
		const { harness, root, entries, status } = await run(setup, [
			calls(["ghost", {}, "c1"], ["echo", {}, "c2"]),
			DONE,
		]);
		expect(status).toBe("done");
		const [ghost, echo] = results(entries);
		expect(ghost).toMatchObject({ toolCallId: "c1", isError: true });
		expect(resultText(ghost!)).toBe("<harness>\n[error] Tool ghost is not available\n</harness>");
		expect(echo).toMatchObject({ toolCallId: "c2", isError: false });
		const ghostEntry = entries.find((entry) => ToolResultEntry.is(entry) && entry.model![0]!.role === "toolResult");
		expect(ghostEntry?.data).toEqual({
			diagnostics: [{ severity: "error", code: "tool_unavailable", message: "Tool ghost is not available" }],
		});
		// #11043: the unoffered call has its own task, so `afterTool` and `control` apply to it as to any call.
		const tasks = await harness.commit((tx) => tx.scanTasks({ conversationId: root.id }, 20), context);
		const inputs = tasks.items.filter((task) => task.kind === "nycode.tool").map((task) => task.input);
		expect(inputs).toHaveLength(2);
		expect(inputs).toContainEqual(expect.objectContaining({ callId: "c1", unoffered: true }));
		expect(inputs).toContainEqual(expect.not.objectContaining({ unoffered: true }));
		await harness.close(context);
	});

	// #11043
	it("never runs a tool the request did not offer, even when the agent has it", async () => {
		const setup = chatSetup();
		let ran = 0;
		addTool(
			setup.registry,
			tool(
				"hidden",
				async () => {
					ran++;
					return { output: [] };
				},
				{ deferred: true },
			),
		);
		const { harness, entries, status } = await run(setup, [calls(["hidden", {}, "c1"]), DONE]);
		expect(status).toBe("done");
		expect(ran).toBe(0);
		expect(resultText(results(entries)[0]!)).toBe("<harness>\n[error] Tool hidden is not available\n</harness>");
		await harness.close(context);
	});

	it("answers a call to a tool deactivated after preparation with tool_unavailable", async () => {
		const setup = chatSetup();
		const seen: string[] = [];
		addTool(
			setup.registry,
			tool("echo", async () => {
				seen.push("ran");
				return { output: [] };
			}),
		);
		let root!: Conversation;
		const deactivate: FauxResponseStep = async () => {
			await root.configure({ tools: [] }, context);
			return calls(["echo", {}, "c1"]);
		};
		const result = await run(setup, [deactivate, DONE], async (_harness, conversation) => {
			root = conversation;
		});
		expect(seen).toEqual([]);
		expect(resultText(results(result.entries)[0]!)).toBe("<harness>\n[error] Tool echo is not available\n</harness>");
		// The next preparation removes it.
		const systems = result.entries.filter((entry) => entry.kind === "nycode.system");
		expect((systems.at(-1)!.model![0] as SystemMessage).toolsRemoved).toEqual([{ name: "echo" }]);
		await result.harness.close(context);
	});

	it("removes unregistered active tools from the offer and adds them back after re-registration", async () => {
		const setup = chatSetup();
		const echo = tool("echo", async () => ({ output: [] }));
		const registration = addTool(setup.registry, echo);
		const first = await run(setup, [DONE]);
		registration.dispose();
		setup.faux.setResponses([calls(["echo", {}, "c1"]), DONE]);
		const second = await (await first.root.submit({ type: "input", content: "again" }, context)).wait(context);
		expect(second.status).toBe("done");
		let entries = await allEntries(first.root);
		const removal = entries.filter((entry) => entry.kind === "nycode.system").at(-1)!.model![0] as SystemMessage;
		expect(removal.toolsRemoved).toEqual([{ name: "echo" }]);
		expect(results(entries)[0]).toMatchObject({ isError: true });
		// The stored agent is not rewritten; the tool is only not resolved.
		expect((await first.root.agent(context)).tools).toEqual([]);

		addTool(setup.registry, echo);
		setup.faux.setResponses([DONE]);
		await (await first.root.submit({ type: "input", content: "back" }, context)).wait(context);
		entries = await allEntries(first.root);
		const addition = entries.filter((entry) => entry.kind === "nycode.system").at(-1)!.model![0] as SystemMessage;
		expect(addition.toolsAdded?.map((declared) => declared.name)).toEqual(["echo"]);
		await first.harness.close(context);
	});

	it("produces tool_unavailable when the implementation is unregistered before its task runs", async () => {
		const setup = chatSetup();
		let second!: Installed;
		addTool(
			setup.registry,
			tool(
				"first",
				async () => {
					second.dispose();
					return { output: [] };
				},
				{ executionMode: "sequential" },
			),
		);
		second = addTool(
			setup.registry,
			tool("second", async () => ({ output: [{ type: "text", text: "ran" }] })),
		);
		const { harness, entries, status } = await run(setup, [calls(["first", {}, "c1"], ["second", {}, "c2"]), DONE]);
		expect(status).toBe("done");
		const [, late] = results(entries);
		expect(resultText(late!)).toBe("<harness>\n[error] Tool second is not available\n</harness>");
		await harness.close(context);
	});

	it("reads the execution mode when a round starts and keeps it for the round", async () => {
		const setup = chatSetup();
		const events: string[] = [];
		const slow =
			(name: string): Execute =>
			async () => {
				events.push(`start ${name}`);
				// Changed after the round started: not seen by this round.
				setup.settings.toolExecution = "parallel";
				await new Promise((resolve) => setTimeout(resolve, 20));
				events.push(`end ${name}`);
				return { output: [] };
			};
		addTool(setup.registry, tool("a", slow("a")));
		addTool(setup.registry, tool("b", slow("b")));
		// Changed while the model request runs: the round that follows uses it.
		const request: FauxResponseStep = () => {
			setup.settings.toolExecution = "sequential";
			return calls(["a", {}, "c1"], ["b", {}, "c2"]);
		};
		const { harness } = await run(setup, [request, DONE]);
		expect(events).toEqual(["start a", "end a", "start b", "end b"]);
		await harness.close(context);
	});

	it("runs a round in parallel by default and sequentially when configured or required by a tool", async () => {
		const trace = async (setup: ChatSetup, prepare?: (root: Conversation) => Promise<void>): Promise<string[]> => {
			const events: string[] = [];
			const slow =
				(name: string): Execute =>
				async () => {
					events.push(`start ${name}`);
					await new Promise((resolve) => setTimeout(resolve, 20));
					events.push(`end ${name}`);
					return { output: [] };
				};
			if (setup.registry.snapshot().extension("tool:a") === undefined) addTool(setup.registry, tool("a", slow("a")));
			if (setup.registry.snapshot().extension("tool:b") === undefined) addTool(setup.registry, tool("b", slow("b")));
			const result = await run(setup, [calls(["a", {}, "c1"], ["b", {}, "c2"]), DONE], (_harness, root) =>
				prepare === undefined ? Promise.resolve() : prepare(root),
			);
			await result.harness.close(context);
			return events;
		};
		expect((await trace(chatSetup())).slice(0, 2)).toEqual(["start a", "start b"]);
		const configured = chatSetup();
		configured.settings.toolExecution = "sequential";
		const sequential = await trace(configured);
		expect(sequential).toEqual(["start a", "end a", "start b", "end b"]);
		const perTool = chatSetup();
		const events: string[] = [];
		addTool(
			perTool.registry,
			tool(
				"a",
				async () => {
					await new Promise((resolve) => setTimeout(resolve, 20));
					events.push("a");
					return { output: [] };
				},
				{ executionMode: "sequential" },
			),
		);
		addTool(
			perTool.registry,
			tool("b", async () => {
				events.push("b");
				return { output: [] };
			}),
		);
		const result = await run(perTool, [calls(["a", {}, "c1"], ["b", {}, "c2"]), DONE]);
		const tasks = await result.harness.commit((tx) => tx.scanTasks({ conversationId: result.root.id }, 20), context);
		const tools = tasks.items.filter((task) => task.kind === "nycode.tool").sort((a, b) => a.id - b.id);
		// The generation owns both tools and creates the second only after the first ended.
		const [generation] = tasks.items.filter((task) => task.kind === "nycode.generation");
		expect(tools.map((task) => task.owner)).toEqual([generation!.id, generation!.id]);
		expect(events).toEqual(["a", "b"]);
		await result.harness.close(context);
	});
});

describe("tool results", () => {
	it("uses retained output and the last details when the result omits them, with diagnostics in order", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool(
				"log",
				async (_args, api) => {
					api.output("line 1\n");
					api.output(new TextEncoder().encode("line 2\nline 3\n"));
					api.diagnostic({ severity: "info", message: "from api" });
					await api.details({ step: 1 }, context);
					await api.details({ step: 2 }, context);
					return { diagnostics: [{ severity: "warn", message: "from result" }] };
				},
				{ outputLimits: { maxLines: 2 } },
			),
		);
		const { harness, entries } = await run(setup, [calls(["log", {}, "c1"]), DONE]);
		const [result] = results(entries);
		expect(result!.details).toEqual({ step: 2 });
		expect(resultText(result!)).toBe(
			"line 1\nline 2\n|<harness>\n[info] from api\n[warn] from result\n[warn] Output truncated to its beginning: 1 lines, 7 bytes dropped\n</harness>",
		);
		const entry = entries.find((candidate) => ToolResultEntry.is(candidate));
		expect(ToolResultEntry.is(entry) && entry.data.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
			undefined,
			undefined,
			"truncated",
		]);
		await harness.close(context);
	});

	it("offers the tail window with the configured pace, not a head window, and accepts skipped output", async () => {
		const setup = { ...chatSetup(), settings: { progress: { outputIntervalMs: 250 } } };
		const windows: unknown[] = [];
		addTool(
			setup.registry,
			tool(
				"tailed",
				async (_args, api) => {
					windows.push(api.outputWindow);
					api.output("dropped\n");
					api.output("x\ny\n", { bytes: 8, newlines: 1, endsWithNewline: true });
					return {};
				},
				{ outputLimits: { maxLines: 1, retain: "tail" } },
			),
		);
		addTool(
			setup.registry,
			tool(
				"headed",
				async (_args, api) => {
					windows.push(api.outputWindow);
					return {};
				},
				{ outputLimits: { maxLines: 1 } },
			),
		);
		const { harness, entries } = await run(setup, [calls(["tailed", {}, "c1"], ["headed", {}, "c2"]), DONE]);
		expect(windows).toContainEqual({
			maxBytes: 50 * 1024,
			maxLines: 1,
			minIntervalMs: 250,
			bytesPerSecond: 100 * 1024,
		});
		expect(windows).toContainEqual(undefined);
		// 8 bytes written, 8 skipped, then "x\n" dropped by the window: 3 lines, 18 bytes in all.
		expect(resultText(results(entries).find((result) => result.toolCallId === "c1")!)).toBe(
			"y\n|<harness>\n[warn] Output truncated to its end: 3 lines, 18 bytes dropped\n</harness>",
		);
		await harness.close(context);
	});

	it("bounds explicit text content and keeps other content", async () => {
		const setup = chatSetup();
		const image = { type: "image", data: "AAAA", mimeType: "image/png" } as const;
		addTool(
			setup.registry,
			tool(
				"big",
				async () => ({
					output: [{ type: "text", text: "a\nb\n" }, image, { type: "text", text: "c\nd\n" }],
				}),
				{ outputLimits: { maxLines: 2, retain: "tail" } },
			),
		);
		const { harness, entries } = await run(setup, [calls(["big", {}, "c1"]), DONE]);
		expect(resultText(results(entries)[0]!)).toBe(
			"[image]|c\nd\n|<harness>\n[warn] Output truncated to its end: 2 lines, 4 bytes dropped\n</harness>",
		);
		await harness.close(context);
	});

	it("turns a throw into a tool_error result with the partial output", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("fail", async (_args, api) => {
				api.output("partial\n");
				throw new Error("boom");
			}),
		);
		const { harness, entries, status } = await run(setup, [calls(["fail", {}, "c1"]), DONE]);
		expect(status).toBe("done");
		const [result] = results(entries);
		expect(result!.isError).toBe(true);
		expect(resultText(result!)).toBe("partial\n|<harness>\n[error] boom\n</harness>");
		await harness.close(context);
	});

	// #10549
	it("records each result's span from the call's first run, hooks included, also for calls that did not execute", async () => {
		const setup = chatSetup();
		const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		addTool(
			setup.registry,
			tool("slow", async () => {
				await sleep(30);
				return { output: [] };
			}),
		);
		addTool(
			setup.registry,
			tool("thrower", async () => {
				await sleep(30);
				throw new Error("boom");
			}),
		);
		addHooks(setup.registry, ToolTask, {
			beforeTool: async (call) => {
				await sleep(100);
				return call.id === "blocked" ? { block: "no" } : undefined;
			},
		});
		const { harness, entries } = await run(setup, [
			calls(["slow", {}, "slow"], ["thrower", {}, "thrower"], ["slow", {}, "blocked"]),
			DONE,
		]);
		const byId = new Map(results(entries).map((result) => [result.toolCallId, result]));
		for (const id of ["slow", "thrower"]) expect(byId.get(id)?.durationMs).toBeGreaterThanOrEqual(125);
		expect(byId.get("thrower")?.isError).toBe(true);
		expect(byId.get("blocked")?.durationMs).toBeGreaterThanOrEqual(95);
		await harness.close(context);
	});

	it("validates arguments before and after beforeTool and applies blocks and replacements", async () => {
		const setup = chatSetup();
		const seen: { text?: string }[] = [];
		addTool(
			setup.registry,
			tool("echo", async (args) => {
				seen.push(args);
				return { output: [] };
			}),
		);
		addHooks(setup.registry, ToolTask, {
			beforeTool: (call) => {
				if (call.id === "block") return { block: "not today" };
				if (call.id === "throw") throw new Error("hook failed");
				if (call.id === "bad") return { arguments: { text: { not: "a string" } } };
				return { arguments: { text: `${call.arguments.text}!` } };
			},
		});
		const { harness, entries } = await run(setup, [
			calls(
				["echo", { text: 1 as unknown as string }, "coerced"],
				["echo", { text: { not: "a string" } }, "invalid"],
				["echo", {}, "block"],
				["echo", {}, "throw"],
				["echo", { text: "x" }, "bad"],
				["echo", { text: "x" }, "ok"],
			),
			DONE,
		]);
		// Parallel tools append their results in completion order.
		const byId = new Map(results(entries).map((result) => [result.toolCallId, [result.isError, resultText(result)]]));
		expect(byId.get("block")).toEqual([true, "<harness>\n[error] Tool call blocked: not today\n</harness>"]);
		expect(byId.get("throw")).toEqual([true, "<harness>\n[error] Tool call blocked: hook failed\n</harness>"]);
		expect(byId.get("bad")![0]).toBe(true);
		expect(byId.get("bad")![1]).toContain("Validation failed");
		expect(byId.get("ok")).toEqual([false, ""]);
		expect(byId.get("invalid")![0]).toBe(true);
		expect(byId.get("invalid")![1]).toContain("Validation failed");
		// nycode-ai coerces a number to a string before the first validation.
		expect(byId.get("coerced")).toEqual([false, ""]);
		expect(seen).toEqual(expect.arrayContaining([{ text: "1!" }, { text: "x!" }]));
		expect(seen).toHaveLength(2);
		await harness.close(context);
	});

	it("repairs arguments with prepareArguments before validation, and a throwing repair is invalid", async () => {
		const setup = chatSetup();
		const seen: { text?: string }[] = [];
		addTool(
			setup.registry,
			tool(
				"echo",
				async (args) => {
					seen.push(args);
					return { output: [] };
				},
				{
					prepareArguments: (args) => {
						const text = (args as { text?: unknown }).text;
						if (text === "throw") throw new Error("cannot repair");
						return typeof text === "number" ? { text: `#${text}` } : (args as { text?: string });
					},
				},
			),
		);
		const { harness, entries } = await run(setup, [
			calls(["echo", { text: 7 as unknown as string }, "fixed"], ["echo", { text: "throw" }, "broken"]),
			DONE,
		]);
		const byId = new Map(results(entries).map((result) => [result.toolCallId, resultText(result)]));
		expect(byId.get("fixed")).toBe("");
		expect(byId.get("broken")).toBe("<harness>\n[error] cannot repair\n</harness>");
		expect(seen).toEqual([{ text: "#7" }]);
		// The stored call keeps what the model sent.
		const call = (entries[2]!.model![0] as AssistantMessage).content.find((item) => item.type === "toolCall");
		expect(call?.type === "toolCall" && call.arguments).toEqual({ text: 7 });
		await harness.close(context);
	});

	it("lets the first beforeTool block win and skips later handlers", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("echo", async () => ({ output: [] })),
		);
		const asked: string[] = [];
		addHooks(setup.registry, ToolTask, {
			beforeTool: () => {
				asked.push("first");
				return { block: "first says no" };
			},
		});
		addHooks(setup.registry, ToolTask, {
			beforeTool: () => {
				asked.push("second");
				return { block: "second says no" };
			},
		});
		const { harness, entries } = await run(setup, [calls(["echo", {}, "c1"]), DONE]);
		expect(asked).toEqual(["first"]);
		expect(resultText(results(entries)[0]!)).toBe("<harness>\n[error] Tool call blocked: first says no\n</harness>");
		await harness.close(context);
	});

	it("chains afterTool replacements and observes the round with afterTools", async () => {
		const setup = chatSetup();
		addTool(
			setup.registry,
			tool("echo", async () => ({ output: [{ type: "text", text: "raw" }] })),
		);
		addHooks(setup.registry, ToolTask, {
			afterTool: (_call, result) => ({ ...result, output: [{ type: "text", text: "first" }] }),
		});
		addHooks(setup.registry, ToolTask, {
			afterTool: (_call, result) => ({
				...result,
				details: {
					replaced: (result.output ?? []).map((item) => (item.type === "text" ? item.text : "")).join("|"),
				},
			}),
		});
		const observed: unknown[] = [];
		addHooks(setup.registry, GenerationTask, {
			afterTools: (assistant, entries) => void observed.push(assistant, entries),
		});
		const { harness, entries } = await run(setup, [calls(["echo", {}, "c1"]), DONE]);
		const [result] = results(entries);
		expect(resultText(result!)).toBe("first");
		expect(result!.details).toEqual({ replaced: "first" });
		const resultEntry = entries.find((entry) => ToolResultEntry.is(entry))!;
		expect(observed).toEqual([entries[2]!.id, [resultEntry.id]]);
		await harness.close(context);
	});

	it("runs the hooks of the selected extensions; a task-owned child copies its owner's selection", async () => {
		const setup = chatSetup();
		const calledIn: number[] = [];
		const Echo = defineExtension({ name: "echo", tools: [tool("echo", async () => ({ output: [] }))] });
		const Audit = defineExtension({
			name: "audit",
			hooks: [hook(ToolTask, { beforeTool: (_call, api) => void calledIn.push(api.conversationId) })],
		});
		setup.registry.install(Echo);
		setup.registry.install(Audit);
		// Audit is installed but not in the default selection.
		setup.settings.extensions = [Echo];
		const first = await run(setup, [DONE]);
		await first.root.configure({ extensions: { add: [Audit] } }, context);
		// An owner task no registered definition takes stays live and pending.
		const owner = defineTask<Record<string, never>, { phase: "never" }, null>({
			name: "test.owner",
			version: 1,
			initial: () => ({ phase: "never" }),
			phases: { never: async () => {} },
			abort: async () => {},
		});
		const childId = await first.harness.commit(async (tx) => {
			const taskId = await tx.createTask(
				owner,
				{},
				{ ownership: { kind: "conversation" }, conversationId: first.root.id },
			);
			return (await tx.createConversation({ ownership: { kind: "task", taskId } })).id;
		}, context);
		const child = (await first.harness.conversation(childId, context))!;
		const other = await first.harness.createConversation(
			{ ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } },
			context,
		);
		for (const conversation of [first.root, child, other]) {
			setup.faux.setResponses([calls(["echo", {}, "c1"]), DONE]);
			await (await conversation.submit({ type: "input", content: "go" }, context)).wait(context);
		}
		expect(calledIn).toEqual([first.root.id, child.id]);
		await first.harness.close(context);
	});

	it("applies addTools and terminates only when every result of the round asks to", async () => {
		const setup = chatSetup();
		const stop = tool("stop", async () => ({ output: [], control: { terminate: true } }));
		const grow = tool("grow", async () => ({ output: [], control: { addTools: ["extra", "stop"] } }));
		addTool(setup.registry, stop);
		addTool(setup.registry, grow);
		addTool(
			setup.registry,
			tool("extra", async () => ({ output: [] })),
		);
		const first = await run(setup, [calls(["stop", {}, "c1"])], async (_harness, root) => {
			await root.configure({ tools: [stop, grow] }, context);
		});
		expect(first.status).toBe("done");
		expect(first.entries.at(-1)!.kind).toBe("nycode.tool-result");
		const settled = await first.harness.commit((tx) => tx.scanTasks({ conversationId: first.root.id }, 20), context);
		expect(settled.items.every((task) => task.state.status === "terminal")).toBe(true);

		setup.faux.setResponses([calls(["stop", {}, "c1"], ["grow", {}, "c2"]), DONE]);
		const second = await (await first.root.submit({ type: "input", content: "again" }, context)).wait(context);
		expect(second.status).toBe("done");
		expect((await allEntries(first.root)).at(-1)!.kind).toBe("nycode.assistant");
		// addTools appends to the stored tool array, skipping names it already holds.
		expect((await first.harness.snapshot(AgentDoc, first.root.id, context))?.tools).toEqual([
			"stop",
			"grow",
			"extra",
		]);
		await first.harness.close(context);
	});

	// #10858
	it("does not terminate on terminate: false", async () => {
		const setup = chatSetup();
		const keep = tool("keep", async () => ({ output: [], control: { terminate: false } }));
		addTool(setup.registry, keep);
		const { harness, entries, status } = await run(
			setup,
			[calls(["keep", {}, "c1"]), DONE],
			async (_harness, root) => {
				await root.configure({ tools: [keep] }, context);
			},
		);
		expect(status).toBe("done");
		expect(entries.at(-1)!.kind).toBe("nycode.assistant");
		await harness.close(context);
	});
});
