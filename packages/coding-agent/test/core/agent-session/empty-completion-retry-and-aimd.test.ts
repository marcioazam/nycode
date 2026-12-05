import { type AssistantMessage, fauxAssistantMessage, type Model } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import { isInvalidSignedReasoningText } from "../../../src/core/agent-session/turn/signed-reasoning.ts";
import { resolveModelReference } from "../../../src/core/models/model-resolver.ts";
import {
	AimdConcurrencyController,
	classifyProviderStopReason,
	mapWithConcurrencyLimit,
	ProviderStopError,
} from "../../../src/extensions/subagent/core/concurrency.ts";
import { createHarness, getAssistantTexts, type Harness } from "../../suite/harness.ts";

function makeRawZeroUsageEmptyMessage(model: Model<string>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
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
	};
}

describe("Track 3 — Achado 13: 1x empty-completion retry & persistent signedReasoningReset", () => {
	let harness: Harness | undefined;
	const savedEmptyEnv = process.env.NYCODE_EMPTY_COMPLETION_RETRY;

	afterEach(() => {
		if (savedEmptyEnv === undefined) delete process.env.NYCODE_EMPTY_COMPLETION_RETRY;
		else process.env.NYCODE_EMPTY_COMPLETION_RETRY = savedEmptyEnv;
		harness?.cleanup();
		harness = undefined;
	});

	it("retries once when an HTTP 200 stream ends with 0 content and 0 usage, and stops on a second empty completion", async () => {
		process.env.NYCODE_EMPTY_COMPLETION_RETRY = "1";
		harness = await createHarness({
			settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxAgentDelayMs: 5 } },
		});
		const model = harness.getModel();

		harness.setResponses([makeRawZeroUsageEmptyMessage(model), fauxAssistantMessage("Recovered on retry #1!")]);
		await harness.session.prompt("First prompt");
		expect(getAssistantTexts(harness)).toEqual(["Recovered on retry #1!"]);

		// Second prompt: two consecutive empty completions -> stops cleanly after 1 retry (no infinite loop)
		harness.setResponses([makeRawZeroUsageEmptyMessage(model), makeRawZeroUsageEmptyMessage(model)]);
		await harness.session.prompt("Second prompt");
		expect(harness.faux.state.callCount).toBe(4);
	});

	it("does not retry when stopReason=stop carries valid thinking content", async () => {
		process.env.NYCODE_EMPTY_COMPLETION_RETRY = "1";
		harness = await createHarness({
			settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxAgentDelayMs: 5 } },
		});
		const model = harness.getModel();
		const thinkingOnly: AssistantMessage = {
			...makeRawZeroUsageEmptyMessage(model),
			content: [{ type: "thinking", thinking: "Silent internal check passed." }],
		};

		harness.setResponses([thinkingOnly]);
		await harness.session.prompt("Silent check");
		expect(harness.faux.state.callCount).toBe(1);
	});

	it("persists signedReasoningReset via ContextEditEntry so neither the retry nor later turns repeat 400", async () => {
		harness = await createHarness({
			settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1, maxAgentDelayMs: 5 } },
		});
		harness.allowPrefixBreak(
			"the signed-reasoning reset is a context_edit that rewrites an earlier assistant message",
		);
		const model = harness.getModel();

		const turn1WithSignedThinking: AssistantMessage = {
			role: "assistant",
			content: [
				{
					type: "thinking",
					thinking: "Provider-A encrypted chain",
					thinkingSignature: "sig_provider_a_opaque_blob",
				},
				{ type: "text", text: "Initial answer from Provider A." },
			],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 20,
				output: 15,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 35,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		};

		let providerBCalls = 0;
		// Provider B rejects any transcript still carrying `thinkingSignature`; the repair triggers
		// one extra request inside the same turn, so the script must keep serving requests until
		// the signature is gone — the same step is reused for the retry, hence a mutable success text.
		let nextSuccessText = "Turn 2 succeeded after persistent reasoning reset.";
		const providerBResponse = (ctx: { messages: unknown[] }) => {
			providerBCalls++;
			const leakedSignature = JSON.stringify(ctx.messages).includes("sig_provider_a_opaque_blob");
			if (leakedSignature) {
				return fauxAssistantMessage("", {
					stopReason: "error",
					errorMessage:
						'400 {"error":{"code":"invalid_encrypted_content","message":"Invalid thinking signature"}}',
				});
			}
			const text = nextSuccessText;
			nextSuccessText = "Turn 3 succeeded with zero extra 400s.";
			return fauxAssistantMessage(text);
		};
		harness.setResponses([turn1WithSignedThinking, providerBResponse, providerBResponse, providerBResponse]);

		await harness.session.prompt("Question 1");
		await harness.session.prompt("Question 2 after failover");
		await harness.session.prompt("Question 3");

		// Turn 2 took 2 calls (1st 400 -> repair -> 2nd ok), Turn 3 took ONLY 1 call (3 total for Provider B)!
		// 3 when the signed block reaches the provider (repair path), 2 when the transcript layer already stripped it.
		expect(providerBCalls).toBeLessThanOrEqual(3);
		expect(getAssistantTexts(harness)).toEqual([
			"Initial answer from Provider A.",
			"Turn 2 succeeded after persistent reasoning reset.",
			"Turn 3 succeeded with zero extra 400s.",
		]);
	});
});

describe("isInvalidSignedReasoningText", () => {
	it("matches the signed-reasoning rejections and nothing else", () => {
		for (const text of [
			'400 {"error":{"code":"invalid_encrypted_content"}}',
			"Invalid thinking signature",
			"signature does not match the thinking block",
			"redacted_thinking blocks cannot be replayed",
			"Thinking prefix mismatch",
			"You cannot modify the thinking content",
			"invalid `thinking` block in message 3",
		]) {
			expect(isInvalidSignedReasoningText(text), text).toBe(true);
		}
		for (const text of [
			"rate limit exceeded",
			"thinking\nsignature",
			"modify cannot thinking",
			"block invalid thinking",
		]) {
			expect(isInvalidSignedReasoningText(text), text).toBe(false);
		}
	});

	// CodeQL js/polynomial-redos on #455: `thinking[^\n]*signature` rescanned the line from every "thinking".
	it("runs in linear time on a flood of trigger words", () => {
		const start = performance.now();
		for (const word of ["thinking", "signature", "cannot", "invalid"]) {
			expect(isInvalidSignedReasoningText(word.repeat(40_000))).toBe(false);
		}
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

describe("Track 3 — Achado 26: AIMD concurrency, ProviderStop fail-fast & other_provider guard", () => {
	it("damps same-epoch 429 bursts to a single 0.75x reduction, recovers +1 per window, and resets after idle", () => {
		let nowMs = 1_000;
		const aimd = new AimdConcurrencyController({
			initialLimit: 8,
			maxLimit: 8,
			minLimit: 1,
			idleResetMs: 300_000,
			now: () => nowMs,
		});

		expect(aimd.limit).toBe(8);
		const epoch0 = aimd.epoch;
		// Simulate 4 concurrent workers launched in epoch 0 all reporting HTTP 429:
		expect(aimd.onRateLimit(epoch0, 500)).toBe(6);
		expect(aimd.onRateLimit(epoch0, 500)).toBe(6);
		expect(aimd.onRateLimit(epoch0, 500)).toBe(6);
		expect(aimd.onRateLimit(epoch0, 500)).toBe(6);
		expect(aimd.cooldownRemainingMs).toBe(500);

		nowMs += 600;
		expect(aimd.cooldownRemainingMs).toBe(0);

		// 6 clean completions in the new epoch -> window grows from 6 to 7
		const epoch1 = aimd.epoch;
		for (let i = 0; i < 5; i++) {
			expect(aimd.onSuccess(epoch1)).toBe(6);
		}
		expect(aimd.onSuccess(epoch1)).toBe(7);

		// Idle for >= 5 minutes -> resets back to initialLimit (8)
		nowMs += 300_001;
		expect(aimd.limit).toBe(8);
	});

	it("skips remaining queued tasks immediately when ProviderStopError triggers on deterministic auth failure", async () => {
		expect(classifyProviderStopReason('401 {"type":"error","error":{"type":"authentication_error"}}')).toBe(
			"auth_failed",
		);
		expect(classifyProviderStopReason('{"error":{"code":"3006","message":"unknown model"}}')).toBe(
			"model_unavailable",
		);

		let executedCount = 0;
		const items = [0, 1, 2, 3, 4, 5];
		const out = await mapWithConcurrencyLimit(
			items,
			2,
			async (item) => {
				executedCount++;
				await new Promise((r) => setTimeout(r, 10));
				if (item === 0) {
					return { ok: false, err: '401 {"type":"error","error":{"type":"authentication_error"}}' };
				}
				return { ok: true, err: "" };
			},
			{
				classifyOutcome: (res) => {
					const stop = classifyProviderStopReason(res.err);
					return stop ? { providerStop: new ProviderStopError(stop, `Fatal ${stop}`) } : {};
				},
				onProviderStopSkipped: (stopErr) => ({ ok: false, err: `skipped:${stopErr.reason}` }),
			},
		);

		expect(executedCount).toBeLessThan(items.length);
		expect(out.some((r) => r.err === "skipped:auth_failed")).toBe(true);
	});

	it("blocks silent cross-provider fallback with reason=other_provider when preferProviderOrError is enabled", () => {
		const catalog: Model<string>[] = [
			{
				id: "claude-sonnet-4-5",
				name: "Claude Sonnet",
				api: "anthropic-messages",
				provider: "anthropic",
				baseUrl: "https://api.anthropic.com",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 200_000,
				maxTokens: 8192,
			},
			{
				id: "glm-5",
				name: "GLM-5",
				api: "openai-completions",
				provider: "zai",
				baseUrl: "https://api.z.ai/v1",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 8192,
			},
			{
				id: "zai/glm-5",
				name: "OpenRouter GLM-5",
				api: "openai-completions",
				provider: "openrouter",
				baseUrl: "https://openrouter.ai/api/v1",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128_000,
				maxTokens: 8192,
			},
		];

		// 1. Unqualified "glm-5" while currentProvider="anthropic": refuses silent switch to "zai"
		const unqualified = resolveModelReference(
			{
				text: "glm-5",
				currentProvider: "anthropic",
				preferProviderOrError: true,
				thinkingSuffix: "strict",
				fuzzy: false,
			},
			catalog,
			(provider) => provider === "anthropic" || provider === "zai",
		);
		expect(unqualified).toEqual({
			status: "not-found",
			reason: "other_provider",
			otherProviders: ["zai"],
		});

		// 2. Explicit "zai/glm-5" when "zai" is unauthenticated but "openrouter" has raw id "zai/glm-5": refuses silent billing switch
		const explicitUnusable = resolveModelReference(
			{
				text: "zai/glm-5",
				preferProviderOrError: true,
				thinkingSuffix: "strict",
				fuzzy: false,
			},
			catalog,
			(provider) => provider === "openrouter",
		);
		expect(explicitUnusable).toEqual({
			status: "not-found",
			reason: "other_provider",
			otherProviders: ["openrouter"],
		});
	});
});
