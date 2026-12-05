import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { convertResponsesMessages } from "../../../../../src/api/openai/responses/convert-messages.ts";
import { complete, getEnvApiKey, getModel } from "../../../../../src/compat.ts";
import type { AssistantMessage, Message, ToolCall } from "../../../../../src/types/messages.ts";
import type { Context, Tool } from "../../../../../src/types/tools-and-context.ts";
import { normalizeContext } from "../../../../../src/utils/transcript.ts";

const OPENAI_TOOL_CALL_PROVIDERS = new Set(["openai", "openai-codex", "opencode"]);

const testToolSchema = Type.Object({
	value: Type.Number({ description: "A number to double" }),
});

const testTool: Tool<typeof testToolSchema> = {
	name: "double_number",
	description: "Doubles a number and returns the result",
	parameters: testToolSchema,
};

const emptyUsage: AssistantMessage["usage"] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function getPayloadInput(payload: unknown): ResponseInputItem[] {
	if (!payload || typeof payload !== "object" || !("input" in payload)) {
		return [];
	}
	const input = (payload as { input?: unknown }).input;
	return Array.isArray(input) ? (input as ResponseInputItem[]) : [];
}

describe("OpenAI Responses reasoning replay payload transformation", () => {
	it("omits reasoning-only history after an aborted turn", () => {
		const model = getModel("openai", "gpt-5-mini");
		const userMessage: Message = {
			role: "user",
			content: "Use the double_number tool to double 21.",
			timestamp: Date.now(),
		};
		const corruptedAssistant: AssistantMessage = {
			role: "assistant",
			content: [
				{
					type: "thinking",
					thinking: "internal reasoning",
					thinkingSignature: JSON.stringify({
						type: "reasoning",
						id: "rs_aborted_1",
						summary: [{ type: "summary_text", text: "internal reasoning" }],
					}),
				},
			],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: emptyUsage,
			stopReason: "aborted",
			timestamp: Date.now(),
		};
		const followUp: Message = {
			role: "user",
			content: "Say hello to confirm you can continue.",
			timestamp: Date.now(),
		};

		const input = convertResponsesMessages(
			model,
			normalizeContext({
				systemPrompt: "You are a helpful assistant.",
				messages: [userMessage, corruptedAssistant, followUp],
				tools: [testTool],
			}),
			OPENAI_TOOL_CALL_PROVIDERS,
		);

		expect(input.filter((item) => item.type === "reasoning")).toHaveLength(0);
	});

	it("drops reasoning and fc_* item ids on same-provider different-model handoff", () => {
		const modelA = getModel("openai", "gpt-5-mini");
		const modelB = getModel("openai", "gpt-5.5");
		const userMessage: Message = {
			role: "user",
			content: "Use the double_number tool to double 21.",
			timestamp: Date.now(),
		};
		const assistantResponse: AssistantMessage = {
			role: "assistant",
			content: [
				{
					type: "thinking",
					thinking: "Need to double 21",
					thinkingSignature: JSON.stringify({
						type: "reasoning",
						id: "rs_model_a",
						summary: [{ type: "summary_text", text: "Need to double 21" }],
					}),
				},
				{
					type: "toolCall",
					id: "call_abc|fc_paired_with_rs",
					name: "double_number",
					arguments: { value: 21 },
				},
			],
			api: modelA.api,
			provider: modelA.provider,
			model: modelA.id,
			usage: emptyUsage,
			stopReason: "toolUse",
			timestamp: Date.now(),
		};
		const toolResult: Message = {
			role: "toolResult",
			toolCallId: "call_abc|fc_paired_with_rs",
			toolName: "double_number",
			content: [{ type: "text", text: "42" }],
			isError: false,
			timestamp: Date.now(),
		};
		const followUp: Message = {
			role: "user",
			content: "What was the result? Answer with just the number.",
			timestamp: Date.now(),
		};

		const input = convertResponsesMessages(
			modelB,
			normalizeContext({
				systemPrompt: "You are a helpful assistant. Answer concisely.",
				messages: [userMessage, assistantResponse, toolResult, followUp],
				tools: [testTool],
			}),
			OPENAI_TOOL_CALL_PROVIDERS,
		);

		expect(input.filter((item) => item.type === "reasoning")).toHaveLength(0);
		const functionCalls = input.filter((item) => item.type === "function_call");
		expect(functionCalls).toHaveLength(1);
		expect(functionCalls[0]).toMatchObject({
			type: "function_call",
			call_id: "call_abc",
			name: "double_number",
		});
		expect(functionCalls[0]).not.toHaveProperty("id");
		const outputs = input.filter((item) => item.type === "function_call_output");
		expect(outputs).toHaveLength(1);
		expect(outputs[0]).toMatchObject({ type: "function_call_output", call_id: "call_abc", output: "42" });
	});

	it("replays Anthropic tool calls without fc_* pairing ids on cross-provider handoff", () => {
		const anthropicModel = getModel("anthropic", "claude-haiku-4-5");
		const codexModel = getModel("openai", "gpt-5.5");
		const userMessage: Message = {
			role: "user",
			content: "Use the double_number tool to double 21.",
			timestamp: Date.now(),
		};
		const assistantResponse: AssistantMessage = {
			role: "assistant",
			content: [
				{
					type: "thinking",
					thinking: "Calling double_number",
					thinkingSignature: "sig_anthropic_1",
				},
				{
					type: "toolCall",
					id: "toolu_01CrossProvider",
					name: "double_number",
					arguments: { value: 21 },
				},
			],
			api: anthropicModel.api,
			provider: anthropicModel.provider,
			model: anthropicModel.id,
			usage: emptyUsage,
			stopReason: "toolUse",
			timestamp: Date.now(),
		};
		const toolResult: Message = {
			role: "toolResult",
			toolCallId: "toolu_01CrossProvider",
			toolName: "double_number",
			content: [{ type: "text", text: "42" }],
			isError: false,
			timestamp: Date.now(),
		};
		const followUp: Message = {
			role: "user",
			content: "What was the result? Answer with just the number.",
			timestamp: Date.now(),
		};

		const input = convertResponsesMessages(
			codexModel,
			normalizeContext({
				systemPrompt: "You are a helpful assistant. Answer concisely.",
				messages: [userMessage, assistantResponse, toolResult, followUp],
				tools: [testTool],
			}),
			OPENAI_TOOL_CALL_PROVIDERS,
		);

		expect(input.filter((item) => item.type === "reasoning")).toHaveLength(0);
		const functionCalls = input.filter((item) => item.type === "function_call");
		expect(functionCalls).toHaveLength(1);
		expect(functionCalls[0]).toMatchObject({
			type: "function_call",
			call_id: "toolu_01CrossProvider",
			name: "double_number",
		});
		expect(functionCalls[0]).not.toHaveProperty("id");
		const outputs = input.filter((item) => item.type === "function_call_output");
		expect(outputs).toHaveLength(1);
		expect(outputs[0]).toMatchObject({
			type: "function_call_output",
			call_id: "toolu_01CrossProvider",
			output: "42",
		});
	});
});

describe.skipIf(!process.env.OPENAI_API_KEY || !process.env.ANTHROPIC_API_KEY)(
	"OpenAI Responses reasoning replay e2e",
	() => {
		it("skips reasoning-only history after an aborted turn", async () => {
			const model = getModel("openai", "gpt-5-mini");

			const apiKey = getEnvApiKey("openai");
			if (!apiKey) {
				throw new Error("Missing OPENAI_API_KEY");
			}

			const userMessage: Message = {
				role: "user",
				content: "Use the double_number tool to double 21.",
				timestamp: Date.now(),
			};

			const assistantResponse = await complete(
				model,
				{
					systemPrompt: "You are a helpful assistant. Use the tool.",
					messages: [userMessage],
					tools: [testTool],
				},
				{
					apiKey,
					reasoningEffort: "high",
				},
			);

			const thinkingBlock = assistantResponse.content.find(
				(block) => block.type === "thinking" && block.thinkingSignature,
			);
			if (!thinkingBlock || thinkingBlock.type !== "thinking") {
				throw new Error("Missing thinking signature from OpenAI Responses");
			}

			const corruptedAssistant: AssistantMessage = {
				...assistantResponse,
				content: [thinkingBlock],
				stopReason: "aborted",
			};

			const followUp: Message = {
				role: "user",
				content: "Say hello to confirm you can continue.",
				timestamp: Date.now(),
			};

			const context: Context = {
				systemPrompt: "You are a helpful assistant.",
				messages: [userMessage, corruptedAssistant, followUp],
				tools: [testTool],
			};

			let capturedPayload: unknown;
			const response = await complete(model, context, {
				apiKey,
				reasoningEffort: "high",
				onPayload: (payload) => {
					capturedPayload = payload;
				},
			});

			const input = getPayloadInput(capturedPayload);
			expect(input.filter((item) => item.type === "reasoning")).toHaveLength(0);
			// The key assertion: no 400 error from orphaned reasoning item
			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(response.errorMessage).toBeFalsy();
			// Model should respond (text or tool call)
			expect(response.content.length).toBeGreaterThan(0);
		});

		it("handles same-provider different-model handoff with tool calls", async () => {
			const modelA = getModel("openai", "gpt-5-mini");
			const modelB = getModel("openai", "gpt-5.5");

			const apiKey = getEnvApiKey("openai");
			if (!apiKey) {
				throw new Error("Missing OPENAI_API_KEY");
			}

			const userMessage: Message = {
				role: "user",
				content: "Use the double_number tool to double 21.",
				timestamp: Date.now(),
			};

			const assistantResponse = await complete(
				modelA,
				{
					systemPrompt: "You are a helpful assistant. Always use the tool when asked.",
					messages: [userMessage],
					tools: [testTool],
				},
				{
					apiKey,
					reasoningEffort: "high",
				},
			);

			const toolCallBlock = assistantResponse.content.find((block) => block.type === "toolCall") as
				| ToolCall
				| undefined;

			if (!toolCallBlock) {
				throw new Error("Missing tool call from OpenAI Responses - model did not use the tool");
			}

			const toolResult: Message = {
				role: "toolResult",
				toolCallId: toolCallBlock.id,
				toolName: toolCallBlock.name,
				content: [{ type: "text", text: "42" }],
				isError: false,
				timestamp: Date.now(),
			};

			const followUp: Message = {
				role: "user",
				content: "What was the result? Answer with just the number.",
				timestamp: Date.now(),
			};

			const context: Context = {
				systemPrompt: "You are a helpful assistant. Answer concisely.",
				messages: [userMessage, assistantResponse, toolResult, followUp],
				tools: [testTool],
			};

			let capturedPayload: unknown;
			const response = await complete(modelB, context, {
				apiKey,
				reasoningEffort: "high",
				onPayload: (payload) => {
					capturedPayload = payload;
				},
			});

			const input = getPayloadInput(capturedPayload);
			const functionCalls = input.filter((item) => item.type === "function_call");
			const reasoningItems = input.filter((item) => item.type === "reasoning");
			expect(reasoningItems).toHaveLength(0);
			for (const fc of functionCalls) {
				expect(fc.id).toBeUndefined();
			}

			// The key assertion: no 400 error from orphaned function_call
			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(response.errorMessage).toBeFalsy();
			expect(response.content.length).toBeGreaterThan(0);

			const responseText = response.content
				.filter((b) => b.type === "text")
				.map((b) => b.text)
				.join("");
			expect(responseText).toContain("42");
		});

		it("handles cross-provider handoff from Anthropic to OpenAI Codex", { retry: 2 }, async () => {
			// This tests cross-provider handoff:
			// 1. Anthropic model generates thinking + function_call (toolu_xxx ID)
			// 2. User switches to OpenAI Codex
			// 3. transform-messages: isSameModel=false, thinking dropped
			// 4. Tool call ID is Anthropic format (toolu_xxx), no OpenAI pairing history
			// 5. Should work because foreign IDs have no pairing expectation

			const anthropicModel = getModel("anthropic", "claude-sonnet-4-6");
			const codexModel = getModel("openai", "gpt-5.5");

			const anthropicApiKey = getEnvApiKey("anthropic");
			const openaiApiKey = getEnvApiKey("openai");
			if (!anthropicApiKey || !openaiApiKey) {
				throw new Error("Missing API keys");
			}

			const userMessage: Message = {
				role: "user",
				content: "Use the double_number tool to double 21.",
				timestamp: Date.now(),
			};

			const assistantResponse = await complete(
				anthropicModel,
				{
					systemPrompt: "You are a helpful assistant. Always use the tool when asked.",
					messages: [userMessage],
					tools: [testTool],
				},
				{
					apiKey: anthropicApiKey,
					thinkingEnabled: true,
					thinkingBudgetTokens: 5000,
				},
			);

			const toolCallBlock = assistantResponse.content.find((block) => block.type === "toolCall") as
				| ToolCall
				| undefined;

			if (!toolCallBlock) {
				throw new Error("Missing tool call from Anthropic - model did not use the tool");
			}

			const toolResult: Message = {
				role: "toolResult",
				toolCallId: toolCallBlock.id,
				toolName: toolCallBlock.name,
				content: [{ type: "text", text: "42" }],
				isError: false,
				timestamp: Date.now(),
			};

			const followUp: Message = {
				role: "user",
				content: "What was the result? Answer with just the number.",
				timestamp: Date.now(),
			};

			const context: Context = {
				systemPrompt: "You are a helpful assistant. Answer concisely.",
				messages: [userMessage, assistantResponse, toolResult, followUp],
				tools: [testTool],
			};

			let capturedPayload: unknown;
			const response = await complete(codexModel, context, {
				apiKey: openaiApiKey,
				reasoningEffort: "high",
				onPayload: (payload) => {
					capturedPayload = payload;
				},
			});

			const input = getPayloadInput(capturedPayload);
			const functionCalls = input.filter((item) => item.type === "function_call");
			const reasoningItems = input.filter((item) => item.type === "reasoning");
			expect(reasoningItems).toHaveLength(0);
			for (const fc of functionCalls) {
				expect(fc.id).toBeUndefined();
			}

			// The key assertion: no 400 error
			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(response.errorMessage).toBeFalsy();
			expect(response.content.length).toBeGreaterThan(0);

			const responseText = response.content
				.filter((b) => b.type === "text")
				.map((b) => b.text)
				.join("");
			expect(responseText).toContain("42");
		});
	},
);
