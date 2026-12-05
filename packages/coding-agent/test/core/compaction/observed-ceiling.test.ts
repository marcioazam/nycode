import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
	effectiveContextWindow,
	getObservedCeiling,
	OBSERVED_CEILING_ENTRY,
	planObservedCeiling,
} from "../../../src/core/compaction/observed-ceiling.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { createHarness, getAssistantTexts, type Harness } from "../../suite/harness.ts";

// About 120k tokens by the 4-chars-per-token estimate.
const BIG_PROMPT = "x".repeat(480_000);
const bigReadTool: AgentTool = {
	name: "read",
	label: "read",
	description: "read",
	parameters: Type.Object({}),
	execute: async () => ({ content: [{ type: "text", text: BIG_PROMPT }], details: {} }),
};
const OVERFLOW = "prompt is too long: 120000 tokens > 100000 maximum";

describe("observed context ceiling (K12 item 1)", () => {
	const harnesses: Harness[] = [];
	const dirs: string[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	async function open(sessionManager: SessionManager, contextWindow = 200_000): Promise<Harness> {
		const harness = await createHarness({
			sessionManager,
			// Named like the built-in so the central cap for extension tools leaves its big result alone.
			tools: [bigReadTool],
			models: [{ id: "faux-1", contextWindow, maxTokens: 4096 }],
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 16_384 } },
			extensionFactories: [
				(nycode) => {
					nycode.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		// Compaction after an overflow rewrites the history on purpose, so the next request leaves the cached prefix.
		harness.allowPrefixBreak("compaction after an observed-ceiling overflow rewrites the prefix on purpose", 2);
		harnesses.push(harness);
		return harness;
	}

	/** One run whose second request follows a ~120k-token tool result; returns request and compaction order. */
	async function runWithBigToolResult(harness: Harness, reply: string): Promise<string[]> {
		const timeline: string[] = [];
		harness.session.subscribe((event) => {
			if (event.type === "compaction_start") timeline.push(`compaction:${event.reason}`);
		});
		harness.appendResponses([
			() => {
				timeline.push("request");
				return fauxAssistantMessage([fauxToolCall("read", {})], {
					stopReason: "toolUse",
					timestamp: Date.now() + 10_000,
				});
			},
			() => {
				timeline.push("request");
				return fauxAssistantMessage(reply, { timestamp: Date.now() + 10_000 });
			},
		]);
		await harness.session.prompt("go");
		return timeline;
	}

	it("learns the ceiling from an overflow below the declared window, compacts before the next send, and survives a reopen", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-ceiling-"));
		dirs.push(dir);
		const harness = await open(SessionManager.create(dir, dir));
		harness.setResponses([
			() =>
				fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW, timestamp: Date.now() + 10_000 }),
		]);
		harness.appendResponses([() => fauxAssistantMessage("first ok", { timestamp: Date.now() + 10_000 })]);
		await harness.session.prompt(BIG_PROMPT);
		expect(getAssistantTexts(harness).at(-1)).toBe("first ok");

		const ceilings = harness.sessionManager
			.getEntries()
			.filter((entry) => entry.type === "custom" && entry.customType === OBSERVED_CEILING_ENTRY);
		expect(ceilings).toHaveLength(1);
		const firstCeiling = ceilings[0];
		if (firstCeiling?.type !== "custom") throw new Error("expected custom ceiling entry");
		const data = firstCeiling.data as { provider: string; modelId: string; tokens: number };
		expect(data.modelId).toBe("faux-1");
		expect(data.tokens).toBeGreaterThan(100_000);
		expect(data.tokens).toBeLessThan(130_000);

		// A later request of the same size compacts before it is sent.
		const second = await runWithBigToolResult(harness, "second ok");
		expect(second.slice(0, 3)).toEqual(["request", "compaction:threshold", "request"]);
		expect(getAssistantTexts(harness).at(-1)).toBe("second ok");

		// Reopening the session restores the ceiling.
		const file = harness.sessionManager.getSessionFile();
		expect(file).toBeTruthy();
		if (!file) throw new Error("expected session file");
		const reopened = await open(SessionManager.open(file));
		const third = await runWithBigToolResult(reopened, "third ok");
		expect(third.slice(0, 3)).toEqual(["request", "compaction:threshold", "request"]);
	});

	it("records no ceiling when the rejected request was already at or above the declared window", async () => {
		const harness = await open(SessionManager.inMemory(), 50_000);
		harness.setResponses([
			() =>
				fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW, timestamp: Date.now() + 10_000 }),
		]);
		harness.appendResponses([() => fauxAssistantMessage("recovered", { timestamp: Date.now() + 10_000 })]);
		await harness.session.prompt(BIG_PROMPT);

		expect(getAssistantTexts(harness).at(-1)).toBe("recovered");
		const ceilings = harness.sessionManager
			.getEntries()
			.filter((entry) => entry.type === "custom" && entry.customType === OBSERVED_CEILING_ENTRY);
		expect(ceilings).toHaveLength(0);
	});

	it("keeps the lower observation and ignores a higher or non-informative one", () => {
		const model = { provider: "p", id: "m", contextWindow: 200_000 };
		const manager = SessionManager.inMemory();
		const record = (tokens: number) => {
			const data = planObservedCeiling(manager.getBranch(), model, tokens);
			if (data) manager.appendCustomEntry(OBSERVED_CEILING_ENTRY, data);
		};
		record(250_000);
		record(0);
		expect(planObservedCeiling(manager.getBranch(), model, 0.5)).toBeUndefined();
		expect(getObservedCeiling(manager.getBranch(), "p", "m")).toBeUndefined();
		record(150_000);
		record(170_000);
		expect(getObservedCeiling(manager.getBranch(), "p", "m")).toBe(150_000);
		record(120_000);
		expect(effectiveContextWindow(manager.getBranch(), model)).toBe(120_000);
		expect(effectiveContextWindow(manager.getBranch(), { ...model, id: "other" })).toBe(200_000);
	});
});
