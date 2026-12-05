import { createAssistantMessageEventStream } from "@nycode/ai";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { agentLoop, runAgentLoop } from "../../src/index.ts";
import type { AgentContext, AgentEvent, AgentLoopConfig, AgentMessage, AgentTool } from "../../src/types.ts";
import { createAssistantMessage, createModel, createUserMessage, identityConverter } from "./scripted-loop-fixtures.ts";

describe("agentLoop turn hooks", () => {
	it("runs finishTurn after tool-result messages and before turn_end", async () => {
		const toolSchema = obj({ value: str() });
		const tool: AgentTool<typeof toolSchema, { value: string }> = {
			name: "echo",
			label: "Echo",
			description: "Echo tool",
			parameters: toolSchema,
			async execute(_toolCallId, params) {
				return {
					content: [{ type: "text", text: params.value }],
					details: { value: params.value },
					terminate: true,
				};
			},
		};
		const ordering: string[] = [];
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			finishTurn: ({ context, toolResults }) => {
				ordering.push("finishTurn");
				expect(toolResults).toHaveLength(1);
				expect(context.messages.at(-1)?.role).toBe("toolResult");
			},
		};

		await runAgentLoop(
			[createUserMessage("echo")],
			{ messages: [], tools: [tool] },
			config,
			(event) => {
				if (event.type === "message_end") ordering.push(`message_end:${event.message.role}`);
				if (event.type === "turn_end") ordering.push("turn_end");
			},
			undefined,
			() => {
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({
						type: "done",
						reason: "toolUse",
						message: createAssistantMessage(
							[{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
							"toolUse",
						),
					});
				});
				return stream;
			},
		);

		expect(ordering.slice(-3)).toEqual(["message_end:toolResult", "finishTurn", "turn_end"]);
	});

	it.each([
		"error",
		"aborted",
	] as const)("runs finishTurn for a %s assistant before turn_end without changing the hard exit", async (reason) => {
		const ordering: string[] = [];
		let providerCalls = 0;
		let steeringPolls = 0;
		let followUpPolls = 0;
		await runAgentLoop(
			[createUserMessage("run")],
			{ messages: [], tools: [] },
			{
				model: createModel(),
				convertToLlm: identityConverter,
				finishTurn: ({ message }) => {
					expect(message.stopReason).toBe(reason);
					ordering.push("finishTurn");
					return { action: "continue" };
				},
				getSteeringMessages: async () => {
					steeringPolls++;
					return [];
				},
				getFollowUpMessages: async () => {
					followUpPolls++;
					return [createUserMessage("queued")];
				},
			},
			(event) => {
				if (event.type === "turn_end") ordering.push("turn_end");
			},
			undefined,
			() => {
				providerCalls++;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => {
					stream.push({
						type: "error",
						reason,
						error: {
							...createAssistantMessage([], reason),
							errorMessage: reason,
						},
					});
				});
				return stream;
			},
		);

		expect(ordering).toEqual(["finishTurn", "turn_end"]);
		expect(providerCalls).toBe(1);
		expect(steeringPolls).toBe(1);
		expect(followUpPolls).toBe(0);
	});

	it("action:end skips queue polling and next-turn preparation", async () => {
		const toolSchema = obj({});
		const tool: AgentTool<typeof toolSchema, undefined> = {
			name: "noop",
			label: "Noop",
			description: "Noop tool",
			parameters: toolSchema,
			async execute() {
				return { content: [{ type: "text", text: "done" }], details: undefined };
			},
		};
		let providerCalls = 0;
		let steeringPolls = 0;
		let followUpPolls = 0;
		let prepareNextTurnCalls = 0;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			finishTurn: () => ({ action: "end" }),
			prepareNextTurn: () => {
				prepareNextTurnCalls++;
				return undefined;
			},
			getSteeringMessages: async () => {
				steeringPolls++;
				return [];
			},
			getFollowUpMessages: async () => {
				followUpPolls++;
				return [createUserMessage("queued")];
			},
		};

		const stream = agentLoop([createUserMessage("run")], { messages: [], tools: [tool] }, config, undefined, () => {
			providerCalls++;
			const response = createAssistantMessageEventStream();
			queueMicrotask(() => {
				response.push({
					type: "done",
					reason: "toolUse",
					message: createAssistantMessage(
						[{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} }],
						"toolUse",
					),
				});
			});
			return response;
		});
		await stream.result();

		expect(providerCalls).toBe(1);
		expect(steeringPolls).toBe(1);
		expect(followUpPolls).toBe(0);
		expect(prepareNextTurnCalls).toBe(0);
	});

	it("makes exactly one context-only request when no natural request satisfies continuation", async () => {
		let providerCalls = 0;
		let finishCalls = 0;
		const stream = agentLoop(
			[createUserMessage("run")],
			{ messages: [], tools: [] },
			{
				model: createModel(),
				convertToLlm: identityConverter,
				finishTurn: () => {
					finishCalls++;
					return finishCalls === 1 ? { action: "continue" } : undefined;
				},
			},
			undefined,
			() => {
				providerCalls++;
				const response = createAssistantMessageEventStream();
				queueMicrotask(() => {
					response.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: `response ${providerCalls}` }]),
					});
				});
				return response;
			},
		);
		await stream.result();

		expect(providerCalls).toBe(2);
		expect(finishCalls).toBe(2);
	});

	it("lets a natural tool-result request satisfy continuation", async () => {
		const toolSchema = obj({});
		const tool: AgentTool<typeof toolSchema, undefined> = {
			name: "noop",
			label: "Noop",
			description: "Noop tool",
			parameters: toolSchema,
			async execute() {
				return { content: [{ type: "text", text: "done" }], details: undefined };
			},
		};
		let providerCalls = 0;
		let finishCalls = 0;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			finishTurn: () => {
				finishCalls++;
				return finishCalls === 1 ? { action: "continue" } : undefined;
			},
		};

		const stream = agentLoop([createUserMessage("run")], { messages: [], tools: [tool] }, config, undefined, () => {
			providerCalls++;
			const response = createAssistantMessageEventStream();
			queueMicrotask(() => {
				const message =
					providerCalls === 1
						? createAssistantMessage([{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} }], "toolUse")
						: createAssistantMessage([{ type: "text", text: "done" }]);
				response.push({ type: "done", reason: providerCalls === 1 ? "toolUse" : "stop", message });
			});
			return response;
		});
		await stream.result();

		expect(providerCalls).toBe(2);
		expect(finishCalls).toBe(2);
	});

	it.each(["steering", "follow-up"] as const)("lets a natural %s request satisfy continuation", async (queueKind) => {
		const queuedMessage = createUserMessage(queueKind);
		let providerCalls = 0;
		let finishCalls = 0;
		let steeringPolls = 0;
		let followUpDelivered = false;
		const secondRequestUsers: string[] = [];
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			finishTurn: () => {
				finishCalls++;
				return finishCalls === 1 ? { action: "continue" } : undefined;
			},
			getSteeringMessages: async () => {
				steeringPolls++;
				return queueKind === "steering" && steeringPolls === 2 ? [queuedMessage] : [];
			},
			getFollowUpMessages: async () => {
				if (queueKind !== "follow-up" || followUpDelivered) return [];
				followUpDelivered = true;
				return [queuedMessage];
			},
		};

		const stream = agentLoop(
			[createUserMessage("run")],
			{ messages: [], tools: [] },
			config,
			undefined,
			(_model, context) => {
				providerCalls++;
				if (providerCalls === 2) {
					secondRequestUsers.push(
						...context.messages.flatMap((message) =>
							message.role === "user" && typeof message.content === "string" ? [message.content] : [],
						),
					);
				}
				const response = createAssistantMessageEventStream();
				queueMicrotask(() => {
					response.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "done" }]),
					});
				});
				return response;
			},
		);
		await stream.result();

		expect(providerCalls).toBe(2);
		expect(finishCalls).toBe(2);
		expect(secondRequestUsers).toContain(queueKind);
	});

	it("prepares the initial request after pending messages and can replace request state", async () => {
		const replacementModel = { ...createModel(), id: "replacement", name: "replacement" };
		const canonicalMessage = createUserMessage("canonical projection");
		const steeringMessage = createUserMessage("steering");
		const completedMessages: AgentMessage[] = [];
		let steeringDelivered = false;
		let prepareCalls = 0;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			getSteeringMessages: async () => {
				if (steeringDelivered) return [];
				steeringDelivered = true;
				return [steeringMessage];
			},
			prepareRequest: ({ context }) => {
				prepareCalls++;
				expect(completedMessages).toContain(steeringMessage);
				expect(context.messages).toContain(steeringMessage);
				return {
					context: { ...context, messages: [canonicalMessage] },
					model: replacementModel,
					thinkingLevel: "high",
				};
			},
		};

		await runAgentLoop(
			[createUserMessage("prompt")],
			{ messages: [], tools: [] },
			config,
			(event) => {
				if (event.type === "message_end") completedMessages.push(event.message);
			},
			undefined,
			(model, context, options) => {
				expect(model).toBe(replacementModel);
				expect(context.messages).toEqual([canonicalMessage]);
				expect(options?.reasoning).toBe("high");
				const response = createAssistantMessageEventStream();
				queueMicrotask(() => {
					response.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "done" }]),
					});
				});
				return response;
			},
		);

		expect(prepareCalls).toBe(1);
	});

	it("does not poll steering after prepareRequest", async () => {
		const queued: AgentMessage[] = [];
		const lateSteering = createUserMessage("late steering");
		const requestIncludedSteering: boolean[] = [];
		let requestPreparations = 0;
		let steeringPolls = 0;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			getSteeringMessages: async () => {
				steeringPolls++;
				return queued.splice(0);
			},
			prepareRequest: () => {
				requestPreparations++;
				if (requestPreparations === 1) queued.push(lateSteering);
			},
		};

		const stream = agentLoop(
			[createUserMessage("run")],
			{ messages: [], tools: [] },
			config,
			undefined,
			(_model, context) => {
				requestIncludedSteering.push(context.messages.includes(lateSteering));
				const response = createAssistantMessageEventStream();
				queueMicrotask(() => {
					response.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "done" }]),
					});
				});
				return response;
			},
		);
		await stream.result();

		expect(requestIncludedSteering).toEqual([false, true]);
		expect(requestPreparations).toBe(2);
		// Startup, post-turn delivery, then the final natural-stop check.
		expect(steeringPolls).toBe(3);
	});

	it("should use prepareNextTurn snapshot before continuing", async () => {
		const toolSchema = obj({ value: str() });
		const tool: AgentTool<typeof toolSchema, { value: string }> = {
			name: "echo",
			label: "Echo",
			description: "Echo tool",
			parameters: toolSchema,
			async execute(_toolCallId, params) {
				return {
					content: [{ type: "text", text: `echoed: ${params.value}` }],
					details: { value: params.value },
				};
			},
		};
		const context: AgentContext = {
			messages: [],
			tools: [tool],
		};
		let convertedSecondTurnHasUpdate = false;
		let prepareCalls = 0;
		let prepared = false;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			prepareNextTurn: async ({ context: currentContext }) => {
				prepareCalls++;
				if (prepared) return undefined;
				prepared = true;
				return {
					context: { ...currentContext, messages: currentContext.messages.slice() },
					messages: [{ role: "system", content: "updated guidance", timestamp: 1 }],
				};
			},
		};

		let llmCalls = 0;
		const stream = agentLoop([createUserMessage("echo something")], context, config, undefined, (_model, ctx) => {
			llmCalls++;
			if (llmCalls === 2) {
				convertedSecondTurnHasUpdate = ctx.messages.some(
					(message) => message.role === "system" && message.content === "updated guidance",
				);
			}
			const mockStream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (llmCalls === 1) {
					mockStream.push({
						type: "done",
						reason: "toolUse",
						message: createAssistantMessage(
							[{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
							"toolUse",
						),
					});
				} else {
					mockStream.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "done" }]),
					});
				}
			});
			return mockStream;
		});

		for await (const _event of stream) {
			// consume
		}

		expect(llmCalls).toBe(2);
		expect(prepareCalls).toBe(1);
		expect(convertedSecondTurnHasUpdate).toBe(true);
	});

	it("picks up steering queued during prepareNextTurn before the next request", async () => {
		const toolSchema = obj({});
		const tool: AgentTool<typeof toolSchema, undefined> = {
			name: "noop",
			label: "Noop",
			description: "Noop tool",
			parameters: toolSchema,
			async execute() {
				return { content: [{ type: "text", text: "done" }], details: undefined };
			},
		};
		const queued: AgentMessage[] = [];
		const lateSteering = createUserMessage("late steering");
		let providerCalls = 0;
		let secondRequestIncludedSteering = false;
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			prepareNextTurn: () => {
				queued.push(lateSteering);
				return undefined;
			},
			getSteeringMessages: async () => queued.splice(0),
		};

		const stream = agentLoop(
			[createUserMessage("run")],
			{ messages: [], tools: [tool] },
			config,
			undefined,
			(_model, context) => {
				providerCalls++;
				if (providerCalls === 2) secondRequestIncludedSteering = context.messages.includes(lateSteering);
				const response = createAssistantMessageEventStream();
				queueMicrotask(() => {
					const message =
						providerCalls === 1
							? createAssistantMessage(
									[{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} }],
									"toolUse",
								)
							: createAssistantMessage([{ type: "text", text: "done" }]);
					response.push({ type: "done", reason: providerCalls === 1 ? "toolUse" : "stop", message });
				});
				return response;
			},
		);
		await stream.result();

		expect(providerCalls).toBe(2);
		expect(secondRequestIncludedSteering).toBe(true);
	});

	it("action:end receives finalized turn context and stops before queue polling", async () => {
		const toolSchema = obj({ value: str() });
		const executed: string[] = [];
		const tool: AgentTool<typeof toolSchema, { value: string }> = {
			name: "echo",
			label: "Echo",
			description: "Echo tool",
			parameters: toolSchema,
			async execute(_toolCallId, params) {
				executed.push(params.value);
				return {
					content: [{ type: "text", text: `echoed: ${params.value}` }],
					details: { value: params.value },
				};
			},
		};

		const context: AgentContext = {
			messages: [],
			tools: [tool],
		};

		let steeringPolls = 0;
		let followUpPolls = 0;
		let callbackToolResultIds: string[] = [];
		let callbackContextRoles: string[] = [];
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			finishTurn: async ({ message, toolResults, context }) => {
				expect(message.role).toBe("assistant");
				callbackToolResultIds = toolResults.map((toolResult) => toolResult.toolCallId);
				callbackContextRoles = context.messages.map((contextMessage) => contextMessage.role);
				return { action: "end" };
			},
			getSteeringMessages: async () => {
				steeringPolls++;
				return [];
			},
			getFollowUpMessages: async () => {
				followUpPolls++;
				return [createUserMessage("follow up should stay queued")];
			},
		};

		let llmCalls = 0;
		const stream = agentLoop([createUserMessage("echo something")], context, config, undefined, () => {
			llmCalls++;
			const mockStream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				if (llmCalls === 1) {
					const message = createAssistantMessage(
						[{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
						"toolUse",
					);
					mockStream.push({ type: "done", reason: "toolUse", message });
				} else {
					mockStream.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage([{ type: "text", text: "should not run" }]),
					});
				}
			});
			return mockStream;
		});

		const events: AgentEvent[] = [];
		for await (const event of stream) {
			events.push(event);
		}

		const messages = await stream.result();
		expect(llmCalls).toBe(1);
		expect(executed).toEqual(["hello"]);
		expect(steeringPolls).toBe(1);
		expect(followUpPolls).toBe(0);
		expect(callbackToolResultIds).toEqual(["tool-1"]);
		expect(callbackContextRoles).toEqual(["system", "user", "assistant", "toolResult"]);
		// The context declares no tools, so the loop announces the loadout with a system message.
		expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult"]);
		expect(events.map((event) => event.type)).toEqual([
			"agent_start",
			"turn_start",
			"message_start",
			"message_end",
			"message_start",
			"message_end",
			"message_start",
			"message_end",
			"tool_execution_start",
			"tool_execution_end",
			"message_start",
			"message_end",
			"turn_end",
			"agent_end",
		]);
	});
});
