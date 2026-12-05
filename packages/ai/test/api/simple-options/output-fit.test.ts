// Output budget fit near the context window edge (audit finding 03).
import { describe, expect, it } from "vitest";
import {
	clampMaxTokensToContext,
	fitOutputTokensToContextWindow,
	MIN_ANSWER_TOKENS,
	MIN_THINKING_BUDGET_TOKENS,
} from "../../../src/api/simple-options.ts";
import { streamSimple } from "../../../src/compat.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

interface ThinkingPayload {
	max_tokens?: number;
	thinking?: { type: string; budget_tokens?: number };
}

function budgetModel(contextWindow: number): Model<"anthropic-messages"> {
	return {
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "http://127.0.0.1:9",
		reasoning: true,
		input: ["text"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow,
		maxTokens: 16_384,
	};
}

const hello = normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] });

async function capture(model: Model<"anthropic-messages">): Promise<ThinkingPayload> {
	let payload: ThinkingPayload | undefined;
	const s = streamSimple(
		model,
		{ messages: [{ role: "user", content: "Hello", timestamp: 1 }] },
		{
			apiKey: "fake-key",
			maxTokens: 2000,
			reasoning: "medium",
			onPayload: (p) => {
				payload = p as ThinkingPayload;
				throw new Error("captured");
			},
		},
	);
	await s.result();
	if (!payload) throw new Error("payload not captured");
	return payload;
}

describe("fitOutputTokensToContextWindow", () => {
	it("uses the same window margin as clampMaxTokensToContext without a thinking budget", () => {
		const model = budgetModel(10_000);
		expect(fitOutputTokensToContextWindow(model, hello, 16_384)).toEqual({
			kind: "plain",
			maxTokens: clampMaxTokensToContext(model, hello, 16_384),
		});
	});

	it("shrinks the thinking budget so MIN_ANSWER_TOKENS stay for the answer", () => {
		const fit = fitOutputTokensToContextWindow(budgetModel(10_000), hello, 10_192, 8192);
		expect(fit.kind).toBe("thinking");
		if (fit.kind !== "thinking") return;
		expect(fit.thinkingBudgetTokens).toBe(fit.maxTokens - MIN_ANSWER_TOKENS);
		expect(fit.thinkingBudgetTokens).toBeGreaterThanOrEqual(MIN_THINKING_BUDGET_TOKENS);
	});

	it("keeps the full thinking budget when it fits", () => {
		expect(fitOutputTokensToContextWindow(budgetModel(200_000), hello, 10_192, 8192)).toEqual({
			kind: "thinking",
			maxTokens: 10_192,
			thinkingBudgetTokens: 8192,
		});
	});

	it("drops thinking when the window leaves no room for a valid budget plus an answer", () => {
		const fit = fitOutputTokensToContextWindow(budgetModel(6000), hello, 10_192, 8192);
		expect(fit.kind).toBe("thinking-dropped");
		expect(fit.maxTokens).toBeLessThan(MIN_THINKING_BUDGET_TOKENS + MIN_ANSWER_TOKENS);
	});
});

describe("anthropic budget thinking near the window edge", () => {
	it("sends a valid budget below max_tokens when the window is tight", async () => {
		const payload = await capture(budgetModel(10_000));
		expect(payload.thinking?.type).toBe("enabled");
		expect(payload.thinking?.budget_tokens).toBeGreaterThanOrEqual(MIN_THINKING_BUDGET_TOKENS);
		expect(payload.thinking!.budget_tokens!).toBeLessThan(payload.max_tokens!);
	});

	it("sends no thinking instead of an invalid budget when the window is nearly full", async () => {
		const payload = await capture(budgetModel(6000));
		expect(payload.thinking).toEqual({ type: "disabled" });
		expect(payload.max_tokens).toBeGreaterThan(0);
	});
});
