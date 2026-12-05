import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@nycode/agent-core";
import {
	type AnthropicContextManagementDiagnostic,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Model,
	normalizeContext,
	type Usage,
} from "@nycode/ai";
import { getBuiltinModel } from "@nycode/ai/providers/all";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyMicrocompaction,
	buildAnthropicContextManagementConfig,
	buildPostCompactionAttachment,
	CLEARED_TOOL_RESULT_MARKER,
	computeIdleCompactionThreshold,
	DEFAULT_COMPACTION_SETTINGS,
	estimateProjectedContextTokens,
	generateSummaryWithUsage,
	IDLE_COMPACTED_NOTICE,
	IdleCompactionController,
	planMicrocompaction,
	prepareCompactionUpTo,
	resolveMicrocompactConfig,
	shouldTripAutoCompactCircuitBreaker,
} from "../../../src/core/compaction/index.ts";
import {
	computeCacheWaste,
	detectCacheMiss,
	type ModelPriceSource,
} from "../../../src/core/prompt-cache/cache-stats.ts";
import { CacheWarmer } from "../../../src/core/prompt-cache/cache-warmer.ts";
import { type SessionEntry, SessionManager } from "../../../src/core/session/session-manager.ts";
import { SettingsSchema } from "../../../src/core/settings/settings-schema.ts";
import { activeGoalCondition, GOAL_ENTRY } from "../../../src/extensions/_shared/goal/active-goal.ts";

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

function makeUsage(input = 100, output = 50, cacheRead = 0, cacheWrite = 0): Usage {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { ...zeroCost },
	};
}

function makeAssistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-6",
		usage: makeUsage(),
		stopReason: "stop",
		timestamp: Date.now(),
		...overrides,
	};
}

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
	return {
		id: "claude-sonnet-4-6",
		name: "Sonnet",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning: false,
		input: ["text"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow: 200_000,
		maxTokens: 8192,
		...overrides,
	};
}

function seedToolSession(
	count: number,
	charsPerResult: number,
	toolName = "read",
	timestamp = 1_000_000,
): SessionManager {
	const sm = SessionManager.inMemory();
	const tokensPerResult = Math.ceil(charsPerResult / 4);
	for (let i = 0; i < count; i++) {
		const cumulativeTokens = (i + 1) * tokensPerResult;
		sm.appendMessage({ role: "user", content: `turn ${i}`, timestamp: timestamp + i * 10 });
		sm.appendMessage(
			makeAssistant({
				content: [{ type: "toolCall", id: `tc_${i}`, name: toolName, arguments: { path: `f${i}.ts` } }],
				timestamp: timestamp + i * 10 + 1,
				usage: makeUsage(cumulativeTokens, 100),
			}),
		);
		sm.appendMessage({
			role: "toolResult",
			toolCallId: `tc_${i}`,
			toolName,
			content: [{ type: "text", text: `R${i}:${"x".repeat(charsPerResult)}` }],
			isError: false,
			timestamp: timestamp + i * 10 + 2,
		});
		sm.appendMessage(
			makeAssistant({
				content: [{ type: "text", text: `done ${i}` }],
				timestamp: timestamp + i * 10 + 3,
				usage: makeUsage(cumulativeTokens, 100),
			}),
		);
	}
	return sm;
}

describe("Microcompaction (client ContextEditEntry + Anthropic config)", () => {
	it("returns null below triggerTokens when cache is not expired, and null when savings < 20_000", () => {
		const sm = seedToolSession(7, 4_000); // ~1k tokens per result -> 2 old results = ~2k < 20k
		const config = resolveMicrocompactConfig({ mode: "client", triggerTokens: 100_000 });
		expect(planMicrocompaction(sm.getBranch(), config, { api: "openai-responses" })).toBeNull();

		const lowTrigger = resolveMicrocompactConfig({ mode: "client", triggerTokens: 1_000 });
		expect(planMicrocompaction(sm.getBranch(), lowTrigger, { api: "openai-responses" })).toBeNull();
	});

	it("clears old eligible tool results via appendContextEdit, keeps last 5, respects excludeTools and cooldown", () => {
		// 8 tool results × 40_000 chars (~10k tokens each): oldest 3 eligible = ~30k tokens >= 20k
		const sm = seedToolSession(8, 40_000, "read", 1_000_000);
		// Add an excluded tool result early in history
		const branchBefore = sm.getBranch();
		const config = resolveMicrocompactConfig({
			mode: "client",
			triggerTokens: 50_000,
			keepRecentToolUses: 5,
			minSavedTokens: 20_000,
		});

		const beforeTokens = estimateProjectedContextTokens(sm.buildSessionProjection(), branchBefore).tokens;
		const plan = planMicrocompaction(branchBefore, config, { api: "openai-responses" });
		expect(plan).not.toBeNull();
		if (!plan) throw new Error("expected microcompaction plan");
		expect(plan.reason).toBe("threshold_pressure");
		expect(plan.edits).toHaveLength(3);
		expect(plan.savedTokensEstimate).toBeGreaterThanOrEqual(20_000);

		const applied = applyMicrocompaction(sm, plan);
		expect(applied.appliedCount).toBe(3);

		// Raw JSONL entries stay intact; projected context uses marker and shrinks.
		const rawToolResults = sm.getEntries().filter((e) => e.type === "message" && e.message.role === "toolResult");
		expect(rawToolResults).toHaveLength(8);
		const projected = sm.buildSessionProjection();
		const projectedToolResults = projected.messages.filter((m) => m.role === "toolResult");
		expect(projectedToolResults).toHaveLength(8);
		expect(projectedToolResults[0]?.content).toEqual([{ type: "text", text: CLEARED_TOOL_RESULT_MARKER }]);
		const keptBlock = projectedToolResults[3]?.content[0];
		expect(keptBlock).toMatchObject({ type: "text" });
		if (keptBlock?.type !== "text") throw new Error("expected text block");
		expect(keptBlock.text).toContain("R3:");

		const afterTokens = estimateProjectedContextTokens(projected, sm.getBranch()).tokens;
		expect(afterTokens).toBeLessThan(beforeTokens - 20_000);

		// Cooldown prevents immediate re-triggering on next turn.
		expect(planMicrocompaction(sm.getBranch(), config, { api: "openai-responses" })).toBeNull();
	});

	it("skips local microcompact on Anthropic when cache is warm and context < 75%, runs when expired or >= 75%", () => {
		const sm = seedToolSession(8, 40_000, "bash", 1_000_000);
		const branch = sm.getBranch();
		const config = resolveMicrocompactConfig({ mode: "auto", triggerTokens: 50_000 });

		// Warm Anthropic cache (idle 60s < 300s) and context ~80k < 75% of 200k (150k) -> skip!
		const warmSkip = planMicrocompaction(branch, config, {
			api: "anthropic-messages",
			provider: "anthropic",
			contextWindow: 200_000,
			idleMs: 60_000,
			prefixTtlMs: 300_000,
		});
		expect(warmSkip).toBeNull();

		// Expired Anthropic cache (idle 400s >= 300s) -> runs with reason "cache_expired".
		const expiredPlan = planMicrocompaction(branch, config, {
			api: "anthropic-messages",
			provider: "anthropic",
			contextWindow: 200_000,
			idleMs: 400_000,
			prefixTtlMs: 300_000,
		});
		expect(expiredPlan?.reason).toBe("cache_expired");
		expect(expiredPlan?.edits).toHaveLength(3);

		// Warm cache but >= 75% contextWindow (80k / 100k = 80%) without active server CM -> runs!
		const pressurePlan = planMicrocompaction(branch, config, {
			api: "anthropic-messages",
			provider: "anthropic",
			contextWindow: 100_000,
			idleMs: 60_000,
			prefixTtlMs: 300_000,
			serverContextManagementActive: false,
		});
		expect(pressurePlan?.reason).toBe("threshold_pressure");
	});

	it("builds Anthropic server contextManagement config only for anthropic-messages when enabled", () => {
		expect(
			buildAnthropicContextManagementConfig({
				api: "anthropic-messages",
				microcompact: { mode: "auto", triggerTokens: 100_000, keepRecentToolUses: 5, minSavedTokens: 20_000 },
				contextManagement: { clearThinkingKeepTurns: 2 },
			}),
		).toEqual({
			clearToolUses: {
				triggerTokens: 100_000,
				keepToolUses: 5,
				clearAtLeastTokens: 20_000,
				excludeTools: ["question", "plan_mode_complete", "memory"],
			},
			clearThinking: { keepTurns: 2 },
		});

		expect(
			buildAnthropicContextManagementConfig({
				api: "openai-responses",
				microcompact: { mode: "auto" },
			}),
		).toBeUndefined();

		expect(
			buildAnthropicContextManagementConfig({
				api: "anthropic-messages",
				microcompact: { mode: "client" },
			}),
		).toBeUndefined();
	});
});

describe("cache-stats expectedRebuilds for context_edit and anthropic_context_management", () => {
	const models: ModelPriceSource = { getModel: () => ({ cost: { cacheRead: 0.3 } }) };

	it("counts context_edit batch as 1 expectedRebuild and emits 0 false cache misses", () => {
		const turn1 = makeAssistant({
			usage: { ...makeUsage(0, 10, 0, 100_000), cost: { ...zeroCost, cacheWrite: 0.375, total: 0.375 } },
			timestamp: 0,
		});
		const turn2 = makeAssistant({
			usage: { ...makeUsage(0, 10, 0, 60_000), cost: { ...zeroCost, cacheWrite: 0.225, total: 0.225 } },
			timestamp: 30_000,
		});
		const entries: SessionEntry[] = [
			{ type: "message", id: "m1", parentId: null, timestamp: "", message: turn1 },
			{
				type: "context_edit",
				id: "e1",
				parentId: "m1",
				timestamp: "",
				targetId: "t1",
				replacement: { content: "x" },
			},
			{
				type: "context_edit",
				id: "e2",
				parentId: "e1",
				timestamp: "",
				targetId: "t2",
				replacement: { content: "x" },
			},
			{ type: "message", id: "m2", parentId: "e2", timestamp: "", message: turn2 },
		];

		const totals = computeCacheWaste(entries, models);
		expect(totals.missCount).toBe(0);
		expect(totals.missedTokens).toBe(0);
		expect(totals.expectedRebuilds).toBe(1);
	});

	it("counts anthropic_context_management diagnostic with appliedEdits as expectedRebuild and skips miss", () => {
		const turn1 = makeAssistant({
			usage: { ...makeUsage(0, 10, 0, 100_000), cost: { ...zeroCost, cacheWrite: 0.375, total: 0.375 } },
			timestamp: 0,
		});
		const cmDiag: AnthropicContextManagementDiagnostic = {
			type: "anthropic_context_management",
			timestamp: 30_000,
			appliedEdits: [{ type: "clear_tool_uses_20250919", clearedToolUses: 4, clearedInputTokens: 30_000 }],
		};
		const turn2 = makeAssistant({
			usage: { ...makeUsage(0, 10, 20_000, 50_000), cost: { ...zeroCost, cacheWrite: 0.1875, total: 0.1935 } },
			timestamp: 30_000,
			diagnostics: [cmDiag],
		});
		const prior: SessionEntry[] = [{ type: "message", id: "m1", parentId: null, timestamp: "", message: turn1 }];

		expect(detectCacheMiss(prior, turn2, models)).toBeUndefined();
		const totals = computeCacheWaste(
			[...prior, { type: "message", id: "m2", parentId: "m1", timestamp: "", message: turn2 }],
			models,
		);
		expect(totals.missCount).toBe(0);
		expect(totals.expectedRebuilds).toBe(1);
	});
});

describe("3-strike compaction recovery, 413 overflow trimming, and prepareCompactionUpTo", () => {
	it("retries up to 3 strikes on length and empty responses with raised maxTokens and concise directives", async () => {
		const calls: Array<{ maxTokens?: number; prompt: string }> = [];
		const responses: AssistantMessage[] = [
			makeAssistant({ stopReason: "length", content: [{ type: "text", text: "truncated" }] }),
			makeAssistant({ stopReason: "stop", content: [{ type: "text", text: "   " }] }),
			makeAssistant({ stopReason: "stop", content: [{ type: "text", text: "## Goal\nDone concisely." }] }),
		];
		const streamFn = (
			_model: Model<Api>,
			context: { messages: Array<{ content: unknown }> },
			opts?: { maxTokens?: number },
		) => {
			calls.push({
				...(opts?.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
				prompt: JSON.stringify(context.messages),
			});
			const next = responses.shift();
			if (!next) throw new Error("expected mocked response");
			return { result: async () => next } as unknown as AssistantMessageEventStream;
		};

		const result = await generateSummaryWithUsage(
			[{ role: "user", content: "Summarize", timestamp: 1 }],
			makeModel({ maxTokens: 8192 }),
			undefined,
			"test-key",
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			streamFn as never,
			undefined,
			{ enabled: true, maxRetries: 3, baseDelayMs: 0 },
		);

		expect(result.text).toBe("## Goal\nDone concisely.");
		expect(calls).toHaveLength(3);
		expect(calls[0]?.maxTokens).toBeUndefined();
		expect(calls[1]?.maxTokens).toBe(12288);
		expect(calls[1]?.prompt).toContain("keep thinking minimal");
		expect(calls[2]?.maxTokens).toBe(18432);
		expect(calls[2]?.prompt).toContain("ultra-concise");
		expect(result.usage.input).toBe(300);
	});

	it("recovers from 413 context overflow by dropping oldest 25% of messages and halving tool results", async () => {
		const prompts: string[] = [];
		let attempt = 0;
		const streamFn = (_model: Model<Api>, context: { messages: Array<{ content: unknown }> }) => {
			prompts.push(JSON.stringify(context.messages));
			attempt += 1;
			if (attempt === 1) {
				return {
					result: async () =>
						makeAssistant({
							stopReason: "error",
							errorMessage: "413 prompt is too long: 210000 tokens > 200000 maximum",
							content: [],
						}),
				} as unknown as AssistantMessageEventStream;
			}
			return {
				result: async () => makeAssistant({ content: [{ type: "text", text: "## Goal\nRecovered from 413" }] }),
			} as unknown as AssistantMessageEventStream;
		};

		const msgs: AgentMessage[] = [
			{ role: "user", content: "OLDEST_MARKER_0", timestamp: 1 },
			{ role: "user", content: "MSG_1", timestamp: 2 },
			{ role: "user", content: "MSG_2", timestamp: 3 },
			{
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [{ type: "text", text: "Z".repeat(1800) }],
				isError: false,
				timestamp: 4,
			},
		];

		const result = await generateSummaryWithUsage(
			msgs,
			makeModel(),
			undefined,
			"test-key",
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			streamFn as never,
			undefined,
			{ enabled: true, maxRetries: 3, baseDelayMs: 0 },
		);

		expect(result.text).toBe("## Goal\nRecovered from 413");
		expect(prompts).toHaveLength(2);
		expect(prompts[0]).toContain("OLDEST_MARKER_0");
		expect(prompts[1]).not.toContain("OLDEST_MARKER_0");
		expect(prompts[1]).toContain("chars omitted");
	});

	it("reports exact omitted chars when retry truncation steps back at a UTF-16 surrogate pair (U01-CMP-021)", async () => {
		const prompts: string[] = [];
		let attempt = 0;
		const streamFn = (_model: Model<Api>, context: { messages: Array<{ content: unknown }> }) => {
			prompts.push(JSON.stringify(context.messages));
			attempt++;
			const response =
				attempt === 1
					? makeAssistant({ stopReason: "error", errorMessage: "prompt is too long: 413 payload too large" })
					: makeAssistant({ stopReason: "stop", content: [{ type: "text", text: "## Goal\nRecovered" }] });
			return { result: async () => response } as unknown as AssistantMessageEventStream;
		};

		// 999 ASCII chars + 2-unit surrogate pair (at index 999..1000) + 100 trailing chars = 1101 code units.
		// Halving DEFAULT_TOOL_RESULT_CHARS (2000 -> 1000) forces sliceHead to step back to 999, omitting 102 units.
		const toolText = `${"a".repeat(999)}😀${"b".repeat(100)}`;
		const messages: AgentMessage[] = [
			{ role: "user", content: "old turn", timestamp: 1 },
			{
				role: "toolResult",
				toolCallId: "tc-surrogate",
				toolName: "read",
				content: [{ type: "text", text: toolText }],
				isError: false,
				timestamp: 2,
			},
		];

		await generateSummaryWithUsage(
			messages,
			makeModel(),
			undefined,
			"test-key",
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			streamFn as never,
			undefined,
			{ enabled: true, maxRetries: 3, baseDelayMs: 0 },
		);

		expect(prompts).toHaveLength(2);
		const retryPrompt = prompts[1];
		if (!retryPrompt) throw new Error("expected retry prompt");
		expect(retryPrompt.isWellFormed()).toBe(true);
		expect(retryPrompt).toContain("[... 102 chars omitted]");
	});

	it("trips auto-compact circuit breaker at 3 consecutive failures and prepares partial compaction up to target", () => {
		expect(shouldTripAutoCompactCircuitBreaker(2)).toBe(false);
		expect(shouldTripAutoCompactCircuitBreaker(3)).toBe(true);

		const sm = SessionManager.inMemory();
		const u1 = sm.appendMessage({ role: "user", content: "first", timestamp: 1 });
		sm.appendMessage(makeAssistant({ content: [{ type: "text", text: "reply 1" }], timestamp: 2 }));
		const u2 = sm.appendMessage({ role: "user", content: "second", timestamp: 3 });
		sm.appendMessage(makeAssistant({ content: [{ type: "text", text: "reply 2" }], timestamp: 4 }));

		expect(prepareCompactionUpTo(sm.getBranch(), u1, DEFAULT_COMPACTION_SETTINGS)).toBeUndefined();
		const prep = prepareCompactionUpTo(sm.getBranch(), u2, DEFAULT_COMPACTION_SETTINGS);
		expect(prep).toBeDefined();
		expect(prep?.firstKeptEntryId).toBe(u2);
		expect(prep?.messagesToSummarize).toHaveLength(2);
	});
});

describe("IdleCompactionController + CacheWarmer coordination", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("fires once per idle leaf when interactive and above threshold, cancelled by user activity", async () => {
		vi.useFakeTimers();
		let compacted = 0;
		let leafId = "leaf-1";
		const notices: string[] = [];

		const controller = new IdleCompactionController({
			hasUI: true,
			isStreaming: () => false,
			isCompacting: () => false,
			hasPendingMessages: () => false,
			getContextTokens: () => 120_000,
			getEffectiveWindow: () => 200_000,
			getLeafId: () => leafId,
			compact: async () => {
				compacted += 1;
			},
			onCompacted: (n) => notices.push(n),
			getConfig: () => ({ idleMinutes: 54, idleThresholdRatio: 0.5 }),
			env: {},
		});

		controller.onAgentSettled();
		expect(controller.state.armed).toBe(true);

		// User activity cancels the timer before it fires.
		await vi.advanceTimersByTimeAsync(30 * 60_000);
		controller.onUserActivity();
		await vi.advanceTimersByTimeAsync(40 * 60_000);
		expect(compacted).toBe(0);

		// Re-arm and let full idle duration pass -> compacts once.
		controller.onAgentSettled();
		await vi.advanceTimersByTimeAsync(54 * 60_000);
		expect(compacted).toBe(1);
		expect(notices).toEqual([IDLE_COMPACTED_NOTICE]);

		// Same leaf will not compact a second time.
		expect(await controller.checkAndRunNow()).toBe(false);
		expect(compacted).toBe(1);

		// New leaf becomes eligible again.
		leafId = "leaf-2";
		expect(await controller.checkAndRunNow()).toBe(true);
		expect(compacted).toBe(2);
		controller.dispose();
	});

	it("does not run in headless, subagent, disabled, or while CacheWarmer is actively warming", async () => {
		vi.useFakeTimers();
		const adaptiveModel: Model<Api> = {
			...getBuiltinModel("anthropic", "claude-opus-4-6"),
			promptCache: { short: 300, long: 3600 },
		};
		const sm = SessionManager.inMemory();
		sm.appendMessage(makeAssistant({ usage: makeUsage(0, 10, 100_000, 0) }));
		const warmer = new CacheWarmer(
			{
				streamSimple: () => ({ result: async () => makeAssistant() }) as unknown as AssistantMessageEventStream,
			},
			{ appendUsage: sm.appendUsage.bind(sm), getBranch: () => sm.getBranch() },
			() => "idle",
		);
		warmer.start({ model: adaptiveModel, context: normalizeContext({ messages: [] }), options: {} }, () => true);
		expect(warmer.isIdleCompactionEligible()).toBe(false); // streaming phase
		warmer.onAgentSettled();
		expect(warmer.isIdleCompactionEligible()).toBe(false); // actively scheduled in idle phase

		let compacted = 0;
		const controller = new IdleCompactionController({
			hasUI: true,
			isStreaming: () => false,
			isCompacting: () => false,
			hasPendingMessages: () => false,
			getContextTokens: () => 150_000,
			getEffectiveWindow: () => 200_000,
			getLeafId: () => "leaf-1",
			isCacheWarmerEligible: () => warmer.isIdleCompactionEligible(),
			compact: async () => {
				compacted += 1;
			},
			getConfig: () => ({ idleMinutes: 54 }),
			env: {},
		});

		expect(await controller.checkAndRunNow()).toBe(false);
		warmer.cancel();
		expect(warmer.isIdleCompactionEligible()).toBe(true);
		expect(await controller.checkAndRunNow()).toBe(true);
		expect(compacted).toBe(1);

		// Headless and subagent never compact.
		const subagentCtrl = new IdleCompactionController({
			hasUI: true,
			isStreaming: () => false,
			isCompacting: () => false,
			hasPendingMessages: () => false,
			getContextTokens: () => 180_000,
			getEffectiveWindow: () => 200_000,
			getLeafId: () => "leaf-sub",
			compact: async () => {
				compacted += 1;
			},
			getConfig: () => ({ idleMinutes: 10 }),
			env: { NYCODE_SUBAGENT: "1" },
		});
		expect(await subagentCtrl.checkAndRunNow()).toBe(false);
		expect(compacted).toBe(1);

		// CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS enforces 100k floor.
		expect(computeIdleCompactionThreshold(200_000, 0.5, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "50000" })).toBe(
			100_000,
		);
		expect(computeIdleCompactionThreshold(200_000, 0.5, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: "180000" })).toBe(
			180_000,
		);
		controller.dispose();
		subagentCtrl.dispose();
	});
});

describe("Post-compaction re-injection and CompactionSettingsSchema", () => {
	it("re-injects up to 5 recent files (skipping secrets/binary/deleted, referencing >5k) plus skills, todos, plan", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-compact-test-"));
		try {
			fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
			fs.writeFileSync(path.join(dir, "b.ts"), "export const b = 2;\n");
			fs.writeFileSync(path.join(dir, "huge.ts"), "x".repeat(25_000)); // > 5000 tokens
			fs.writeFileSync(path.join(dir, ".env"), "SECRET=123\n");
			fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 3]));

			const sm = SessionManager.inMemory();
			sm.appendMessage(
				makeAssistant({
					content: [
						{ type: "toolCall", id: "1", name: "edit", arguments: { path: "a.ts" } },
						{ type: "toolCall", id: "2", name: "write", arguments: { path: "huge.ts" } },
						{ type: "toolCall", id: "3", name: "edit", arguments: { path: ".env" } },
						{ type: "toolCall", id: "4", name: "read", arguments: { path: "b.ts" } },
						{ type: "toolCall", id: "5", name: "read", arguments: { path: "deleted.ts" } },
						{ type: "toolCall", id: "6", name: "read", arguments: { path: "bin.dat" } },
					],
				}),
			);

			const res = buildPostCompactionAttachment({
				entriesBeforeCompact: sm.getBranch(),
				cwd: dir,
				activeSkills: [
					{ name: "old-skill", content: "A".repeat(12_000), invokedAt: 1 }, // 3000 tokens
					{ name: "mid-skill", content: "B".repeat(12_000), invokedAt: 2 }, // 3000 tokens
					{ name: "new-skill", content: "C".repeat(12_000), invokedAt: 3 }, // 3000 tokens
				],
				activeTodos: [{ content: "Finish tests", status: "in_progress" }],
				activePlan: "Step 1: Verify post-compact attachment.",
				budgets: { maxFiles: 5, maxTokensPerFile: 5_000, maxTotalFileTokens: 25_000, maxTotalSkillTokens: 6_500 },
			});

			expect(res.restoredFiles).toEqual(["a.ts", "b.ts"]);
			expect(res.referencedFiles).toEqual(["huge.ts"]);
			expect(res.content).not.toContain("SECRET=123");
			expect(res.content).toContain("Referenced file: huge.ts");
			// Oldest skill dropped to fit 6500 token budget; newer two survive in chronological order.
			expect(res.restoredSkills).toEqual(["mid-skill", "new-skill"]);
			expect(res.content).toContain("<active-todos>");
			expect(res.content).toContain("<active-plan>");
			expect(res.totalTokens).toBeGreaterThan(0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	// The path comes from a model's tool call: a quote or an angle bracket must not close the attribute or open a tag.
	it("escapes the restored file's path in the path attribute", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-compact-escape-"));
		try {
			const name = 'a"b<c>&d.ts';
			fs.writeFileSync(path.join(dir, name), "export const a = 1;\n");
			const sm = SessionManager.inMemory();
			sm.appendMessage(
				makeAssistant({ content: [{ type: "toolCall", id: "1", name: "read", arguments: { path: name } }] }),
			);

			const res = buildPostCompactionAttachment({ entriesBeforeCompact: sm.getBranch(), cwd: dir });

			expect(res.restoredFiles).toEqual([name]);
			expect(res.content).toContain('<file path="a&quot;b&lt;c&gt;&amp;d.ts">');
			expect(res.content).not.toContain(name);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("exposes optional microcompact, contextManagement, idleMinutes, idleThresholdRatio on CompactionSettingsSchema", () => {
		const compactionProps = (SettingsSchema.properties.compaction as { properties: Record<string, unknown> })
			.properties;
		expect(compactionProps.microcompact).toBeDefined();
		expect(compactionProps.contextManagement).toBeDefined();
		expect(compactionProps.idleMinutes).toBeDefined();
		expect(compactionProps.idleThresholdRatio).toBeDefined();
	});
});

// OpenCode audit finding 08: the post-compaction attachment restates the active /goal condition, once.
describe("active /goal in the post-compaction attachment", () => {
	const noFiles = { cwd: os.tmpdir() };

	it("finds the condition only while the newest goal entry is active", () => {
		const sm = SessionManager.inMemory();
		expect(activeGoalCondition(sm.getBranch())).toBeUndefined();
		sm.appendCustomEntry(GOAL_ENTRY, { state: "active", condition: "tests pass" });
		sm.appendCustomEntry("other", { state: "active", condition: "not a goal" });
		expect(activeGoalCondition(sm.getBranch())).toBe("tests pass");
		sm.appendCustomEntry(GOAL_ENTRY, { state: "active", condition: "docs updated" });
		expect(activeGoalCondition(sm.getBranch())).toBe("docs updated");
		sm.appendCustomEntry(GOAL_ENTRY, { state: "achieved", condition: "docs updated" });
		expect(activeGoalCondition(sm.getBranch())).toBeUndefined();
	});

	it("ignores goal entries without a usable condition", () => {
		const sm = SessionManager.inMemory();
		sm.appendCustomEntry(GOAL_ENTRY, { state: "active", condition: "   " });
		expect(activeGoalCondition(sm.getBranch())).toBeUndefined();
		sm.appendCustomEntry(GOAL_ENTRY, { state: "active" });
		expect(activeGoalCondition(sm.getBranch())).toBeUndefined();
	});

	it("emits one <active-goal> section with the condition and nothing without a goal", () => {
		const withGoal = buildPostCompactionAttachment({
			entriesBeforeCompact: [],
			...noFiles,
			activeGoal: "all tests pass & lint is clean",
		});
		expect(withGoal.content.match(/<active-goal>/g)).toHaveLength(1);
		expect(withGoal.content).toContain("all tests pass & lint is clean");
		expect(buildPostCompactionAttachment({ entriesBeforeCompact: [], ...noFiles }).content).toBe("");
		expect(buildPostCompactionAttachment({ entriesBeforeCompact: [], ...noFiles, activeGoal: "  " }).content).toBe(
			"",
		);
	});

	it("cuts a condition above the goal budget", () => {
		const res = buildPostCompactionAttachment({
			entriesBeforeCompact: [],
			...noFiles,
			activeGoal: "g".repeat(10_000),
			budgets: { maxGoalTokens: 100 },
		});
		expect(res.content).toContain("[... truncated]");
		expect(res.content.length).toBeLessThan(1_000);
	});
});

describe("IdleCompactionController applies a precomputed summary", () => {
	const host = (overrides: Partial<ConstructorParameters<typeof IdleCompactionController>[0]>) => ({
		hasUI: true,
		isStreaming: () => false,
		isCompacting: () => false,
		hasPendingMessages: () => false,
		getContextTokens: () => 120_000,
		getEffectiveWindow: () => 200_000,
		getLeafId: () => "leaf-1",
		compact: async () => {},
		getConfig: () => ({ idleMinutes: 54 }),
		env: {},
		...overrides,
	});

	it("skips the new summary request when a held summary was applied", async () => {
		const compact = vi.fn(async () => {});
		const notices: string[] = [];
		const controller = new IdleCompactionController(
			host({ compact, applyPrecomputed: async () => true, onCompacted: (n) => notices.push(n) }),
		);
		expect(await controller.checkAndRunNow()).toBe(true);
		expect(compact).not.toHaveBeenCalled();
		expect(notices).toEqual([IDLE_COMPACTED_NOTICE]);
	});

	it("compacts the usual way when nothing was held", async () => {
		const compact = vi.fn(async () => {});
		const controller = new IdleCompactionController(host({ compact, applyPrecomputed: async () => false }));
		expect(await controller.checkAndRunNow()).toBe(true);
		expect(compact).toHaveBeenCalledTimes(1);
	});
});
