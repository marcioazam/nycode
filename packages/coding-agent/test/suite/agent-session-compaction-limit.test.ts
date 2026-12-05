import { type AssistantMessage, createAssistantMessageEventStream, fauxAssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setSessionCompactAt } from "../../src/core/compaction/triggers/session-limit.ts";
import { createHarness, type Harness } from "./harness.ts";

type SessionInternals = {
	_checkCompaction: (assistantMessage: AssistantMessage) => Promise<boolean>;
	_runAutoCompaction: (reason: "overflow" | "threshold", willRetry: boolean) => Promise<boolean>;
	_compactBeforeNextAssistantResponse: (context: { messages: unknown[] }) => Promise<unknown>;
};

function assistantWithPrompt(harness: Harness, promptTokens: number): AssistantMessage {
	const model = harness.getModel();
	return {
		role: "assistant",
		content: [{ type: "text", text: "response" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: promptTokens,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: promptTokens,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

// Context-economy audit F-08: `compaction.maxContextTokens` only applied once the session settled, so a
// single long run on a large-window model grew until the model window was nearly full.
describe("compaction limit inside a run", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		setSessionCompactAt(undefined);
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function harnessWith(contextWindow: number, limit: number) {
		vi.stubEnv("NYCODE_COMPACT_AT", String(limit));
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow, maxTokens: 20 }],
			settings: { compaction: { enabled: true, reserveTokens: 10 } },
		});
		harnesses.push(harness);
		const internals = harness.session as unknown as SessionInternals;
		const compact = vi.spyOn(internals, "_runAutoCompaction").mockResolvedValue(false);
		return { harness, internals, compact };
	}

	it("compacts after a response once the context passes the limit, far below the model window", async () => {
		const { harness, internals, compact } = await harnessWith(1000, 300);
		await internals._checkCompaction(assistantWithPrompt(harness, 400));
		expect(compact).toHaveBeenCalledWith("threshold", false, 310);
	});

	it("does not compact below the limit", async () => {
		const { harness, internals, compact } = await harnessWith(1000, 300);
		await internals._checkCompaction(assistantWithPrompt(harness, 299));
		expect(compact).not.toHaveBeenCalled();
	});

	it("keeps the window threshold when the limit is above the model window", async () => {
		const { harness, internals, compact } = await harnessWith(250, 300);
		await internals._checkCompaction(assistantWithPrompt(harness, 239));
		expect(compact).not.toHaveBeenCalled();
		await internals._checkCompaction(assistantWithPrompt(harness, 245));
		expect(compact).toHaveBeenCalledWith("threshold", false);
	});

	it("compacts before the next request once the stored context passes the limit", async () => {
		const { harness, internals, compact } = await harnessWith(1000, 300);
		harness.session.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "x".repeat(1600) }],
			timestamp: Date.now(),
		});
		await internals._compactBeforeNextAssistantResponse({ messages: [] });
		expect(compact).toHaveBeenCalledWith("threshold", false, 310);
	});

	it("follows the session limit set by /contexto", async () => {
		const { harness, internals, compact } = await harnessWith(1000, 300);
		setSessionCompactAt(600);
		await internals._checkCompaction(assistantWithPrompt(harness, 400));
		expect(compact).not.toHaveBeenCalled();
		await internals._checkCompaction(assistantWithPrompt(harness, 601));
		expect(compact).toHaveBeenCalledWith("threshold", false, 610);
	});

	it("reports the limit as the auto-compaction threshold", async () => {
		const { harness } = await harnessWith(1000, 300);
		expect(harness.session.getContextUsageBreakdown()?.autoCompactThreshold).toBe(300);
	});

	// A limit below what a compaction keeps would otherwise pay for a summary on every turn of the run.
	it("stops applying a limit the compaction cannot reach, until the context is measured below it", async () => {
		vi.stubEnv("NYCODE_COMPACT_AT", "300");
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 1000, maxTokens: 20 }],
			settings: { compaction: { enabled: true, reserveTokens: 10, keepRecentTokens: 1 } },
		});
		harnesses.push(harness);
		const now = Date.now();
		harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "message to compact" }],
			timestamp: now - 1000,
		});
		harness.sessionManager.appendMessage({
			...assistantWithPrompt(harness, 100),
			content: [{ type: "text", text: "assistant response to compact" }],
			timestamp: now - 500,
		});
		harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;
		// The summary alone (500 tokens) is larger than the limit.
		harness.session.agent.streamFunction = (model) => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({
					type: "done",
					reason: "stop",
					message: {
						...fauxAssistantMessage("s".repeat(2000)),
						api: model.api,
						provider: model.provider,
						model: model.id,
					},
				});
			});
			return stream;
		};
		const internals = harness.session as unknown as SessionInternals;
		const compact = vi.spyOn(internals, "_runAutoCompaction");

		await internals._runAutoCompaction("threshold", false);
		expect(harness.sessionManager.getEntries().filter((entry) => entry.type === "compaction")).toHaveLength(1);
		compact.mockClear();
		compact.mockResolvedValue(false);

		// Over the limit on every turn after the compaction: no second summary.
		await internals._checkCompaction(assistantWithPrompt(harness, 600));
		await internals._checkCompaction(assistantWithPrompt(harness, 700));
		expect(compact).not.toHaveBeenCalled();
		expect(harness.session.getContextUsageBreakdown()?.autoCompactThreshold).toBe(990);
		// The window threshold still holds.
		await internals._checkCompaction(assistantWithPrompt(harness, 995));
		expect(compact).toHaveBeenCalledTimes(1);
		// Once the context is measured below the limit, the limit applies again.
		await internals._checkCompaction(assistantWithPrompt(harness, 200));
		await internals._checkCompaction(assistantWithPrompt(harness, 400));
		expect(compact).toHaveBeenCalledTimes(2);
	});
});
