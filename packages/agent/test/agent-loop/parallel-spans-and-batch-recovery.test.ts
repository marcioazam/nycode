import { createAssistantMessageEventStream, type Model } from "@nycode/ai";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import {
	type AgentContext,
	type AgentEvent,
	type AgentLoopConfig,
	type AgentTool,
	agentLoop,
	runAgentLoop,
} from "../../src/index.ts";
import { identityConverter } from "./scripted-loop-fixtures.ts";

function createTestModel(): Model<"openai-completions"> {
	return {
		id: "mock",
		name: "mock",
		api: "openai-completions",
		provider: "openai",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32000,
		maxTokens: 4096,
	};
}

function emptyUsage() {
	return {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

describe("agent-loop bounded parallel spans and batch error recovery", () => {
	it("bounds in-flight parallel tool executions via maxParallelToolCalls sliding window", async () => {
		const schema = obj({ id: str() });
		let inFlight = 0;
		let peakInFlight = 0;
		const completed: string[] = [];

		const readerTool: AgentTool<typeof schema, { id: string }> = {
			name: "reader",
			label: "Reader",
			description: "Reads item",
			parameters: schema,
			async execute(_toolCallId, params) {
				inFlight += 1;
				peakInFlight = Math.max(peakInFlight, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 12));
				inFlight -= 1;
				completed.push(params.id);
				return {
					content: [{ type: "text", text: `ok:${params.id}` }],
					details: { id: params.id },
				};
			},
		};

		const context: AgentContext = { messages: [], tools: [readerTool] };
		const config: AgentLoopConfig = {
			model: createTestModel(),
			convertToLlm: identityConverter,
			maxParallelToolCalls: 3,
		};

		let turn = 0;
		const stream = agentLoop(
			[{ role: "user", content: "read 10", timestamp: Date.now() }],
			context,
			config,
			undefined,
			() => {
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (turn === 0) {
						const calls = Array.from({ length: 10 }, (_, idx) => ({
							type: "toolCall" as const,
							id: `call-${idx}`,
							name: "reader",
							arguments: { id: String(idx) },
						}));
						s.push({
							type: "done",
							reason: "toolUse",
							message: {
								role: "assistant",
								content: calls,
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "toolUse",
								timestamp: Date.now(),
							},
						});
					} else {
						s.push({
							type: "done",
							reason: "stop",
							message: {
								role: "assistant",
								content: [{ type: "text", text: "all done" }],
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "stop",
								timestamp: Date.now(),
							},
						});
					}
					turn += 1;
				});
				return s;
			},
		);

		for await (const _ of stream) {
			// drain
		}

		expect(completed).toHaveLength(10);
		expect(peakInFlight).toBe(3);
	});

	it("runs contiguous parallel spans around sequential barriers and re-evaluates executionMode dynamically", async () => {
		const schema = obj({ label: str() });
		const timeline: string[] = [];
		let activeCount = 0;
		let span1Parallel = false;
		let span2Parallel = false;

		const dynamicTool: AgentTool<typeof schema, { label: string }> = {
			name: "dyn",
			label: "Dynamic",
			description: "Dynamic mode tool",
			parameters: schema,
			executionMode: "parallel",
			async execute(_id, params) {
				activeCount += 1;
				if (params.label.startsWith("s1") && activeCount > 1) span1Parallel = true;
				if (params.label.startsWith("s2") && activeCount > 1) span2Parallel = true;
				timeline.push(`start:${params.label}`);
				await new Promise((resolve) => setTimeout(resolve, 15));
				timeline.push(`end:${params.label}`);
				activeCount -= 1;
				return { content: [{ type: "text", text: params.label }], details: { label: params.label } };
			},
		};

		const barrierTool: AgentTool<typeof schema, { label: string }> = {
			name: "barrier",
			label: "Barrier",
			description: "Sequential barrier that switches dyn to sequential",
			parameters: schema,
			executionMode: "sequential",
			async execute(_id, params) {
				expect(activeCount).toBe(0);
				timeline.push(`barrier:${params.label}`);
				if (params.label === "flip") {
					dynamicTool.executionMode = "sequential";
				}
				return { content: [{ type: "text", text: params.label }], details: { label: params.label } };
			},
		};

		const context: AgentContext = { messages: [], tools: [dynamicTool, barrierTool] };
		const config: AgentLoopConfig = {
			model: createTestModel(),
			convertToLlm: identityConverter,
		};

		let turn = 0;
		const stream = agentLoop(
			[{ role: "user", content: "spans", timestamp: Date.now() }],
			context,
			config,
			undefined,
			() => {
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (turn === 0) {
						s.push({
							type: "done",
							reason: "toolUse",
							message: {
								role: "assistant",
								content: [
									{ type: "toolCall", id: "1", name: "dyn", arguments: { label: "s1-a" } },
									{ type: "toolCall", id: "2", name: "dyn", arguments: { label: "s1-b" } },
									{ type: "toolCall", id: "3", name: "barrier", arguments: { label: "keep" } },
									{ type: "toolCall", id: "4", name: "dyn", arguments: { label: "s2-a" } },
									{ type: "toolCall", id: "5", name: "dyn", arguments: { label: "s2-b" } },
									{ type: "toolCall", id: "6", name: "barrier", arguments: { label: "flip" } },
									{ type: "toolCall", id: "7", name: "dyn", arguments: { label: "s3-a" } },
									{ type: "toolCall", id: "8", name: "dyn", arguments: { label: "s3-b" } },
								],
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "toolUse",
								timestamp: Date.now(),
							},
						});
					} else {
						s.push({
							type: "done",
							reason: "stop",
							message: {
								role: "assistant",
								content: [{ type: "text", text: "ok" }],
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "stop",
								timestamp: Date.now(),
							},
						});
					}
					turn += 1;
				});
				return s;
			},
		);

		for await (const _ of stream) {
			// drain
		}

		expect(span1Parallel).toBe(true);
		expect(span2Parallel).toBe(true);
		const s3StartA = timeline.indexOf("start:s3-a");
		const s3EndA = timeline.indexOf("end:s3-a");
		const s3StartB = timeline.indexOf("start:s3-b");
		expect(s3EndA).toBeLessThan(s3StartB);
		expect(s3StartA).toBeGreaterThan(timeline.indexOf("barrier:flip"));
	});

	it("synthesizes error toolResult messages for unsettled calls if an unexpected batch error occurs", async () => {
		const schema = obj({ x: str() });
		const okTool: AgentTool<typeof schema, { x: string }> = {
			name: "ok",
			label: "OK",
			description: "OK",
			parameters: schema,
			executionMode: "sequential",
			async execute(_id, params) {
				return { content: [{ type: "text", text: params.x }], details: { x: params.x } };
			},
		};

		const context: AgentContext = { messages: [], tools: [okTool] };
		let turn = 0;
		let threwOnce = false;
		const events: AgentEvent[] = [];

		const newMessages = await runAgentLoop(
			[{ role: "user", content: "recover", timestamp: Date.now() }],
			context,
			{
				model: createTestModel(),
				convertToLlm: identityConverter,
			},
			async (ev) => {
				events.push(ev);
				if (ev.type === "tool_execution_end" && ev.toolCallId === "c1" && !threwOnce) {
					threwOnce = true;
					throw new Error("simulated mid-batch listener crash");
				}
			},
			undefined,
			() => {
				const s = createAssistantMessageEventStream();
				queueMicrotask(() => {
					if (turn === 0) {
						s.push({
							type: "done",
							reason: "toolUse",
							message: {
								role: "assistant",
								content: [
									{ type: "toolCall", id: "c1", name: "ok", arguments: { x: "first" } },
									{ type: "toolCall", id: "c2", name: "ok", arguments: { x: "second" } },
								],
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "toolUse",
								timestamp: Date.now(),
							},
						});
					} else {
						s.push({
							type: "done",
							reason: "stop",
							message: {
								role: "assistant",
								content: [{ type: "text", text: "recovered" }],
								api: "openai-completions",
								provider: "openai",
								model: "mock",
								usage: emptyUsage(),
								stopReason: "stop",
								timestamp: Date.now(),
							},
						});
					}
					turn += 1;
				});
				return s;
			},
		);

		const toolResults = newMessages.filter((m) => m.role === "toolResult");
		expect(toolResults).toHaveLength(2);
		expect(toolResults.map((r) => r.toolCallId)).toEqual(["c1", "c2"]);
		expect(toolResults[1]?.isError).toBe(true);
	});

	it("leaves no parallel tool running after a mid-span error is recovered", async () => {
		const schema = obj({ ms: str() });
		let slowFinished = false;
		const waitTool: AgentTool<typeof schema, { ms: string }> = {
			name: "wait",
			label: "Wait",
			description: "Waits",
			parameters: schema,
			async execute(_id, params) {
				await new Promise((resolve) => setTimeout(resolve, Number(params.ms)));
				if (params.ms !== "0") slowFinished = true;
				return { content: [{ type: "text", text: params.ms }], details: { ms: params.ms } };
			},
		};
		let turn = 0;
		let threw = false;
		await runAgentLoop(
			[{ role: "user", content: "race", timestamp: Date.now() }],
			{ messages: [], tools: [waitTool] },
			{ model: createTestModel(), convertToLlm: identityConverter },
			async (ev) => {
				if (ev.type === "tool_execution_end" && ev.toolCallId === "fast" && !threw) {
					threw = true;
					throw new Error("listener crash");
				}
			},
			undefined,
			() => {
				const s = createAssistantMessageEventStream();
				const content =
					turn === 0
						? [
								{ type: "toolCall" as const, id: "fast", name: "wait", arguments: { ms: "0" } },
								{ type: "toolCall" as const, id: "slow", name: "wait", arguments: { ms: "80" } },
							]
						: [{ type: "text" as const, text: "done" }];
				const stopReason = turn === 0 ? ("toolUse" as const) : ("stop" as const);
				turn += 1;
				queueMicrotask(() =>
					s.push({
						type: "done",
						reason: stopReason,
						message: {
							role: "assistant",
							content,
							api: "openai-completions",
							provider: "openai",
							model: "mock",
							usage: emptyUsage(),
							stopReason,
							timestamp: Date.now(),
						},
					}),
				);
				return s;
			},
		);
		expect(threw).toBe(true);
		expect(slowFinished).toBe(true);
	});
});
