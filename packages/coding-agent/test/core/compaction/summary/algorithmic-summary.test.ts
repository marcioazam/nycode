import type { AgentMessage } from "@nycode/agent-core";
import type { AssistantMessage, Model } from "@nycode/ai/compat";
import { describe, expect, it } from "vitest";
import {
	buildAlgorithmicSummary,
	type CompactionDetails,
	type CompactionPreparation,
	compact,
	DEFAULT_CHARS_PER_TOKEN,
	estimateCalibratedCharsPerToken,
	estimateTokensCalibrated,
	isRecoverableCompactionError,
	prepareCompaction,
} from "../../../../src/core/compaction/index.ts";
import { createFileOps } from "../../../../src/core/compaction/summary/summarization-input.ts";
import type { SessionEntry } from "../../../../src/core/session/session-manager.ts";

const FAKE_MODEL: Model<"anthropic-messages"> = {
	id: "claude-test",
	name: "Claude Test",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200_000,
	maxTokens: 8192,
};

function makeAssistant(text: string, inputTokens = 0): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-test",
		usage: {
			input: inputTokens,
			output: inputTokens > 0 ? 50 : 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: inputTokens > 0 ? inputTokens + 50 : 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function makeSamplePreparation(overrides?: Partial<CompactionPreparation["settings"]>): CompactionPreparation {
	const fileOps = createFileOps();
	fileOps.read.add("src/billing/invoice.ts");
	fileOps.edited.add("src/billing/tax.ts");

	const messagesToSummarize: AgentMessage[] = [
		{
			role: "user",
			content: "Fix invoice rounding failure in src/billing/tax.ts and verify all tests pass.",
			timestamp: 1000,
		},
		{
			role: "assistant",
			content: [
				{
					type: "text",
					text: "Decided to switch rounding to integer cents in src/billing/tax.ts:44 to avoid float drift.",
				},
				{ type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "vitest run test/tax.test.ts" } },
			],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-test",
			usage: {
				input: 500,
				output: 120,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 620,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 2000,
		},
		{
			role: "toolResult",
			toolCallId: "tc-1",
			toolName: "bash",
			content: [{ type: "text", text: "FAIL AssertionError: expected 500 received 499 at src/billing/tax.ts:44" }],
			isError: true,
			timestamp: 3000,
		},
		{
			role: "user",
			content: "Please finish fixing the rounding edge case for negative discounts.",
			timestamp: 4000,
		},
	];

	return {
		firstKeptEntryId: "entry-keep-1",
		messagesToSummarize,
		turnPrefixMessages: [],
		isSplitTurn: false,
		tokensBefore: 18_000,
		previousSummary: "## Goal\nOld goal\n\nOpen objectives:\n- Preserve backwards-compatible invoice totals\n",
		fileOps,
		settings: {
			enabled: true,
			reserveTokens: 16384,
			keepRecentTokens: 20000,
			...overrides,
		},
		charsPerToken: 3.2,
	};
}

describe("adaptive charsPerToken calibration (Achado 06)", () => {
	it("clamps observed ratio to [2, 6] and defaults to 4 without valid usage", () => {
		expect(estimateCalibratedCharsPerToken(1000, undefined)).toBe(DEFAULT_CHARS_PER_TOKEN);
		expect(estimateCalibratedCharsPerToken(1000, 0)).toBe(DEFAULT_CHARS_PER_TOKEN);
		expect(estimateCalibratedCharsPerToken(0, 500)).toBe(DEFAULT_CHARS_PER_TOKEN);
		expect(estimateCalibratedCharsPerToken(1000, 1000)).toBe(2); // raw 1.0 -> clamped to 2
		expect(estimateCalibratedCharsPerToken(10_000, 500)).toBe(6); // raw 20.0 -> clamped to 6
		expect(estimateCalibratedCharsPerToken(3500, 1000)).toBe(3.5);
		expect(estimateTokensCalibrated(350, 3.5)).toBe(100);
	});

	it("calibrates charsPerToken inside prepareCompaction from last assistant usage", () => {
		// Dense CJK/JSON text (~2 chars/token): 2000 chars reported as 1000 tokens
		const denseText = `{${'"k":1,'.repeat(330)}}`;
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "e1",
				parentId: null,
				timestamp: "2026-11-30T00:00:00.000Z",
				message: { role: "user", content: denseText, timestamp: 1000 },
			},
			{
				type: "message",
				id: "e2",
				parentId: "e1",
				timestamp: "2026-11-30T00:00:01.000Z",
				message: makeAssistant("ok", 1000),
			},
			{
				type: "message",
				id: "e3",
				parentId: "e2",
				timestamp: "2026-11-30T00:00:02.000Z",
				message: { role: "user", content: "recent turn ".repeat(40), timestamp: 2000 },
			},
		];

		const prep = prepareCompaction(entries, {
			enabled: true,
			reserveTokens: 16384,
			keepRecentTokens: 100,
			calibrateCharsPerToken: true,
		});
		expect(prep).toBeDefined();
		if (!prep) return;
		expect(prep.charsPerToken).toBeGreaterThanOrEqual(2);
		expect(prep.charsPerToken).toBeLessThan(4);

		// Without opt-in calibrateCharsPerToken, charsPerToken is still computed for observability while cut-point keeps default chars/4.
		const defaultPrep = prepareCompaction(entries, {
			enabled: true,
			reserveTokens: 16384,
			keepRecentTokens: 100,
		});
		expect(defaultPrep).toBeDefined();
		if (!defaultPrep) return;
		expect(defaultPrep.charsPerToken).toBe(prep.charsPerToken);
	});
});

describe("algorithmic compaction mode and fail-safe fallback (Achado 06)", () => {
	it("runs opt-in algorithmic mode in < 20ms with 0 LLM calls and preserves goals, files, and active errors", async () => {
		let llmCalls = 0;
		const prep = makeSamplePreparation({ mode: "algorithmic" });
		const t0 = performance.now();
		const result = await compact(
			prep,
			FAKE_MODEL,
			"unused",
			undefined,
			"Keep negative discount edge case",
			undefined,
			undefined,
			async () => {
				llmCalls++;
				throw new Error("should never call LLM in algorithmic mode");
			},
		);
		const elapsedMs = performance.now() - t0;

		expect(llmCalls).toBe(0);
		expect(elapsedMs).toBeLessThan(20);
		expect(result.summary).toContain("Fix invoice rounding failure");
		expect(result.summary).toContain("negative discounts");
		expect(result.summary).toContain("AssertionError: expected 500 received 499");
		expect(result.summary).toContain("Preserve backwards-compatible invoice totals");
		expect(result.summary).toContain("src/billing/tax.ts");
		expect(result.summary).toContain("src/billing/invoice.ts");
		expect((result.details as CompactionDetails).mode).toBe("algorithmic");
		// File lists appear exactly once (not also under Workspace Anchors).
		expect(result.summary.split("<modified-files>").length - 1).toBe(1);
		expect(result.summary).not.toContain("- Modified files:");
		expect(result.summary).not.toContain("- Read files:");
	});

	it("automatically falls back to algorithmic summary when opt-in algorithmicFallback is enabled on 429/overflow/timeout", async () => {
		for (const errMsg of [
			"429 Too Many Requests: rate limit exceeded",
			"context_length_exceeded: prompt is too long",
			"fetch failed: ETIMEDOUT",
		]) {
			const prep = makeSamplePreparation({ algorithmicFallback: true });
			const result = await compact(
				prep,
				FAKE_MODEL,
				"unused",
				undefined,
				undefined,
				undefined,
				undefined,
				async () => {
					throw new Error(errMsg);
				},
			);
			const details = result.details as CompactionDetails;
			expect(details.mode).toBe("algorithmic-fallback");
			expect(details.fallbackReason).toContain(errMsg);
			expect(result.summary).toContain("AssertionError: expected 500 received 499");
			expect(result.summary).toContain("src/billing/tax.ts");
		}

		// With algorithmicFallback unset in the preparation, recoverable errors propagate (#6647 contract); the settings default is true since 2026-12-03.
		await expect(
			compact(
				makeSamplePreparation(),
				FAKE_MODEL,
				"unused",
				undefined,
				undefined,
				undefined,
				undefined,
				async () => {
					throw new Error("terminated");
				},
			),
		).rejects.toThrow("terminated");
	});

	// diag.jsonl 2026-11-30: a session grew past 1M tokens because every summary call was refused this way.
	it("recovers from provider refusals and spent plans that no LLM summary call can get past", () => {
		for (const message of [
			"Summarization failed: This request was blocked as it seems to violate Anthropic's Terms of Service restrictions on reverse engineering or duplicating model outputs.",
			"Summarization failed: Codex error: The usage limit has been reached",
			"Summarization failed: Devin quota exceeded: You have reached the rate limit for this model.",
		])
			expect(isRecoverableCompactionError(new Error(message)), message).toBe(true);
	});

	it("never swallows AbortError, toolCall contract errors, or length cap errors", async () => {
		const abortErr = new Error("Aborted");
		abortErr.name = "AbortError";
		expect(isRecoverableCompactionError(abortErr)).toBe(false);
		expect(isRecoverableCompactionError(new Error("Turn prefix summarization attempted to call a tool"))).toBe(false);
		expect(
			isRecoverableCompactionError(
				new Error("Summarization failed: generation hit the token cap and the summary is incomplete"),
			),
		).toBe(false);
		expect(isRecoverableCompactionError(new Error("503 Service Unavailable"))).toBe(true);

		const prep = makeSamplePreparation({ algorithmicFallback: true });
		const controller = new AbortController();
		controller.abort();
		await expect(
			compact(prep, FAKE_MODEL, "unused", undefined, undefined, controller.signal, undefined, async () => {
				throw new Error("429 rate limit");
			}),
		).rejects.toThrow(/429|aborted/i);
	});

	it("respects maxChars bound in buildAlgorithmicSummary", () => {
		const prep = makeSamplePreparation();
		const bounded = buildAlgorithmicSummary(prep.messagesToSummarize, {
			...(prep.previousSummary !== undefined ? { previousSummary: prep.previousSummary } : {}),
			maxChars: 700,
		});
		expect(bounded.length).toBeLessThanOrEqual(700);
		expect(bounded).toContain("## Goal");
	});

	it("never exceeds maxChars by 1 when truncating mid-word and never splits UTF-16 surrogate pairs", () => {
		const messages: AgentMessage[] = [
			{
				role: "user",
				content: "😀".repeat(200),
				timestamp: 1000,
			},
			makeAssistant(
				[
					`decided ${"a".repeat(200)}`,
					`implemented ${"b".repeat(200)}`,
					`verified ${"😀".repeat(120)}`,
					`fixed ${"c".repeat(200)}`,
				].join("\n"),
			),
		];
		for (const maxChars of [600, 601, 602, 603, 604]) {
			const summary = buildAlgorithmicSummary(messages, { maxChars });
			expect(summary.length).toBeLessThanOrEqual(maxChars);
			expect(summary.isWellFormed()).toBe(true);
		}
	});
});
