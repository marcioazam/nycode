import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	type ToolChoice,
	type ToolResultMessage,
} from "@nycode/ai";
import { bool, obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { agentLoop, OUTPUT_TOKEN_CONTINUE_PROMPT } from "../../src/index.ts";
import type { AgentContext, AgentEvent, AgentLoopConfig, AgentMessage, AgentTool } from "../../src/types.ts";
import { createAssistantMessage, createModel, createUserMessage, identityConverter } from "./scripted-loop-fixtures.ts";

describe("Achado 23 — mixed-batch grouping, identical tool-call streak warning & length continuation", () => {
	it("runs contiguous parallel runs concurrently while serializing sequential tools in source order", async () => {
		const schema = obj({ id: str() });
		let activeParallel = 0;
		let maxParallelBeforeEdit = 0;
		let maxParallelAfterEdit = 0;
		let editCompleted = false;
		const timeline: string[] = [];

		const readTool: AgentTool<typeof schema, { id: string }> = {
			name: "read_file",
			label: "Read",
			description: "Parallel read",
			parameters: schema,
			executionMode: "parallel",
			async execute(_callId, params) {
				activeParallel++;
				if (!editCompleted) {
					maxParallelBeforeEdit = Math.max(maxParallelBeforeEdit, activeParallel);
				} else {
					maxParallelAfterEdit = Math.max(maxParallelAfterEdit, activeParallel);
				}
				timeline.push(`start:read:${params.id}`);
				await new Promise((r) => setTimeout(r, 25));
				timeline.push(`end:read:${params.id}`);
				activeParallel--;
				return { content: [{ type: "text", text: `read:${params.id}` }], details: { id: params.id } };
			},
		};

		const editTool: AgentTool<typeof schema, { id: string }> = {
			name: "edit_file",
			label: "Edit",
			description: "Sequential edit",
			parameters: schema,
			executionMode: "sequential",
			async execute(_callId, params) {
				// No parallel read may still be active when sequential edit starts
				expect(activeParallel).toBe(0);
				timeline.push(`start:edit:${params.id}`);
				await new Promise((r) => setTimeout(r, 10));
				editCompleted = true;
				timeline.push(`end:edit:${params.id}`);
				return { content: [{ type: "text", text: `edit:${params.id}` }], details: { id: params.id } };
			},
		};

		const context: AgentContext = { messages: [], tools: [readTool, editTool] };
		const config: AgentLoopConfig = { model: createModel(), convertToLlm: identityConverter };
		let turn = 0;
		const stream = agentLoop([createUserMessage("mixed batch")], context, config, undefined, () => {
			const s = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (turn === 0) {
					const msg = createAssistantMessage(
						[
							{ type: "toolCall", id: "c1", name: "read_file", arguments: { id: "1" } },
							{ type: "toolCall", id: "c2", name: "read_file", arguments: { id: "2" } },
							{ type: "toolCall", id: "c3", name: "edit_file", arguments: { id: "e1" } },
							{ type: "toolCall", id: "c4", name: "read_file", arguments: { id: "3" } },
							{ type: "toolCall", id: "c5", name: "read_file", arguments: { id: "4" } },
						],
						"toolUse",
					);
					s.push({ type: "done", reason: "toolUse", message: msg });
				} else {
					s.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "ok" }]),
					});
				}
				turn++;
			});
			return s;
		});

		const events: AgentEvent[] = [];
		for await (const ev of stream) events.push(ev);

		expect(maxParallelBeforeEdit).toBe(2);
		expect(maxParallelAfterEdit).toBe(2);
		const toolResults = events
			.filter((ev): ev is Extract<AgentEvent, { type: "message_end" }> => ev.type === "message_end")
			.map((ev) => ev.message)
			.filter((m): m is ToolResultMessage => m.role === "toolResult");
		expect(toolResults.map((r) => r.toolCallId)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
	});

	it("emits non-blocking <system-reminder> on >=3 identical canonical tool calls and exempts polling", async () => {
		const inspectSchema = obj({ a: str(), b: str() });
		const subagentSchema = obj({ a: str(), b: str(), status: bool() });
		const inspectTool: AgentTool<typeof inspectSchema, object> = {
			name: "inspect",
			label: "Inspect",
			description: "Inspect",
			parameters: inspectSchema,
			async execute() {
				return { content: [{ type: "text", text: "same-output" }], details: {} };
			},
		};
		const subagentTool: AgentTool<typeof subagentSchema, object> = {
			name: "subagent",
			label: "Subagent",
			description: "Subagent",
			parameters: subagentSchema,
			async execute() {
				return { content: [{ type: "text", text: "still-running" }], details: {} };
			},
		};

		const context: AgentContext = { messages: [], tools: [inspectTool, subagentTool] };
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			loopWarningThreshold: 3,
			maxLoopWarnings: 2,
		};

		let turn = 0;
		const stream = agentLoop([createUserMessage("loop check")], context, config, undefined, () => {
			const s = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (turn === 0) {
					// 3 identical calls with reordered keys {a,b} vs {b,a} -> warning on 3rd!
					const msg = createAssistantMessage(
						[
							{ type: "toolCall", id: "t1", name: "inspect", arguments: { a: "1", b: "2" } },
							{ type: "toolCall", id: "t2", name: "inspect", arguments: { b: "2", a: "1" } },
							{ type: "toolCall", id: "t3", name: "inspect", arguments: { a: "1", b: "2" } },
						],
						"toolUse",
					);
					s.push({ type: "done", reason: "toolUse", message: msg });
				} else if (turn === 1) {
					// Polling subagent { status: true } 3x -> exempt, no warning!
					const msg = createAssistantMessage(
						[
							{ type: "toolCall", id: "p1", name: "subagent", arguments: { a: "x", b: "y", status: true } },
							{ type: "toolCall", id: "p2", name: "subagent", arguments: { a: "x", b: "y", status: true } },
							{ type: "toolCall", id: "p3", name: "subagent", arguments: { a: "x", b: "y", status: true } },
						],
						"toolUse",
					);
					s.push({ type: "done", reason: "toolUse", message: msg });
				} else {
					s.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "done" }]),
					});
				}
				turn++;
			});
			return s;
		});

		const results: ToolResultMessage[] = [];
		for await (const ev of stream) {
			if (ev.type === "message_end" && ev.message.role === "toolResult") {
				results.push(ev.message);
			}
		}

		expect(results).toHaveLength(6);
		expect(JSON.stringify(results[0]?.content)).not.toContain("<system-reminder>");
		expect(JSON.stringify(results[1]?.content)).not.toContain("<system-reminder>");
		expect(JSON.stringify(results[2]?.content)).toContain("<system-reminder>");
		expect(JSON.stringify(results[2]?.content)).toContain("Repeated identical tool call");
		for (const pollRes of results.slice(3)) {
			expect(JSON.stringify(pollRes.content)).not.toContain("<system-reminder>");
		}
	});

	it("continues up to maxOutputTokenContinuations when stopReason is length without toolCalls", async () => {
		const context: AgentContext = { messages: [], tools: [] };
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			maxOutputTokenContinuations: 2,
		};

		const seenPrompts: string[] = [];
		let call = 0;
		const stream = agentLoop([createUserMessage("write long essay")], context, config, undefined, (_m, llmCtx) => {
			const lastMsg = llmCtx.messages.at(-1);
			if (lastMsg?.role === "user") {
				seenPrompts.push(typeof lastMsg.content === "string" ? lastMsg.content : JSON.stringify(lastMsg.content));
			}
			const s = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (call < 2) {
					s.push({
						type: "done",
						reason: "length",
						message: createAssistantMessage([{ type: "text", text: `part-${call + 1}` }], "length"),
					});
				} else {
					s.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "part-3-complete" }], "stop"),
					});
				}
				call++;
			});
			return s;
		});

		const finalMessages = await stream.result();
		expect(call).toBe(3);
		expect(seenPrompts.some((p) => p.includes(OUTPUT_TOKEN_CONTINUE_PROMPT))).toBe(true);
		const assistantTexts = finalMessages
			.filter((m): m is AssistantMessage => m.role === "assistant")
			.flatMap((m) => m.content.filter((b) => b.type === "text").map((b) => b.text));
		expect(assistantTexts).toEqual(["part-1", "part-2", "part-3-complete"]);
	});
});

type Scripted = { reason: "stop" | "length" | "toolUse"; content: AssistantMessage["content"] };

/** Runs the loop against scripted responses; returns the events, the options of each request and the request count. */
async function runScripted(script: Scripted[], tools: AgentTool<any>[], config: Partial<AgentLoopConfig> = {}) {
	const context: AgentContext = { messages: [], tools };
	const options: Array<{ toolChoice: ToolChoice | undefined }> = [];
	let call = 0;
	const stream = agentLoop(
		[createUserMessage("go")],
		context,
		{ model: createModel(), convertToLlm: identityConverter, ...config },
		undefined,
		(_m, _ctx, opts) => {
			options.push({ toolChoice: opts?.toolChoice });
			const step = script[Math.min(call, script.length - 1)];
			if (!step) throw new Error("runScripted needs at least one scripted response");
			call++;
			const s = createAssistantMessageEventStream();
			queueMicrotask(() =>
				s.push({ type: "done", reason: step.reason, message: createAssistantMessage(step.content, step.reason) }),
			);
			return s;
		},
	);
	const events: AgentEvent[] = [];
	for await (const ev of stream) events.push(ev);
	const messages = await stream.result();
	return { events, messages, options, calls: () => call };
}

function toolResultsOf(messages: AgentMessage[]): ToolResultMessage[] {
	return messages.filter((m): m is ToolResultMessage => m.role === "toolResult");
}

function firstToolResult(messages: AgentMessage[]): ToolResultMessage {
	const [result] = toolResultsOf(messages);
	if (!result) throw new Error("Expected the run to produce a tool result");
	return result;
}

function resultText(message: ToolResultMessage): string {
	return message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
}

const text = (t: string): Scripted["content"] => [{ type: "text", text: t }];
const callOf = (name: string, id = "c1"): Scripted["content"] => [
	{ type: "toolCall", id, name, arguments: { cmd: "ls" } },
];

describe("tool name aliases (achado 01)", () => {
	const schema = obj({ cmd: str() });
	const seen: string[] = [];
	const bash: AgentTool<typeof schema, object> = {
		name: "bash",
		label: "Bash",
		description: "Run",
		parameters: schema,
		async execute(_id, params) {
			seen.push(params.cmd);
			return { content: [{ type: "text", text: "ran" }], details: {} };
		},
	};
	const aliases = new Map([["Bash", "bash"]]);

	it("runs the resolved tool, notes the name used and keeps the original name and id in the transcript", async () => {
		const hookNames: string[] = [];
		const run = await runScripted(
			[
				{ reason: "toolUse", content: callOf("Bash", "orig-id") },
				{ reason: "stop", content: text("done") },
			],
			[bash],
			{
				toolNameAliases: aliases,
				beforeToolCall: async (ctx) => {
					hookNames.push(ctx.toolCall.name);
					return undefined;
				},
			},
		);
		const result = firstToolResult(run.messages);
		expect(seen).toEqual(["ls"]);
		expect(result.isError).toBe(false);
		expect(resultText(result)).toContain("ran");
		expect(resultText(result)).toContain('Tool "Bash" was run as "bash"');
		expect(result.toolCallId).toBe("orig-id");
		expect(result.toolName).toBe("Bash");
		expect(hookNames).toEqual(["bash"]);
		const assistant = run.messages.find((m): m is AssistantMessage => m.role === "assistant");
		expect(assistant?.content[0]).toMatchObject({ type: "toolCall", name: "Bash", id: "orig-id" });
	});

	it("prefers a tool registered under the exact name over the alias", async () => {
		const upper: AgentTool<typeof schema, object> = {
			...bash,
			name: "Bash",
			async execute() {
				return { content: [{ type: "text", text: "exact" }], details: {} };
			},
		};
		const run = await runScripted(
			[
				{ reason: "toolUse", content: callOf("Bash") },
				{ reason: "stop", content: text("done") },
			],
			[bash, upper],
			{ toolNameAliases: aliases },
		);
		expect(resultText(firstToolResult(run.messages))).toBe("exact");
	});

	it("still fails with suggestions for an unknown name, with or without aliases", async () => {
		for (const config of [{}, { toolNameAliases: aliases }]) {
			const run = await runScripted(
				[
					{ reason: "toolUse", content: callOf("bsh") },
					{ reason: "stop", content: text("done") },
				],
				[bash],
				config,
			);
			const result = firstToolResult(run.messages);
			expect(result.isError).toBe(true);
			expect(resultText(result)).toBe("Tool bsh not found. Did you mean bash?");
		}
	});

	it("ignores an alias whose target is not registered", async () => {
		const run = await runScripted(
			[
				{ reason: "toolUse", content: callOf("Read") },
				{ reason: "stop", content: text("done") },
			],
			[bash],
			{ toolNameAliases: new Map([["Read", "read"]]) },
		);
		const result = firstToolResult(run.messages);
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("Tool Read not found");
	});
});

describe("output token limit (achado 09)", () => {
	const none: AgentTool<any>[] = [];

	it("tells the model to split large payloads when a tool call was cut by the limit", async () => {
		const run = await runScripted(
			[
				{ reason: "length", content: callOf("bash") },
				{ reason: "stop", content: text("done") },
			],
			none,
		);
		const result = firstToolResult(run.messages);
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("Re-issue the tool call with complete arguments.");
		expect(resultText(result)).toContain("Break large payloads into smaller tool calls.");
	});

	it("caps NYCODE_OUTPUT_TOKEN_CONTINUE at 2 continuations and marks the cut-off answer", async () => {
		const previous = process.env.NYCODE_OUTPUT_TOKEN_CONTINUE;
		process.env.NYCODE_OUTPUT_TOKEN_CONTINUE = "1";
		try {
			const run = await runScripted([{ reason: "length", content: text("cut") }], none);
			expect(run.calls()).toBe(3);
			const last = run.messages.filter((m): m is AssistantMessage => m.role === "assistant").at(-1);
			expect(last?.stopReason).toBe("length");
			expect(last?.errorMessage).toBe("Response still truncated after 2 output token limit continuations");
			const agentEnd = run.events.at(-1);
			expect(agentEnd?.type).toBe("agent_end");
		} finally {
			if (previous === undefined) delete process.env.NYCODE_OUTPUT_TOKEN_CONTINUE;
			else process.env.NYCODE_OUTPUT_TOKEN_CONTINUE = previous;
		}
	});

	it("lets maxOutputTokenContinuations win over the default cap", async () => {
		const previous = process.env.NYCODE_OUTPUT_TOKEN_CONTINUE;
		process.env.NYCODE_OUTPUT_TOKEN_CONTINUE = "1";
		try {
			const run = await runScripted([{ reason: "length", content: text("cut") }], none, {
				maxOutputTokenContinuations: 1,
			});
			expect(run.calls()).toBe(2);
			const last = run.messages.filter((m): m is AssistantMessage => m.role === "assistant").at(-1);
			expect(last?.errorMessage).toContain("after 1 output token limit continuation");
		} finally {
			if (previous === undefined) delete process.env.NYCODE_OUTPUT_TOKEN_CONTINUE;
			else process.env.NYCODE_OUTPUT_TOKEN_CONTINUE = previous;
		}
	});

	it("does not continue, or mark the message, when continuation is off", async () => {
		const run = await runScripted([{ reason: "length", content: text("cut") }], none);
		expect(run.calls()).toBe(1);
		const last = run.messages.filter((m): m is AssistantMessage => m.role === "assistant").at(-1);
		expect(last?.stopReason).toBe("length");
		expect(last?.errorMessage).toBeUndefined();
	});

	it("counts only consecutive length stops: a tool-use turn in between resets the count", async () => {
		const echo: AgentTool<any> = {
			name: "echo",
			label: "Echo",
			description: "Echo",
			parameters: obj({ cmd: str() }),
			async execute() {
				return { content: [{ type: "text", text: "ok" }], details: {} };
			},
		};
		const run = await runScripted(
			[
				{ reason: "length", content: text("a") },
				{ reason: "toolUse", content: callOf("echo") },
				{ reason: "length", content: text("b") },
				{ reason: "length", content: text("c") },
				{ reason: "stop", content: text("done") },
			],
			[echo],
			{ maxOutputTokenContinuations: 2 },
		);
		// length, tool call, length, length: never two before the reset and two after, so the run reaches "done".
		expect(run.calls()).toBe(5);
		const last = run.messages.filter((m): m is AssistantMessage => m.role === "assistant").at(-1);
		expect(last?.stopReason).toBe("stop");
		expect(last?.errorMessage).toBeUndefined();
	});

	it("does not reset the count on a length stop that carries (failed) tool calls", async () => {
		const run = await runScripted(
			[
				{ reason: "length", content: text("a") },
				{ reason: "length", content: callOf("echo") },
				{ reason: "length", content: text("b") },
				{ reason: "length", content: text("c") },
				{ reason: "stop", content: text("never") },
			],
			none,
			{ maxOutputTokenContinuations: 2 },
		);
		expect(run.calls()).toBe(4);
		const last = run.messages.filter((m): m is AssistantMessage => m.role === "assistant").at(-1);
		expect(last?.errorMessage).toContain("after 2 output token limit continuations");
	});
});

describe("prepareRequest toolChoice (achado 10)", () => {
	const echo: AgentTool<any> = {
		name: "echo",
		label: "Echo",
		description: "Echo",
		parameters: obj({ cmd: str() }),
		async execute() {
			return { content: [{ type: "text", text: "ok" }], details: {} };
		},
	};
	const script: Scripted[] = [
		{ reason: "toolUse", content: callOf("echo") },
		{ reason: "stop", content: text("done") },
	];

	it("passes toolChoice to the stream for that request only", async () => {
		let requests = 0;
		const run = await runScripted(script, [echo], {
			prepareRequest: () => (++requests === 2 ? { toolChoice: "none" } : undefined),
		});
		expect(run.options.map((o) => o.toolChoice)).toEqual([undefined, "none"]);
	});

	it("changes nothing without the field, and lets the config's toolChoice stand", async () => {
		const plain = await runScripted(script, [echo], { prepareRequest: () => ({}) });
		expect(plain.options.map((o) => o.toolChoice)).toEqual([undefined, undefined]);
		const fromConfig = await runScripted(script, [echo], { toolChoice: "auto", prepareRequest: () => ({}) });
		expect(fromConfig.options.map((o) => o.toolChoice)).toEqual(["auto", "auto"]);
	});
});
