// instruction roles and reasoning replay

import { beforeEach, describe, expect, it, vi } from "vitest";
import { convertMessages } from "../../../../../../src/api/openai/completions/convert-messages.ts";
import { getModel, normalizeContext, streamSimple } from "../../../../../../src/compat.ts";
import type { AssistantMessage, ToolResultMessage } from "../../../../../../src/types/messages.ts";
import type { Model } from "../../../../../../src/types/model-types.ts";
import { localOpenAICompletionsModel } from "./tool-choice-support.ts";

const mockState = vi.hoisted(() => ({
	lastParams: undefined as unknown,
	chunks: undefined as
		| Array<null | {
				id?: string;
				choices?: Array<{ delta: Record<string, unknown>; finish_reason: string | null; usage?: unknown }>;
				usage?: {
					prompt_tokens: number;
					completion_tokens: number;
					prompt_tokens_details: { cached_tokens: number; cache_write_tokens?: number };
					completion_tokens_details?: { reasoning_tokens: number };
					reasoning_tokens?: number;
				};
		  }>
		| undefined,
}));

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: (params: unknown) => {
					mockState.lastParams = params;
					const stream = {
						async *[Symbol.asyncIterator]() {
							const chunks = mockState.chunks ?? [
								{
									choices: [{ delta: {}, finish_reason: "stop" }],
									usage: {
										prompt_tokens: 1,
										completion_tokens: 1,
										prompt_tokens_details: { cached_tokens: 0 },
										completion_tokens_details: { reasoning_tokens: 0 },
									},
								},
							];
							for (const chunk of chunks) {
								yield chunk;
							}
						},
					};
					const promise = Promise.resolve(stream) as Promise<typeof stream> & {
						withResponse: () => Promise<{
							data: typeof stream;
							response: { status: number; headers: Headers };
						}>;
					};
					promise.withResponse = async () => ({
						data: stream,
						response: { status: 200, headers: new Headers() },
					});
					return promise;
				},
			},
		};
	}

	return { default: FakeOpenAI };
});

beforeEach(() => {
	mockState.lastParams = undefined;
	mockState.chunks = undefined;
});

async function firstInstructionRole(model: Model<"openai-completions">): Promise<string | undefined> {
	let payload: unknown;

	await streamSimple(
		model,
		{
			systemPrompt: "Follow instructions.",
			messages: [{ role: "user", content: "Hi", timestamp: Date.now() }],
		},
		{
			apiKey: "test",
			onPayload: (params: unknown) => {
				payload = params;
			},
		},
	).result();

	return (payload as { messages?: Array<{ role?: string }> }).messages?.[0]?.role;
}

describe("openai-completions tool_choice", () => {
	it("keeps developer messages for OpenAI reasoning model instructions", async () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-5.5")!;
		const model = { ...baseModel, api: "openai-completions" } as const;

		expect(await firstInstructionRole(model)).toBe("developer");
	});

	it("uses system messages for reasoning model instructions on other OpenAI-compatible hosts", async () => {
		// #10741: Groq's Qwen chat template rejects the developer role.
		const groqQwen = getModel("groq", "qwen/qwen3.8-27b")!;
		const customHost = { ...localOpenAICompletionsModel, id: "qwen3.8-27b", name: "Qwen3.8 27B" };
		const openRouterModels = [
			getModel("openrouter", "deepseek/deepseek-v4-pro")!,
			getModel("openrouter", "openai/gpt-5.2-codex")!,
			getModel("openrouter", "anthropic/claude-fable-5.1:batch")!,
		];
		const azureBaseUrl = "https://my-resource.openai.azure.com/openai/v1";
		// The built-in model has no baseUrl; it is resolved from AZURE_* variables at runtime.
		const azureDeepSeek = { ...getModel("azure", "deepseek-v4-pro")!, baseUrl: azureBaseUrl };
		const azureHost = {
			...localOpenAICompletionsModel,
			id: "gpt-5.5",
			name: "GPT-5.5",
			provider: "my-azure",
			baseUrl: azureBaseUrl,
		};

		for (const model of [groqQwen, customHost, ...openRouterModels, azureDeepSeek, azureHost]) {
			expect(model.api).toBe("openai-completions");
			expect(model.reasoning).toBe(true);
			expect(await firstInstructionRole(model)).toBe("system");
		}
	});

	it("stores OpenRouter Kimi K2.6 reasoning replay compat in built-in metadata", () => {
		// `:free` variant delisted from the OpenRouter API; the generator override
		// matches any `moonshotai/kimi-k2.6*` variant that is listed.
		const model = getModel("openrouter", "moonshotai/kimi-k2.6")!;
		expect(model.compat?.requiresReasoningContentOnAssistantMessages).toBe(true);
	});

	it("stores Xiaomi MiMo reasoning replay compat in built-in metadata", () => {
		const providers = ["xiaomi", "xiaomi-token-plan-cn", "xiaomi-token-plan-ams", "xiaomi-token-plan-sgp"] as const;

		for (const provider of providers) {
			const model = getModel(provider, "mimo-v2.6-pro")!;
			expect(model.compat?.requiresReasoningContentOnAssistantMessages).toBe(true);
			expect(model.compat?.thinkingFormat).toBe("deepseek");
			expect(model.compat?.maxTokensField).toBeUndefined();
			expect(model.compat?.supportsDeveloperRole).toBeUndefined();
		}
	});

	it("stores Qwen Token Plan reasoning replay compat in built-in metadata", () => {
		const providers = [
			"qwen-token-plan",
			"qwen-token-plan-cn",
			"qwen-token-plan-individual",
			"qwen-token-plan-individual-cn",
		] as const;

		for (const provider of providers) {
			const model = getModel(provider, "qwen3.7-max")!;
			expect(model.compat?.thinkingFormat).toBe("qwen");
			expect(model.compat?.requiresReasoningContentOnAssistantMessages).toBeUndefined();
			expect(model.compat?.supportsStore).toBe(false);
		}
	});

	it("replays Xiaomi MiMo assistant tool calls with empty reasoning_content when thinking is missing", async () => {
		const model = getModel("xiaomi", "mimo-v2.6-pro")!;
		const assistantMessage: AssistantMessage = {
			role: "assistant",
			api: "openai-completions",
			provider: "xiaomi",
			model: "mimo-v2.6-pro",
			content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "README.md" } }],
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: Date.now(),
		};
		const toolResult: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "call_1",
			toolName: "read",
			content: [{ type: "text", text: "contents" }],
			isError: false,
			timestamp: Date.now(),
		};
		let payload: unknown;

		await streamSimple(
			model,
			{
				messages: [
					{ role: "user", content: "Read README.md", timestamp: Date.now() },
					assistantMessage,
					toolResult,
				],
			},
			{
				apiKey: "test",
				reasoning: "high",
				onPayload: (params: unknown) => {
					payload = params;
				},
			},
		).result();

		const params = (payload ?? mockState.lastParams) as {
			messages?: Array<Record<string, unknown>>;
			thinking?: { type?: string };
			reasoning_effort?: string;
		};
		const replayedAssistant = params.messages?.find((message) => message.role === "assistant");
		expect(replayedAssistant).toMatchObject({ role: "assistant", reasoning_content: "" });
		expect(params.thinking).toEqual({ type: "enabled" });
		expect(params.reasoning_effort).toBeUndefined();
	});

	it("normalizes OpenCode Go reasoning deltas to reasoning_content for replay", async () => {
		mockState.chunks = [
			{
				id: "chatcmpl-opencode-go-reasoning",
				choices: [{ delta: { reasoning: "think" }, finish_reason: "stop" }],
			},
		];

		const { compat: _compat, ...baseModel } = getModel("opencode-go", "kimi-k3")!;
		const model = { ...baseModel, api: "openai-completions" } as const;
		const response = await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Use reasoning.", timestamp: Date.now() }],
			},
			{ apiKey: "test" },
		).result();

		expect(response.content).toEqual([
			{
				type: "thinking",
				thinking: "think",
				thinkingSignature: "reasoning_content",
			},
		]);
	});

	it("keeps non-OpenCode Go reasoning deltas on the original reasoning field", async () => {
		mockState.chunks = [
			{
				id: "chatcmpl-reasoning",
				choices: [{ delta: { reasoning: "think" }, finish_reason: "stop" }],
			},
		];

		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini")!;
		const model = { ...baseModel, api: "openai-completions" } as const;
		const response = await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Use reasoning.", timestamp: Date.now() }],
			},
			{ apiKey: "test" },
		).result();

		expect(response.content).toEqual([
			{
				type: "thinking",
				thinking: "think",
				thinkingSignature: "reasoning",
			},
		]);
	});

	it("replays OpenCode Go reasoning thinking blocks as reasoning_content", () => {
		const { compat: _compat, ...baseModel } = getModel("opencode-go", "kimi-k3")!;
		const model = { ...baseModel, api: "openai-completions" } as Model<"openai-completions">;
		const messages = convertMessages(
			model,
			normalizeContext({
				messages: [
					{
						role: "assistant",
						api: "openai-completions",
						provider: "opencode-go",
						model: "kimi-k3",
						content: [
							{ type: "thinking", thinking: "think", thinkingSignature: "reasoning" },
							{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "README.md" } },
						],
						usage: {
							input: 0,
							output: 0,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 0,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop",
						timestamp: Date.now(),
					},
				],
			}),
			{
				...model.compat,
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: true,
				supportsUsageInStreaming: true,
				supportsFinishReason: true,
				maxTokensField: "max_completion_tokens",
				requiresToolResultName: false,
				requiresAssistantAfterToolResult: false,
				requiresNonNullAssistantContent: false,
				requiresToolsWithToolHistory: false,
				requiresThinkingAsText: false,
				requiresReasoningContentOnAssistantMessages: false,
				thinkingFormat: "openai",
				openRouterRouting: {},
				vercelGatewayRouting: {},
				chatTemplateKwargs: {},
				chatTemplateArgs: {},
				zaiToolStream: false,
				supportsStrictMode: true,
				supportsOpenAIGrammarTools: false,
				sendSessionAffinityHeaders: false,
				sessionAffinityFormat: "openai",
				supportsLongCacheRetention: true,
			},
		);

		expect(messages[0]).toMatchObject({ role: "assistant", reasoning_content: "think" });
		expect(messages[0]).not.toHaveProperty("reasoning");
	});
});
