import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type AgentMessage } from "@nycode/agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type Message,
	type UserMessage,
} from "@nycode/ai";
import { getModel, type SimpleStreamOptions, streamSimple } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import {
	type CompactionPreparation,
	type CompactionResult,
	DEFAULT_COMPACTION_SETTINGS,
} from "../../../../src/core/compaction/compaction.ts";
import {
	generateSummaryWithUsage,
	SummarizationOverflowError,
} from "../../../../src/core/compaction/summary/llm-summary.ts";
import { createFileOps } from "../../../../src/core/compaction/summary/summarization-input.ts";
import {
	CacheReuseSummaryError,
	compactWithCacheReuse,
	compactWithTrimRetry,
	isCompactCacheReuseEnabled,
	isCompactPtlRetryEnabled,
	MAX_TRIM_ATTEMPTS,
	trimOldestMessages,
} from "../../../../src/core/compaction/summary/summary-recovery.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { createModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const USAGE = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: ZERO_COST };
const haikuModel = getModel("anthropic", "claude-haiku-4-5");
if (!haikuModel) throw new Error("expected claude-haiku-4-5 model");
const model = haikuModel;

function user(text: string): UserMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: 1 };
}

function preparation(messages: AgentMessage[]): CompactionPreparation {
	const fileOps = createFileOps();
	fileOps.read.add("src/a.ts");
	return {
		firstKeptEntryId: "kept",
		messagesToSummarize: messages,
		turnPrefixMessages: [],
		isSplitTurn: false,
		tokensBefore: 1234,
		fileOps,
		settings: DEFAULT_COMPACTION_SETTINGS,
	};
}

/** A stream function answering every call with `reply(callIndex)`; records contexts and options. */
function scriptedStream(reply: (call: number) => AssistantMessage) {
	const calls: Array<{ context: Context; options: SimpleStreamOptions | undefined }> = [];
	const streamFn = (_model: unknown, context: Context, options?: SimpleStreamOptions) => {
		calls.push({ context, options });
		const message = reply(calls.length);
		const stream = createAssistantMessageEventStream();
		void Promise.resolve().then(() => {
			if (message.stopReason === "error") stream.push({ type: "error", reason: "error", error: message });
			else if (message.stopReason === "aborted") stream.push({ type: "error", reason: "aborted", error: message });
			else if (message.stopReason === "length") stream.push({ type: "done", reason: "length", message });
			else stream.push({ type: "done", reason: "stop", message });
		});
		return stream;
	};
	return { calls, streamFn };
}

function reply(text: string, extra: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		...fauxAssistantMessage(text),
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: USAGE,
		...extra,
	};
}

describe("trimOldestMessages", () => {
	it("drops about a quarter of the tokens, at least one message, and orphaned tool results", () => {
		const big = "x".repeat(400);
		const messages: AgentMessage[] = [
			user(big),
			{
				...reply(""),
				content: [{ type: "toolCall", id: "c", name: "read", arguments: {} }],
				stopReason: "toolUse",
			},
			{
				role: "toolResult",
				toolCallId: "c",
				toolName: "read",
				content: [{ type: "text", text: big }],
				isError: false,
				timestamp: 1,
			},
			user(big),
			user(big),
		];
		const trimmed = trimOldestMessages(messages);
		expect(trimmed?.[0]).toBe(messages[3]);
		expect(trimOldestMessages([user("only")])).toBeUndefined();
	});
});

describe("compactWithTrimRetry", () => {
	it("retries overflows with trimmed history and stops after MAX_TRIM_ATTEMPTS", async () => {
		const seen: number[] = [];
		const many = Array.from({ length: 40 }, (_, i) => user(`message ${i} ${"y".repeat(100)}`));
		await expect(
			compactWithTrimRetry(preparation(many), async (current) => {
				seen.push(current.messagesToSummarize.length);
				throw new SummarizationOverflowError("Summarization failed: prompt is too long");
			}),
		).rejects.toBeInstanceOf(SummarizationOverflowError);
		expect(seen).toHaveLength(MAX_TRIM_ATTEMPTS + 1);
		const [firstCount, secondCount] = seen;
		if (firstCount === undefined || secondCount === undefined) throw new Error("expected retry counts");
		expect(secondCount).toBeLessThan(firstCount);
	});

	it("returns the first successful result and does not retry other errors", async () => {
		const result: CompactionResult = { summary: "ok", firstKeptEntryId: "kept", tokensBefore: 1 };
		let calls = 0;
		await expect(
			compactWithTrimRetry(preparation([user("a"), user("b")]), async () => {
				calls++;
				if (calls === 1) throw new SummarizationOverflowError("overflow");
				return result;
			}),
		).resolves.toBe(result);
		await expect(
			compactWithTrimRetry(preparation([user("a")]), async () => {
				throw new Error("auth failed");
			}),
		).rejects.toThrow("auth failed");
	});

	it("rethrows the overflow when nothing is left to trim", async () => {
		await expect(
			compactWithTrimRetry(preparation([user("a")]), async () => {
				throw new SummarizationOverflowError("overflow");
			}),
		).rejects.toBeInstanceOf(SummarizationOverflowError);
	});

	it("escalates length-stop overflow with zero output and full context window as SummarizationOverflowError (U01-CMP-013)", async () => {
		const { streamFn } = scriptedStream(() =>
			reply("", {
				stopReason: "length",
				usage: {
					input: model.contextWindow,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: model.contextWindow,
					cost: ZERO_COST,
				},
			}),
		);
		await expect(
			generateSummaryWithUsage(
				[user("large conversation")],
				model,
				undefined,
				"k",
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				streamFn,
			),
		).rejects.toBeInstanceOf(SummarizationOverflowError);
	});
});

describe("compactWithCacheReuse", () => {
	const session: Message[] = [
		{ role: "user", content: [{ type: "text", text: "fix the bug" }], timestamp: 1 },
		reply("done"),
	];
	const request = { model, apiKey: "k", thinkingLevel: "off" as const, sessionId: "session-1" };

	it("appends the prompt after the session messages and keeps cache retention and session ID", async () => {
		const { calls, streamFn } = scriptedStream(() => reply("Sure:\n## Goal\nfix"));
		const result = await compactWithCacheReuse(
			preparation([user("a")]),
			session,
			request,
			"focus on tests",
			new AbortController().signal,
			streamFn,
		);
		expect(result.summary.startsWith("## Goal\nfix")).toBe(true);
		expect(result.summary).toContain("src/a.ts");
		expect(result).toMatchObject({ firstKeptEntryId: "kept", tokensBefore: 1234, usage: USAGE });
		const firstCall = calls[0];
		if (!firstCall) throw new Error("expected provider call");
		const sent = firstCall.context.messages;
		expect(sent.slice(0, 2)).toEqual(session);
		const prompt = sent.at(-1);
		expect(prompt?.role).toBe("user");
		expect(JSON.stringify(prompt)).toContain("do not call any tool");
		expect(JSON.stringify(prompt)).toContain("Additional focus: focus on tests");
		expect(firstCall.options?.cacheRetention).toBeUndefined();
		expect(firstCall.options?.sessionId).toBe("session-1");
	});

	it("rejects tool calls, empty summaries and error responses", async () => {
		const signal = new AbortController().signal;
		const toolCall = scriptedStream(() =>
			reply("", { content: [{ type: "toolCall", id: "c", name: "read", arguments: {} }] }),
		);
		await expect(
			compactWithCacheReuse(preparation([]), session, request, undefined, signal, toolCall.streamFn),
		).rejects.toThrow("attempted to call a tool");
		const empty = scriptedStream(() => reply("   "));
		await expect(
			compactWithCacheReuse(preparation([]), session, request, undefined, signal, empty.streamFn),
		).rejects.toThrow("empty summary");
		const failed = scriptedStream(() => reply("", { stopReason: "error", errorMessage: "bad request" }));
		await expect(
			compactWithCacheReuse(preparation([]), session, request, undefined, signal, failed.streamFn),
		).rejects.toThrow("bad request");
	});

	it("marks only failures the textual summary can avoid as a fallback", async () => {
		const signal = new AbortController().signal;
		// A transient provider error that outlived the retries would hit the textual request too: no fallback.
		const transient = scriptedStream(() => reply("", { stopReason: "error", errorMessage: "terminated" }));
		const outage = compactWithCacheReuse(preparation([]), session, request, undefined, signal, transient.streamFn);
		await expect(outage).rejects.toThrow("terminated");
		await expect(outage).rejects.not.toBeInstanceOf(CacheReuseSummaryError);
		// A rejected request may be specific to the session's tools and history: the textual one can still work.
		const rejected = scriptedStream(() => reply("", { stopReason: "error", errorMessage: "bad request" }));
		await expect(
			compactWithCacheReuse(preparation([]), session, request, undefined, signal, rejected.streamFn),
		).rejects.toBeInstanceOf(CacheReuseSummaryError);
	});

	it("does not trigger textual fallback when aborted by signal or stopReason (U01-CMP-003)", async () => {
		const controller = new AbortController();
		controller.abort();
		const abortedBySignal = scriptedStream(() => reply("", { stopReason: "aborted" }));
		const runSignal = compactWithCacheReuse(
			preparation([]),
			session,
			request,
			undefined,
			controller.signal,
			abortedBySignal.streamFn,
		);
		await expect(runSignal).rejects.toThrow("aborted");
		await expect(runSignal).rejects.not.toBeInstanceOf(CacheReuseSummaryError);

		const abortedByStopReason = scriptedStream(() => reply("", { stopReason: "aborted" }));
		const runStopReason = compactWithCacheReuse(
			preparation([]),
			session,
			request,
			undefined,
			new AbortController().signal,
			abortedByStopReason.streamFn,
		);
		await expect(runStopReason).rejects.toThrow("aborted");
		await expect(runStopReason).rejects.not.toBeInstanceOf(CacheReuseSummaryError);
	});

	it("redacts echoed secrets from the persisted summary (U01-CMP-018)", async () => {
		const { streamFn } = scriptedStream(() =>
			reply("## Goal\nRotate AKIAIOSFODNN7EXAMPLE and Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig"),
		);
		const result = await compactWithCacheReuse(
			preparation([user("a")]),
			session,
			request,
			undefined,
			new AbortController().signal,
			streamFn,
		);
		expect(result.summary).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(result.summary).not.toContain("eyJhbGciOiJIUzI1NiJ9.secret.sig");
		expect(result.summary).toContain("## Goal");
	});

	it("is gated by its flags", () => {
		// On by default since the context-economy A/B (s10, k=3): 26/27 against 21/27 without it.
		expect(isCompactCacheReuseEnabled({})).toBe(true);
		expect(isCompactCacheReuseEnabled({ NYCODE_COMPACT_CACHE_REUSE: "1" })).toBe(true);
		expect(isCompactCacheReuseEnabled({ NYCODE_COMPACT_CACHE_REUSE: "0" })).toBe(false);
		expect(isCompactPtlRetryEnabled({})).toBe(false);
		expect(isCompactPtlRetryEnabled({ NYCODE_COMPACT_PTL_RETRY: "1" })).toBe(true);
	});
});

describe("AgentSession compaction with finding 22 flags", () => {
	let session: AgentSession;
	let sessionManager: SessionManager;
	let tempDir: string;
	const saved = { reuse: process.env.NYCODE_COMPACT_CACHE_REUSE, ptl: process.env.NYCODE_COMPACT_PTL_RETRY };

	beforeEach(async () => {
		tempDir = join(tmpdir(), `nycode-summary-recovery-${Date.now()}-${Math.random()}`);
		mkdirSync(tempDir, { recursive: true });
		const agent = new Agent({ streamFn: streamSimple, initialState: { model, systemPrompt: "Test", tools: [] } });
		sessionManager = SessionManager.inMemory();
		const settingsManager = SettingsManager.create(tempDir, tempDir);
		settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1, algorithmicFallback: false } });
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
		session = new AgentSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(await createModelRegistry(authStorage, tempDir)),
			resourceLoader: createTestResourceLoader(),
		});
		for (let i = 0; i < 3; i++) {
			sessionManager.appendMessage(user(`question ${i}`));
			sessionManager.appendMessage(reply(`answer ${i}`, { timestamp: 2 + i }));
		}
		session.agent.state.messages = sessionManager.buildSessionContext().messages;
	});

	afterEach(() => {
		session.dispose();
		for (const [key, value] of [
			["NYCODE_COMPACT_CACHE_REUSE", saved.reuse],
			["NYCODE_COMPACT_PTL_RETRY", saved.ptl],
		] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true });
	});

	it("summarizes over the session's own messages when cache reuse is on", async () => {
		process.env.NYCODE_COMPACT_CACHE_REUSE = "1";
		const { calls, streamFn } = scriptedStream(() => reply("## Goal\nreused"));
		session.agent.streamFunction = streamFn;
		const result = await session.compact();
		expect(calls).toHaveLength(1);
		expect(result.summary.startsWith("## Goal\nreused")).toBe(true);
		const firstCall = calls[0];
		if (!firstCall) throw new Error("expected provider call");
		expect(JSON.stringify(firstCall.context.messages[0])).toContain("question 0");
		expect(JSON.stringify(firstCall.context.messages)).not.toContain("<conversation>");
	});

	it("falls back to the textual summary when the cache-reuse request fails", async () => {
		process.env.NYCODE_COMPACT_CACHE_REUSE = "1";
		const { calls, streamFn } = scriptedStream((call) =>
			call === 1 ? reply("", { stopReason: "error", errorMessage: "invalid request" }) : reply("## Goal\ntext"),
		);
		session.agent.streamFunction = streamFn;
		const result = await session.compact();
		expect(result.summary.startsWith("## Goal\ntext")).toBe(true);
		const secondCall = calls[1];
		if (!secondCall) throw new Error("expected fallback call");
		expect(JSON.stringify(secondCall.context.messages)).toContain("<conversation>");
	});

	it("retries an overflowing textual summary with trimmed history when PTL retry is on", async () => {
		process.env.NYCODE_COMPACT_PTL_RETRY = "1";
		const { calls, streamFn } = scriptedStream((call) =>
			call === 1
				? reply("", { stopReason: "error", errorMessage: "prompt is too long: 250000 tokens > 200000 maximum" })
				: reply("## Goal\ntrimmed"),
		);
		session.agent.streamFunction = streamFn;
		const result = await session.compact();
		expect(result.summary.startsWith("## Goal\ntrimmed")).toBe(true);
		expect(calls.length).toBeGreaterThanOrEqual(2);
	});

	it("fails on the first overflow when PTL retry is off", async () => {
		delete process.env.NYCODE_COMPACT_PTL_RETRY;
		const { streamFn } = scriptedStream(() =>
			reply("", { stopReason: "error", errorMessage: "prompt is too long: 250000 tokens > 200000 maximum" }),
		);
		session.agent.streamFunction = streamFn;
		await expect(session.compact()).rejects.toThrow("prompt is too long");
	});
});
