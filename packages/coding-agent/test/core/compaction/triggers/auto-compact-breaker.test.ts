import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import { createAssistantMessageEventStream, fauxAssistantMessage } from "@nycode/ai";
import { getModel, streamSimple } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import type { AgentSessionEvent } from "../../../../src/core/agent-session/agent-session-types.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import {
	AutoCompactBreaker,
	isAutoCompactBreakerEnabled,
	MAX_CONSECUTIVE_FAILURES,
	MAX_CONSECUTIVE_RAPID_REFILLS,
	RAPID_REFILL_TOOL_TURN_THRESHOLD,
} from "../../../../src/core/compaction/triggers/auto-compact-breaker.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { createModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

describe("AutoCompactBreaker", () => {
	it("blocks the compaction that would be the third consecutive rapid refill", () => {
		const breaker = new AutoCompactBreaker();
		for (let i = 0; i < MAX_CONSECUTIVE_RAPID_REFILLS; i++) {
			const decision = breaker.evaluate();
			expect(decision.kind).toBe("allow");
			if (decision.kind === "allow") breaker.recordSuccess(decision);
			breaker.recordToolTurn();
		}
		const decision = breaker.evaluate();
		expect(decision).toMatchObject({ kind: "block", cause: "rapid_refill" });
	});

	it("does not count a refill after enough tool turns", () => {
		const breaker = new AutoCompactBreaker();
		for (let i = 0; i < 10; i++) {
			const decision = breaker.evaluate();
			expect(decision).toEqual({ kind: "allow", consecutiveRapidRefills: 0 });
			if (decision.kind === "allow") breaker.recordSuccess(decision);
			for (let t = 0; t < RAPID_REFILL_TOOL_TURN_THRESHOLD; t++) breaker.recordToolTurn();
		}
	});

	it("blocks after consecutive failures and resets on success or reset()", () => {
		const breaker = new AutoCompactBreaker();
		for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) breaker.recordFailure();
		expect(breaker.evaluate()).toMatchObject({ kind: "block", cause: "failures" });
		expect(breaker.shouldReportBlock()).toBe(true);
		expect(breaker.shouldReportBlock()).toBe(false);
		breaker.reset();
		expect(breaker.evaluate().kind).toBe("allow");
		expect(breaker.shouldReportBlock()).toBe(true);
	});

	it("is enabled only by NYCODE_AUTOCOMPACT_BREAKER=1", () => {
		expect(isAutoCompactBreakerEnabled({})).toBe(false);
		expect(isAutoCompactBreakerEnabled({ NYCODE_AUTOCOMPACT_BREAKER: "0" })).toBe(false);
		expect(isAutoCompactBreakerEnabled({ NYCODE_AUTOCOMPACT_BREAKER: "1" })).toBe(true);
	});
});

describe("AgentSession threshold auto-compaction breaker", () => {
	let session: AgentSession;
	let sessionManager: SessionManager;
	let tempDir: string;
	let summaryCalls: number;
	let failSummaries: boolean;
	const previousFlag = process.env.NYCODE_AUTOCOMPACT_BREAKER;

	beforeEach(async () => {
		tempDir = join(tmpdir(), `nycode-auto-breaker-${Date.now()}-${Math.random()}`);
		mkdirSync(tempDir, { recursive: true });
		const model = getModel("anthropic", "claude-haiku-4-5");
		if (!model) throw new Error("expected claude-haiku-4-5 model");
		const agent = new Agent({ streamFn: streamSimple, initialState: { model, systemPrompt: "Test", tools: [] } });
		sessionManager = SessionManager.inMemory();
		const settingsManager = SettingsManager.create(tempDir, tempDir);
		settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		session = new AgentSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});
		summaryCalls = 0;
		failSummaries = false;
		session.agent.streamFunction = (summaryModel) => {
			summaryCalls++;
			const stream = createAssistantMessageEventStream();
			const base = {
				...fauxAssistantMessage(failSummaries ? "" : `summary ${summaryCalls}`),
				api: summaryModel.api,
				provider: summaryModel.provider,
				model: summaryModel.id,
				usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: ZERO_COST },
			};
			void Promise.resolve().then(() => {
				if (failSummaries) {
					stream.push({
						type: "error",
						reason: "error",
						error: { ...base, stopReason: "error", errorMessage: "invalid request" },
					});
				} else {
					stream.push({ type: "done", reason: "stop", message: base });
				}
			});
			return stream;
		};
	});

	afterEach(() => {
		session.dispose();
		vi.restoreAllMocks();
		if (previousFlag === undefined) delete process.env.NYCODE_AUTOCOMPACT_BREAKER;
		else process.env.NYCODE_AUTOCOMPACT_BREAKER = previousFlag;
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true });
	});

	function appendExchange(label: string): void {
		const model = session.model;
		if (!model) throw new Error("expected session model");
		const now = Date.now();
		sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: `user ${label}` }],
			timestamp: now,
		});
		sessionManager.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: `assistant ${label}` }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100, cost: ZERO_COST },
			stopReason: "stop",
			timestamp: now + 1,
		});
	}

	function runThreshold(): Promise<boolean> {
		return (
			session as unknown as { _runAutoCompaction: (reason: "threshold", willRetry: boolean) => Promise<boolean> }
		)._runAutoCompaction("threshold", false);
	}

	/** Compaction outcomes in order: "ok" or the error message. */
	function collectOutcomes(): string[] {
		const outcomes: string[] = [];
		session.subscribe((event: AgentSessionEvent) => {
			if (event.type !== "compaction_end") return;
			outcomes.push(event.result ? "ok" : (event.errorMessage ?? "aborted"));
		});
		return outcomes;
	}

	it("stops the fourth back-to-back threshold compaction without calling the summarizer", async () => {
		process.env.NYCODE_AUTOCOMPACT_BREAKER = "1";
		const outcomes = collectOutcomes();
		for (let i = 0; i < MAX_CONSECUTIVE_RAPID_REFILLS; i++) {
			appendExchange(`round ${i}`);
			await runThreshold();
		}
		expect(outcomes).toEqual(["ok", "ok", "ok"]);
		const callsBeforeBlock = summaryCalls;
		appendExchange("round blocked");
		await runThreshold();
		appendExchange("round blocked again");
		await runThreshold();
		expect(summaryCalls).toBe(callsBeforeBlock);
		expect(outcomes).toHaveLength(4);
		expect(outcomes[3]).toContain("Auto-compaction paused");
	});

	it("pauses after consecutive summarizer failures", async () => {
		process.env.NYCODE_AUTOCOMPACT_BREAKER = "1";
		failSummaries = true;
		const outcomes = collectOutcomes();
		for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) {
			appendExchange(`round ${i}`);
			await runThreshold();
		}
		const callsBeforeBlock = summaryCalls;
		appendExchange("round blocked");
		await runThreshold();
		expect(summaryCalls).toBe(callsBeforeBlock);
		expect(outcomes).toHaveLength(MAX_CONSECUTIVE_FAILURES + 1);
		expect(outcomes.at(-1)).toContain(`after ${MAX_CONSECUTIVE_FAILURES} consecutive failures`);
	});

	it("keeps compacting every time when the flag is off", async () => {
		delete process.env.NYCODE_AUTOCOMPACT_BREAKER;
		const outcomes = collectOutcomes();
		for (let i = 0; i < MAX_CONSECUTIVE_RAPID_REFILLS + 2; i++) {
			appendExchange(`round ${i}`);
			await runThreshold();
		}
		expect(outcomes).toEqual(Array(MAX_CONSECUTIVE_RAPID_REFILLS + 2).fill("ok"));
	});
});
