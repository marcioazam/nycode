// Stream conformance against Gemini, Vertex, OpenAI, DeepSeek, Anthropic, Azure, xAI, Groq, Cerebras and gateways.

import { describe, it } from "vitest";
import { getModel } from "../../../../src/compat.ts";
import type { Model } from "../../../../src/types/model-types.ts";
import { hasAzureOpenAICredentials, resolveAzureDeploymentName } from "../../../live-credentials/azure-openai.ts";
import {
	hasCloudflareAiGatewayCredentials,
	hasCloudflareWorkersAICredentials,
} from "../../../live-credentials/cloudflare.ts";
import {
	basicTextGeneration,
	handleImage,
	handleStreaming,
	handleThinking,
	handleToolCall,
	multiTurn,
	type StreamOptionsWithExtras,
} from "./stream-test-support.ts";

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.GEMINI_API_KEY)("Gemini Provider (gemini-2.5-flash)", () => {
		const llm = getModel("google", "gemini-2.5-flash");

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
			await handleThinking(llm, { thinking: { enabled: true, budgetTokens: 1024 } });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { thinking: { enabled: true, budgetTokens: 2048 } });
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe("Google Vertex Provider (gemini-3-flash-preview)", () => {
		const vertexProject = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;
		const vertexLocation = process.env.GOOGLE_CLOUD_LOCATION;
		const vertexApiKey = process.env.GOOGLE_CLOUD_API_KEY;
		const isVertexConfigured = Boolean(vertexProject && vertexLocation);
		const vertexOptions = { project: vertexProject, location: vertexLocation } as const;
		const llm = getModel("google-vertex", "gemini-3-flash-preview");

		it.skipIf(!isVertexConfigured)("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, vertexOptions);
		});

		it.skipIf(!vertexApiKey)("should complete basic text generation with Vertex API key", { retry: 3 }, async () => {
			await basicTextGeneration(llm, { apiKey: vertexApiKey! });
		});

		it.skipIf(!isVertexConfigured)("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, vertexOptions);
		});

		it.skipIf(!isVertexConfigured)("should handle thinking", { retry: 3 }, async () => {
			const { ThinkingLevel } = await import("@google/genai");
			await handleThinking(llm, {
				...vertexOptions,
				thinking: { enabled: true, budgetTokens: 1024, level: ThinkingLevel.LOW },
			});
		});

		it.skipIf(!isVertexConfigured)("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, vertexOptions);
		});

		it.skipIf(!isVertexConfigured)("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			const { ThinkingLevel } = await import("@google/genai");
			await multiTurn(llm, {
				...vertexOptions,
				thinking: { enabled: true, budgetTokens: 1024, level: ThinkingLevel.MEDIUM },
			});
		});

		it.skipIf(!isVertexConfigured)("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, vertexOptions);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Completions Provider (gpt-4o-mini)", () => {
		const { compat: _compat, ...baseModel } = getModel("openai", "gpt-4o-mini");
		void _compat;
		const llm: Model<"openai-completions"> = {
			...baseModel,
			api: "openai-completions",
		};

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.DEEPSEEK_API_KEY)("DeepSeek Provider (deepseek-flash via OpenAI Completions)", () => {
		const llm = getModel("deepseek", "deepseek-flash");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking mode", { retry: 3 }, async () => {
			await handleThinking(llm, { reasoningEffort: "high" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoningEffort: "high" });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Responses Provider (gpt-5.4)", () => {
		const llm = getModel("openai", "gpt-5.4");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking", { retry: 2 }, async () => {
			await handleThinking(llm, { reasoningEffort: "high" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoningEffort: "high" });
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.ANTHROPIC_API_KEY)("Anthropic Provider (claude-haiku-4-5)", () => {
		const model = getModel("anthropic", "claude-haiku-4-5");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(model, { thinkingEnabled: true });
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(model);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(model);
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(model);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasAzureOpenAICredentials())("Azure OpenAI Responses Provider (gpt-4o-mini)", () => {
		const llm = getModel("azure", "gpt-4o-mini");
		const azureDeploymentName = resolveAzureDeploymentName(llm.id);
		const azureOptions = azureDeploymentName ? { azureDeploymentName } : {};

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm, azureOptions);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm, azureOptions);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm, azureOptions);
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm, azureOptions);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.XAI_API_KEY)("xAI Provider (grok-4.7 via OpenAI Responses)", () => {
		const llm = getModel("xai", "grok-4.7");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking mode", { retry: 3 }, async () => {
			await handleThinking(llm, { reasoningEffort: "medium" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoningEffort: "medium" });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.GROQ_API_KEY)("Groq Provider (gpt-oss-20b via OpenAI Completions)", () => {
		const llm = getModel("groq", "openai/gpt-oss-20b");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking mode", { retry: 3 }, async () => {
			await handleThinking(llm, { reasoningEffort: "medium" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoningEffort: "medium" });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.CEREBRAS_API_KEY)("Cerebras Provider (gpt-oss-120b via OpenAI Completions)", () => {
		const llm = getModel("cerebras", "gpt-oss-120b");

		it("should complete basic text generation", { retry: 3 }, async () => {
			await basicTextGeneration(llm);
		});

		it("should handle tool calling", { retry: 3 }, async () => {
			await handleToolCall(llm);
		});

		it("should handle streaming", { retry: 3 }, async () => {
			await handleStreaming(llm);
		});

		it("should handle thinking mode", { retry: 3 }, async () => {
			await handleThinking(llm, { reasoningEffort: "medium" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { reasoningEffort: "medium" });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasCloudflareWorkersAICredentials())(
		"Cloudflare Workers AI Provider (GLM-5.3 via OpenAI Completions)",
		() => {
			const llm = getModel("cloudflare-workers-ai", "@cf/zai-org/glm-5.3");

			it("should complete basic text generation", { retry: 3 }, async () => {
				await basicTextGeneration(llm);
			});

			it("should handle tool calling", { retry: 3 }, async () => {
				await handleToolCall(llm);
			});

			it("should handle streaming", { retry: 3 }, async () => {
				await handleStreaming(llm);
			});

			it("should handle thinking mode", { retry: 3 }, async () => {
				await handleThinking(llm, { reasoningEffort: "medium" });
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, { reasoningEffort: "medium" });
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasCloudflareAiGatewayCredentials())(
		"Cloudflare AI Gateway → Workers AI (GLM-5.3 via /compat)",
		() => {
			const llm = getModel("cloudflare-ai-gateway", "workers-ai/@cf/zai-org/glm-5.3");

			it("should complete basic text generation", { retry: 3 }, async () => {
				await basicTextGeneration(llm);
			});

			it("should handle tool calling", { retry: 3 }, async () => {
				await handleToolCall(llm);
			});

			it("should handle streaming", { retry: 3 }, async () => {
				await handleStreaming(llm);
			});

			it("should handle thinking mode", { retry: 3 }, async () => {
				await handleThinking(llm, { reasoningEffort: "medium" });
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, { reasoningEffort: "medium" });
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasCloudflareAiGatewayCredentials() || !process.env.OPENAI_API_KEY)(
		"Cloudflare AI Gateway → OpenAI BYOK (gpt-5.1 via /openai responses)",
		() => {
			const llm = getModel("cloudflare-ai-gateway", "gpt-5.1");
			const options = { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } };
			const thinkingOptions = {
				...options,
				thinkingEnabled: true,
				reasoningEffort: "medium",
			} satisfies StreamOptionsWithExtras;

			it("should complete basic text generation", { retry: 3 }, async () => {
				await basicTextGeneration(llm, options);
			});

			it("should handle tool calling", { retry: 3 }, async () => {
				await handleToolCall(llm, options);
			});

			it("should handle streaming", { retry: 3 }, async () => {
				await handleStreaming(llm, options);
			});

			it("should handle thinking mode", { retry: 3 }, async () => {
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!hasCloudflareAiGatewayCredentials() || !process.env.ANTHROPIC_API_KEY)(
		"Cloudflare AI Gateway → Anthropic BYOK (claude-sonnet-4-5 via /anthropic messages)",
		() => {
			const llm = getModel("cloudflare-ai-gateway", "claude-sonnet-4-5");
			const options = { headers: { Authorization: `Bearer ${process.env.ANTHROPIC_API_KEY}` } };
			const thinkingOptions = {
				...options,
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

			it("should complete basic text generation", { retry: 3 }, async () => {
				await basicTextGeneration(llm, options);
			});

			it("should handle tool calling", { retry: 3 }, async () => {
				await handleToolCall(llm, options);
			});

			it("should handle streaming", { retry: 3 }, async () => {
				await handleStreaming(llm, options);
			});

			it("should handle thinking mode", { retry: 3 }, async () => {
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});
