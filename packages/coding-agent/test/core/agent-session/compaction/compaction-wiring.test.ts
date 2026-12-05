// Wave-3 wiring of compaction in AgentSession (OpenCode audit): the background summary (06, experimental.compactPrecompute)
// and the active goal in the post-compaction attachment (08a). Streams are scripted, so no provider is called.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@nycode/agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	getPromptCacheTtlMs,
	type UserMessage,
} from "@nycode/ai";
import { type Model, type SimpleStreamOptions, streamSimple } from "@nycode/ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { POST_COMPACT_CUSTOM_TYPE } from "../../../../src/core/compaction/index.ts";
import type { PrecomputeState } from "../../../../src/core/compaction/triggers/precompute.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { type Settings, SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { createModelRegistry, getModelRuntime } from "../../../session-builders/in-memory-model-registry.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

const model: Model<"anthropic-messages"> = {
	id: "claude-wiring-test",
	name: "Claude wiring test",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200_000,
	maxTokens: 8_192,
	promptCache: { short: 300, long: 3_600 },
};
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
// 200k window, reserve 47k: compaction is due above 153k; a background summary may start 50k tokens earlier.
const RESERVE = 47_000;
const BIG = "x".repeat(40_000);

function usage(tokens: number) {
	return { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, cost: ZERO_COST };
}

function user(text: string): UserMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
}

function reply(text: string, tokens = 10, timestamp = Date.now()): AssistantMessage {
	return {
		...fauxAssistantMessage(text),
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: usage(tokens),
		timestamp,
	};
}

/** Answers call n with `answer(n)`; records each context. */
function scriptedStream(answer: (call: number) => AssistantMessage) {
	const calls: Array<{ context: Context; options: SimpleStreamOptions | undefined }> = [];
	const streamFn = (_model: unknown, context: Context, options?: SimpleStreamOptions) => {
		calls.push({ context, options });
		const message = answer(calls.length);
		const stream = createAssistantMessageEventStream();
		void Promise.resolve().then(() => stream.push({ type: "done", reason: "stop", message }));
		return stream;
	};
	return { calls, streamFn };
}

interface Internals {
	_checkCompaction(message: AssistantMessage): Promise<boolean>;
	_precompute: { state: PrecomputeState };
	_idleCompaction: { checkAndRunNow(): Promise<boolean> };
	_extensionRunner: { hasUI(): boolean };
}

describe("AgentSession compaction wiring", () => {
	let session: AgentSession;
	let sessionManager: SessionManager;
	let tempDir: string;
	let reuseEnv: string | undefined;
	/** The assistant message that ended the seeded turns (150k tokens of context). */
	let lastReply: AssistantMessage;

	const internals = () => session as unknown as Internals;

	async function setup(overrides: Partial<Settings>, lastAssistantAt = Date.now()) {
		const agent = new Agent({ streamFn: streamSimple, initialState: { model, systemPrompt: "Test", tools: [] } });
		sessionManager = SessionManager.inMemory();
		const settingsManager = SettingsManager.create(tempDir, tempDir);
		settingsManager.applyOverrides({
			compaction: { reserveTokens: RESERVE, keepRecentTokens: 20_000 },
			...overrides,
		});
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
			sessionManager.appendMessage(user(`${i} ${BIG}`));
			lastReply = reply(`answer ${i}`, i === 2 ? 150_000 : 10, lastAssistantAt);
			sessionManager.appendMessage(lastReply);
		}
		sync();
		return agent;
	}

	const sync = () => {
		session.agent.state.messages = sessionManager.buildSessionContext().messages;
	};

	/** One more exchange whose usage is `tokens`, then the end-of-turn compaction check on it. */
	async function endTurnAt(tokens: number) {
		sessionManager.appendMessage(user("next"));
		const last = reply("more", tokens);
		sessionManager.appendMessage(last);
		sync();
		return internals()._checkCompaction(last);
	}

	const compactionEntry = () => sessionManager.getBranch().find((entry) => entry.type === "compaction");
	const flush = () => vi.waitFor(() => expect(internals()._precompute.state.kind).toBe("ready"));

	beforeEach(() => {
		tempDir = join(tmpdir(), `nycode-wiring-compaction-${Date.now()}-${Math.random()}`);
		mkdirSync(tempDir, { recursive: true });
		reuseEnv = process.env.NYCODE_COMPACT_CACHE_REUSE;
		// These cases pin the textual summary; the cache-reuse cases below turn it on themselves.
		process.env.NYCODE_COMPACT_CACHE_REUSE = "0";
		expect(getPromptCacheTtlMs(model, undefined)).toBeGreaterThan(0);
	});

	afterEach(() => {
		session?.dispose();
		if (reuseEnv === undefined) delete process.env.NYCODE_COMPACT_CACHE_REUSE;
		else process.env.NYCODE_COMPACT_CACHE_REUSE = reuseEnv;
		if (existsSync(tempDir)) rmSync(tempDir, { recursive: true });
	});

	describe("compactPrecompute (finding 06)", () => {
		const on = { experimental: { compactPrecompute: true } };

		it("summarizes ahead over the session's prefix and applies it without a second request", async () => {
			await setup(on);
			const { calls, streamFn } = scriptedStream(() => reply("## Goal\nheld"));
			session.agent.streamFunction = streamFn;

			await internals()._checkCompaction(lastReply);
			await flush();
			expect(calls).toHaveLength(1);
			expect(JSON.stringify(calls[0].context.messages.at(-1))).toContain("do not call any tool");
			expect(calls[0].options?.sessionId).toBe(session.agent.sessionId);
			expect(compactionEntry()).toBeUndefined();

			await endTurnAt(155_000);
			expect(calls).toHaveLength(1);
			expect(compactionEntry()).toMatchObject({ summary: expect.stringContaining("## Goal\nheld") });
		});

		it("drops a summary whose tail grew past the budget and summarizes again", async () => {
			await setup(on);
			const { calls, streamFn } = scriptedStream((call) => reply(call === 1 ? "## Goal\nheld" : "## Goal\nfresh"));
			session.agent.streamFunction = streamFn;
			await internals()._checkCompaction(lastReply);
			await flush();

			await endTurnAt(175_000);
			expect(calls).toHaveLength(2);
			expect(compactionEntry()).toMatchObject({ summary: expect.stringContaining("## Goal\nfresh") });
		});

		it("does not start with an expired prompt cache", async () => {
			await setup(on, Date.now() - 3_600_000);
			const { calls, streamFn } = scriptedStream(() => reply("## Goal\nheld"));
			session.agent.streamFunction = streamFn;
			await internals()._checkCompaction(lastReply);
			expect(internals()._precompute.state.kind).toBe("idle");
			expect(calls).toHaveLength(0);
		});

		it("is inert when off: no request ahead, and the threshold compaction asks as before", async () => {
			await setup({});
			const { calls, streamFn } = scriptedStream(() => reply("## Goal\nasked"));
			session.agent.streamFunction = streamFn;
			await internals()._checkCompaction(lastReply);
			expect(internals()._precompute.state.kind).toBe("idle");
			expect(calls).toHaveLength(0);

			await endTurnAt(155_000);
			expect(calls).toHaveLength(1);
			expect(JSON.stringify(calls[0].context.messages)).toContain("<conversation>");
		});

		it("drops the held summary when a manual compaction rewrites the context", async () => {
			await setup(on);
			const { calls, streamFn } = scriptedStream((call) => reply(call === 1 ? "## Goal\nheld" : "## Goal\nmanual"));
			session.agent.streamFunction = streamFn;
			await internals()._checkCompaction(lastReply);
			await flush();

			await session.compact("focus");
			expect(internals()._precompute.state.kind).toBe("idle");
			expect(compactionEntry()).toMatchObject({ summary: expect.stringContaining("## Goal\nmanual") });
			expect(calls).toHaveLength(2);
		});

		it("lets the idle compaction apply the held summary", async () => {
			await setup(on);
			const { calls, streamFn } = scriptedStream(() => reply("## Goal\nheld"));
			session.agent.streamFunction = streamFn;
			await internals()._checkCompaction(lastReply);
			await flush();
			vi.spyOn(internals()._extensionRunner, "hasUI").mockReturnValue(true);

			expect(await internals()._idleCompaction.checkAndRunNow()).toBe(true);
			expect(calls).toHaveLength(1);
			expect(compactionEntry()).toMatchObject({ summary: expect.stringContaining("## Goal\nheld") });
		});
	});

	// Context-economy audit F-09: a failed cache-reuse summary fell back to the textual one without a trace, and
	// what the failed attempt cost was nowhere.
	describe("cache-reuse summary fallback", () => {
		it("records why the reuse was not used and counts the tokens of the failed attempt", async () => {
			await setup({});
			process.env.NYCODE_COMPACT_CACHE_REUSE = "1";
			const toolCall = {
				...reply("", 150_000),
				content: [{ type: "toolCall" as const, id: "t1", name: "bash", arguments: { command: "ls" } }],
			};
			const { calls, streamFn } = scriptedStream((call) => (call === 1 ? toolCall : reply("## Goal\ntext", 9_000)));
			session.agent.streamFunction = streamFn;

			await session.compact();

			expect(calls).toHaveLength(2);
			const entry = compactionEntry();
			expect(entry).toMatchObject({
				summary: expect.stringContaining("## Goal\ntext"),
				details: { cacheReuseFallback: expect.stringContaining("call a tool") },
				usage: { input: 159_000, totalTokens: 159_000 },
			});
		});

		it("fails without a textual retry when the provider stays down", async () => {
			await setup({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 0 } });
			delete process.env.NYCODE_COMPACT_CACHE_REUSE; // the default
			const down = { ...reply("", 0), stopReason: "error" as const, errorMessage: "terminated" };
			const { calls, streamFn } = scriptedStream(() => down);
			session.agent.streamFunction = streamFn;

			await expect(session.compact()).rejects.toThrow("terminated");
			expect(calls).toHaveLength(2); // the cache-reuse request and its one retry; a textual fallback would add two
			expect(JSON.stringify(calls.map((call) => call.context.messages))).not.toContain("<conversation>");
			expect(compactionEntry()).toBeUndefined();
		});

		it("leaves the details alone when the reuse works", async () => {
			await setup({});
			process.env.NYCODE_COMPACT_CACHE_REUSE = "1";
			const { calls, streamFn } = scriptedStream(() => reply("## Goal\nreused", 150_000));
			session.agent.streamFunction = streamFn;

			await session.compact();

			expect(calls).toHaveLength(1);
			expect(compactionEntry()).toMatchObject({ usage: { input: 150_000 } });
			expect(JSON.stringify(compactionEntry())).not.toContain("cacheReuseFallback");
		});
	});

	describe("active goal after compaction (finding 08a)", () => {
		const attachment = () =>
			sessionManager
				.getBranch()
				.find((entry) => entry.type === "custom_message" && entry.customType === POST_COMPACT_CUSTOM_TYPE);

		it("restores the goal in the post-compaction attachment", async () => {
			await setup({});
			sessionManager.appendCustomEntry("goal", { state: "active", condition: "ship the parser rewrite" });
			session.agent.streamFunction = scriptedStream(() => reply("## Goal\nsummary")).streamFn;
			await session.compact();
			expect(JSON.stringify(attachment())).toContain("ship the parser rewrite");
		});

		it("leaves a finished goal out", async () => {
			await setup({});
			sessionManager.appendCustomEntry("goal", { state: "active", condition: "ship the parser rewrite" });
			sessionManager.appendCustomEntry("goal", { state: "cleared", condition: "ship the parser rewrite" });
			session.agent.streamFunction = scriptedStream(() => reply("## Goal\nsummary")).streamFn;
			await session.compact();
			expect(JSON.stringify(attachment() ?? {})).not.toContain("ship the parser rewrite");
		});
	});
});
