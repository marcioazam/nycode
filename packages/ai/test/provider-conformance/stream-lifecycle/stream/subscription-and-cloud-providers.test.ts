// Stream conformance against subscription and cloud providers: Anthropic OAuth, GitHub Copilot, OpenAI Codex, Amazon Bedrock.

import { describe, expect, it } from "vitest";
import { complete, getModel } from "../../../../src/compat.ts";
import { hasBedrockCredentials } from "../../../live-credentials/bedrock.ts";
import {
	anthropicOAuthToken,
	basicTextGeneration,
	calculatorTool,
	githubCopilotToken,
	handleImage,
	handleStreaming,
	handleThinking,
	handleToolCall,
	multiTurn,
	openaiCodexToken,
} from "./stream-test-support.ts";

describe("Generate E2E Tests", () => {
	// =========================================================================
	// OAuth-based providers (credentials from ~/.nycode/agent/oauth.json)
	// Tokens are resolved at module level (oauthTokens in stream-test-support.ts)
	// =========================================================================

	describe("Anthropic OAuth Provider (claude-sonnet-4-6)", () => {
		const model = getModel("anthropic", "claude-sonnet-4-6");

		it.skipIf(!anthropicOAuthToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle thinking", { retry: 3 }, async () => {
			await handleThinking(model, { apiKey: anthropicOAuthToken, thinkingEnabled: true });
		});

		it.skipIf(!anthropicOAuthToken)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(model, { apiKey: anthropicOAuthToken, thinkingEnabled: true });
		});

		it.skipIf(!anthropicOAuthToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(model, { apiKey: anthropicOAuthToken });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("Anthropic OAuth Provider (claude-opus-4-6 with adaptive thinking)", () => {
		const model = getModel("anthropic", "claude-opus-4-6");

		it.skipIf(!anthropicOAuthToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle adaptive thinking with effort high", { retry: 3 }, async () => {
			await handleThinking(model, { apiKey: anthropicOAuthToken, thinkingEnabled: true, effort: "high" });
		});

		it.skipIf(!anthropicOAuthToken)("should handle adaptive thinking with effort medium", { retry: 3 }, async () => {
			await handleThinking(model, { apiKey: anthropicOAuthToken, thinkingEnabled: true, effort: "medium" });
		});

		it.skipIf(!anthropicOAuthToken)(
			"should handle multi-turn with adaptive thinking and tools",
			{ retry: 3 },
			async () => {
				await multiTurn(model, { apiKey: anthropicOAuthToken, thinkingEnabled: true, effort: "high" });
			},
		);

		it.skipIf(!anthropicOAuthToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(model, { apiKey: anthropicOAuthToken });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("GitHub Copilot Provider (gpt-6-luna via OpenAI Responses)", () => {
		const llm = getModel("github-copilot", "gpt-6-luna");

		it.skipIf(!githubCopilotToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle thinking", { retry: 2 }, async () => {
			await handleThinking(llm, { apiKey: githubCopilotToken, reasoningEffort: "high" });
		});

		it.skipIf(!githubCopilotToken)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { apiKey: githubCopilotToken, reasoningEffort: "high" });
		});

		it.skipIf(!githubCopilotToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, { apiKey: githubCopilotToken });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("GitHub Copilot Provider (claude-sonnet-4 via Anthropic Messages)", () => {
		const llm = getModel("github-copilot", "claude-sonnet-4.6");

		it.skipIf(!githubCopilotToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, { apiKey: githubCopilotToken });
		});

		it.skipIf(!githubCopilotToken)("should handle thinking", { retry: 2 }, async () => {
			await handleThinking(llm, { apiKey: githubCopilotToken, thinkingEnabled: true });
		});

		it.skipIf(!githubCopilotToken)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { apiKey: githubCopilotToken, thinkingEnabled: true });
		});

		it.skipIf(!githubCopilotToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, { apiKey: githubCopilotToken });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("OpenAI Codex Provider (gpt-6.1-sol)", () => {
		const llm = getModel("openai-codex", "gpt-6.1-sol");

		it.skipIf(!openaiCodexToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, { apiKey: openaiCodexToken });
		});

		it.skipIf(!openaiCodexToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, { apiKey: openaiCodexToken });
		});

		it.skipIf(!openaiCodexToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, { apiKey: openaiCodexToken });
		});

		it.skipIf(!openaiCodexToken)("should handle thinking with reasoningEffort xhigh", { retry: 3 }, async () => {
			await handleThinking(llm, { apiKey: openaiCodexToken, reasoningEffort: "xhigh" });
		});

		it.skipIf(!openaiCodexToken)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { apiKey: openaiCodexToken, reasoningEffort: "xhigh" });
		});

		it.skipIf(!openaiCodexToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, { apiKey: openaiCodexToken });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("OpenAI Codex Provider (gpt-6.1-sol via WebSocket)", () => {
		const llm = getModel("openai-codex", "gpt-6.1-sol");
		const wsOptions = { apiKey: openaiCodexToken, transport: "websocket" as const };

		it.skipIf(!openaiCodexToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, wsOptions);
		});

		it.skipIf(!openaiCodexToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, wsOptions);
		});

		it.skipIf(!openaiCodexToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, wsOptions);
		});

		it.skipIf(!openaiCodexToken)("should handle thinking with reasoningEffort xhigh", { retry: 3 }, async () => {
			await handleThinking(llm, { ...wsOptions, reasoningEffort: "xhigh" });
		});

		it.skipIf(!openaiCodexToken)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { ...wsOptions, reasoningEffort: "xhigh" });
		});

		it.skipIf(!openaiCodexToken)("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, wsOptions);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasBedrockCredentials())("Amazon Bedrock Provider (claude-sonnet-4-5)", () => {
		const llm = getModel("amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking", { retry: 3 }, async () => {
			await handleThinking(llm, { reasoning: "medium" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoning: "high" });
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasBedrockCredentials())("Amazon Bedrock Provider (claude-opus-4-6 interleaved thinking)", () => {
		const llm = getModel("amazon-bedrock", "global.anthropic.claude-opus-4-6-v1");

		it("should use adaptive thinking without anthropic_beta", { retry: 3 }, async () => {
			let capturedPayload: unknown;
			const response = await complete(
				llm,
				{
					systemPrompt: "You are a helpful assistant that uses tools when asked.",
					messages: [
						{
							role: "user",
							content: "Think first, then calculate 15 + 27 using the math_operation tool.",
							timestamp: Date.now(),
						},
					],
					tools: [calculatorTool],
				},
				{
					reasoning: "xhigh",
					interleavedThinking: true,
					onPayload: (payload) => {
						capturedPayload = payload;
					},
				},
			);

			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(capturedPayload).toBeTruthy();

			const payload = capturedPayload as {
				additionalModelRequestFields?: {
					thinking?: { type?: string; display?: string };
					output_config?: { effort?: string };
					anthropic_beta?: string[];
				};
			};

			expect(payload.additionalModelRequestFields?.thinking).toEqual({
				type: "adaptive",
				display: "summarized",
			});
			expect(payload.additionalModelRequestFields?.output_config).toEqual({ effort: "max" });
			expect(payload.additionalModelRequestFields?.anthropic_beta).toBeUndefined();
		});

		it("should pass requestMetadata to the SDK payload", { retry: 3 }, async () => {
			const llmSonnet = getModel("amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0");
			let capturedPayload: unknown;
			const metadata = { app: "nycode-test", env: "ci" };
			const response = await complete(
				llmSonnet,
				{
					messages: [
						{
							role: "user",
							content: "Say hi.",
							timestamp: Date.now(),
						},
					],
				},
				{
					requestMetadata: metadata,
					onPayload: (payload) => {
						capturedPayload = payload;
					},
				},
			);

			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(capturedPayload).toBeTruthy();
			expect((capturedPayload as { requestMetadata?: unknown }).requestMetadata).toEqual(metadata);
		});

		it("should omit requestMetadata from payload when not provided", { retry: 3 }, async () => {
			const llmSonnet = getModel("amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0");
			let capturedPayload: unknown;
			const response = await complete(
				llmSonnet,
				{
					messages: [
						{
							role: "user",
							content: "Say hi.",
							timestamp: Date.now(),
						},
					],
				},
				{
					onPayload: (payload) => {
						capturedPayload = payload;
					},
				},
			);

			expect(response.stopReason, `Error: ${response.errorMessage}`).not.toBe("error");
			expect(capturedPayload).toBeTruthy();
			expect("requestMetadata" in (capturedPayload as object)).toBe(false);
		});
	});
});

describe("Generate E2E Tests", () => {
	// Replaces the former local Ollama (gpt-oss:20b) suite: it loaded 13 GB on the CPU and caused OOM kills.
	// Haiku 5.5 runs without extended thinking (DISABLED_THINKING_MODELS), so there is no thinking case.
	describe("Anthropic OAuth Provider (claude-haiku-5-5)", () => {
		const model = getModel("anthropic", "claude-haiku-5-5");

		it.skipIf(!anthropicOAuthToken)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(model, { apiKey: anthropicOAuthToken });
		});

		it.skipIf(!anthropicOAuthToken)("should handle multi-turn with tools", { retry: 3 }, async () => {
			await multiTurn(model, { apiKey: anthropicOAuthToken });
		});
	});
});
