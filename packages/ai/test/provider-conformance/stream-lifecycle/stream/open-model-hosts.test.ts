// Stream conformance against open-model hosts: Hugging Face, Together, Baseten, NVIDIA, OpenRouter, z.ai, Mistral, MiniMax, Meta, Qwen, Ant Ling.

import { describe, it } from "vitest";
import { getModel } from "../../../../src/compat.ts";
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
	describe.skipIf(!process.env.HF_TOKEN)("Hugging Face Provider (Kimi-K2.5 via OpenAI Completions)", () => {
		const llm = getModel("huggingface", "moonshotai/Kimi-K2.5");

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
	describe.skipIf(!process.env.TOGETHER_API_KEY)("Together AI Provider (Kimi-K3 via OpenAI Completions)", () => {
		const llm = getModel("together", "moonshotai/Kimi-K3");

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

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.BASETEN_API_KEY)("Baseten Provider (GLM 5.2 via OpenAI Completions)", () => {
		const llm = getModel("baseten", "zai-org/GLM-5.2");
		const options = { reasoningEffort: "high" } satisfies StreamOptionsWithExtras;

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
			await handleThinking(llm, options);
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, options);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.NVIDIA_API_KEY)("NVIDIA NIM Provider (Nemotron 3.5 Super VL)", () => {
		const llm = getModel("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b");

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
	describe.skipIf(!process.env.OPENROUTER_API_KEY)("OpenRouter Provider (glm-4.5v via OpenAI Completions)", () => {
		const llm = getModel("openrouter", "z-ai/glm-4.5v");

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

		it("should handle multi-turn with thinking and tools", { retry: 2 }, async () => {
			await multiTurn(llm, { reasoningEffort: "medium" });
		});

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.AI_GATEWAY_API_KEY)(
		"Vercel AI Gateway Provider (google/gemini-2.5-flash via Anthropic Messages)",
		() => {
			const llm = getModel("vercel-ai-gateway", "google/gemini-2.5-flash");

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

			it("should handle multi-turn with tools", { retry: 3 }, async () => {
				await multiTurn(llm);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.AI_GATEWAY_API_KEY)(
		"Vercel AI Gateway Provider (anthropic/claude-opus-4.5 via Anthropic Messages)",
		() => {
			const llm = getModel("vercel-ai-gateway", "anthropic/claude-opus-4.5");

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

			it("should handle multi-turn with tools", { retry: 3 }, async () => {
				await multiTurn(llm);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.AI_GATEWAY_API_KEY)(
		"Vercel AI Gateway Provider (openai/gpt-5.1-codex-max via Anthropic Messages)",
		() => {
			const llm = getModel("vercel-ai-gateway", "openai/gpt-5.1-codex-max");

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

			it("should handle multi-turn with tools", { retry: 3 }, async () => {
				await multiTurn(llm);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.ZAI_API_KEY)("zAI Provider (glm-5.2 via OpenAI Completions)", () => {
		const llm = getModel("zai", "glm-5.2");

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

		it("should handle image input", { retry: 3 }, async () => {
			await handleImage(llm);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.MISTRAL_API_KEY)("Mistral Provider (mistral-medium-latest)", () => {
		const llm = getModel("mistral", "mistral-medium-latest");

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
			const llm = getModel("mistral", "mistral-small-2603");
			await handleThinking(llm, { reasoningEffort: "high" });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			const llm = getModel("mistral", "mistral-small-2603");
			await multiTurn(llm, { reasoningEffort: "high" });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.MISTRAL_API_KEY)("Mistral Provider (ministral-14b-latest with image support)", () => {
		const llm = getModel("mistral", "ministral-14b-latest");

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
	describe.skipIf(!process.env.MINIMAX_API_KEY)("MiniMax Provider (MiniMax-M2.7 via Anthropic Messages)", () => {
		const llm = getModel("minimax", "MiniMax-M2.7");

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
			await handleThinking(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.KIMI_API_KEY)(
		"Kimi For Coding Provider (kimi-for-coding via OpenAI Completions)",
		() => {
			const llm = getModel("kimi-coding", "kimi-for-coding");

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
				await handleThinking(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.META_API_KEY)("Meta Provider (muse-spark-1.3 via OpenAI Responses)", () => {
		const llm = getModel("meta", "muse-spark-1.3");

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
			await handleThinking(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, { thinkingEnabled: true, thinkingBudgetTokens: 2048 });
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.XIAOMI_API_KEY)(
		"Xiaomi MiMo (API billing) Provider (Xiaomi MiMo-V2.5-Pro via Anthropic Messages)",
		() => {
			const llm = getModel("xiaomi", "mimo-v2.6-pro");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_CN_API_KEY)(
		"Xiaomi MiMo Token Plan Provider (Xiaomi MiMo-V2.5-Pro via Anthropic Messages, CN region)",
		() => {
			const llm = getModel("xiaomi-token-plan-cn", "mimo-v2.6-pro");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_AMS_API_KEY)(
		"Xiaomi MiMo Token Plan Provider (Xiaomi MiMo-V2.5-Pro via Anthropic Messages, AMS region)",
		() => {
			const llm = getModel("xiaomi-token-plan-ams", "mimo-v2.6-pro");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_SGP_API_KEY)(
		"Xiaomi MiMo Token Plan Provider (Xiaomi MiMo-V2.5-Pro via Anthropic Messages, SGP region)",
		() => {
			const llm = getModel("xiaomi-token-plan-sgp", "mimo-v2.6-pro");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.QWEN_TOKEN_PLAN_API_KEY)(
		"Qwen Token Plan Provider (Qwen3.7-Max, international)",
		() => {
			const llm = getModel("qwen-token-plan", "qwen3.7-max");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.QWEN_TOKEN_PLAN_API_KEY)(
		"Qwen Token Plan Individual Provider (Qwen3.8-Max, international)",
		() => {
			const llm = getModel("qwen-token-plan-individual", "qwen3.8-max");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.QWEN_TOKEN_PLAN_CN_API_KEY)("Qwen Token Plan Provider (Qwen3.7-Max, CN region)", () => {
		const llm = getModel("qwen-token-plan-cn", "qwen3.7-max");
		const thinkingOptions = {
			thinkingEnabled: true,
			reasoningEffort: "high",
		} satisfies StreamOptionsWithExtras;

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
			await handleThinking(llm, thinkingOptions);
		});

		it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
			await multiTurn(llm, thinkingOptions);
		});
	});
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.QWEN_TOKEN_PLAN_CN_API_KEY)(
		"Qwen Token Plan Individual Provider (Qwen3.8-Max, CN region)",
		() => {
			const llm = getModel("qwen-token-plan-individual-cn", "qwen3.8-max");
			const thinkingOptions = {
				thinkingEnabled: true,
				reasoningEffort: "high",
			} satisfies StreamOptionsWithExtras;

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
				await handleThinking(llm, thinkingOptions);
			});

			it("should handle multi-turn with thinking and tools", { retry: 3 }, async () => {
				await multiTurn(llm, thinkingOptions);
			});
		},
	);
});

describe("Generate E2E Tests", () => {
	describe.skipIf(!process.env.ANT_LING_API_KEY)("Ant Ling Provider (Ling 3.1 Flash via OpenAI Completions)", () => {
		const llm = getModel("ant-ling", "Ling-3.1-flash");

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
	});
});
