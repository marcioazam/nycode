import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { IMAGE_OFFLOAD_STUB } from "../../../src/core/agent-session/turn/turn-guards.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { createHarness, getAssistantTexts, type Harness } from "../harness.ts";

// Eval-gated features wired into AgentSession (docs/audits/dsh-vs-nycode/backlog.md, class B). Each case runs with
// the feature on and checks the default (off) path keeps the old behavior.
describe("AgentSession experimental features", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	const start = async (experimental: Record<string, boolean>, extra: Parameters<typeof createHarness>[0] = {}) => {
		const harness = await createHarness({
			...extra,
			settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 }, experimental, ...extra.settings },
		});
		harnesses.push(harness);
		return harness;
	};

	it("retries an empty response at most twice (Achado 11)", async () => {
		const on = await start({ emptyResponseRetry: true });
		on.setResponses([fauxAssistantMessage(""), fauxAssistantMessage("answer")]);
		await on.session.prompt("q");
		expect(on.faux.state.callCount).toBe(2);
		expect(getAssistantTexts(on).at(-1)).toBe("answer");

		const capped = await start({ emptyResponseRetry: true });
		capped.setResponses([
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage(""),
			fauxAssistantMessage("x"),
		]);
		await capped.session.prompt("q");
		expect(capped.faux.state.callCount).toBe(3);

		const off = await start({});
		off.setResponses([fauxAssistantMessage(""), fauxAssistantMessage("unused")]);
		await off.session.prompt("q");
		expect(off.faux.state.callCount).toBe(1);
	});

	it("notes the 3rd identical tool call in its result (Achado 11)", async () => {
		const echo: AgentTool = {
			name: "echo",
			label: "echo",
			description: "echo",
			parameters: Type.Object({ v: Type.String() }),
			execute: async () => ({ content: [{ type: "text", text: "same" }], details: {} }),
		};
		const harness = await start({ loopGuard: true }, { tools: [echo], initialActiveToolNames: ["echo"] });
		const call = () => fauxAssistantMessage([fauxToolCall("echo", { v: "a" })], { stopReason: "toolUse" });
		harness.setResponses([call(), call(), call(), fauxAssistantMessage("done")]);
		await harness.session.prompt("loop");
		const results = harness.session.messages.filter((message) => message.role === "toolResult");
		const texts = results.map((message) =>
			message.role === "toolResult"
				? message.content.map((block) => (block.type === "text" ? block.text : "")).join("")
				: "",
		);
		expect(texts[0]).toBe("same");
		expect(texts[2]).toMatch(/3th consecutive identical echo call/);
	});

	it("drops older images once on a context overflow instead of compacting (Achado 09)", async () => {
		const sessionManager = SessionManager.inMemory();
		const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
		sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "first" }, image], timestamp: 1 });
		sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "second" }, image], timestamp: 2 });
		const harness = await start({ imageOffloadOnOverflow: true }, { sessionManager });
		harness.allowPrefixBreak("overflow image offload rewrites older messages");
		harness.setResponses([
			fauxAssistantMessage("", {
				stopReason: "error",
				errorMessage: "prompt is too long: 300000 tokens > 200000 maximum",
			}),
			fauxAssistantMessage("fits now"),
		]);
		await harness.session.prompt("third");
		expect(harness.faux.state.callCount).toBe(2);
		expect(getAssistantTexts(harness).at(-1)).toBe("fits now");
		const edits = sessionManager.getBranch().filter((entry) => entry.type === "context_edit");
		expect(JSON.stringify(edits)).toContain(IMAGE_OFFLOAD_STUB);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
	});

	it("reports context usage right after a compaction when anchored (Achado 32)", async () => {
		const build = () => {
			const sessionManager = SessionManager.inMemory();
			sessionManager.appendMessage({ role: "user", content: "x".repeat(4000), timestamp: 1 });
			const kept = sessionManager.appendMessage({
				role: "assistant",
				content: [{ type: "text", text: "ok" }],
				api: "faux",
				provider: "faux",
				model: "faux-1",
				usage: {
					input: 2000,
					output: 10,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2010,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: 2,
			});
			sessionManager.appendCompaction("summary", kept, 2010);
			return sessionManager;
		};
		const anchored = await start({ anchoredContextDelta: true }, { sessionManager: build() });
		expect(anchored.session.getContextUsage()?.tokens).toEqual(expect.any(Number));
		const plain = await start({}, { sessionManager: build() });
		expect(plain.session.getContextUsage()?.tokens).toBeNull();
	});
});
