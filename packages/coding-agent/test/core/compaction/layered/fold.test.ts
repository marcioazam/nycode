// Audit finding 12 (B-10), experimental.layeredCompaction: the tier-1 fold. Below the global threshold the oldest whole
// turns become one summary block through context edits; the first user message and the recent turns stay raw.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@nycode/agent-core";
import { type AssistantMessage, fauxAssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FOLD_KEEP_RECENT_TOKENS,
	FOLD_MARKER,
	FOLD_MIN_TOKENS,
	foldBlockText,
	planFold,
} from "../../../../src/core/compaction/layered/fold.ts";
import type { ProjectedSessionEntry, SessionEntry } from "../../../../src/core/session/session-manager.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { createHarness, type Harness } from "../../../suite/harness.ts";

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const entry = (role: "user" | "assistant", text: string): ProjectedSessionEntry => {
	n++;
	const message =
		role === "user"
			? ({ role, content: [{ type: "text", text }], timestamp: n } as AgentMessage)
			: ({ ...fauxAssistantMessage(text), timestamp: n } as AgentMessage);
	return { sourceEntry: { type: "message", id: `e${n}`, message } as unknown as SessionEntry, messages: [message] };
};
// One token per character keeps the arithmetic readable.
const estimate = (message: AgentMessage): number => JSON.stringify("content" in message ? message.content : "").length;

/** Turn 0, then `turns` turns of `size` tokens each (user + assistant). */
function history(turns: number, size: number): ProjectedSessionEntry[] {
	const out = [entry("user", "first task"), entry("assistant", "ok")];
	for (let i = 0; i < turns; i++)
		out.push(entry("user", "u".repeat(size / 2)), entry("assistant", "a".repeat(size / 2)));
	return out;
}

describe("planFold", () => {
	it("skips below 60% of the threshold and hands over to the global compaction at it", () => {
		const entries = history(10, 5_000);
		expect(planFold({ entries, contextTokens: 50, thresholdTokens: 100, estimate })).toEqual({
			kind: "skip",
			reason: "below_growth_threshold",
		});
		expect(planFold({ entries, contextTokens: 100, thresholdTokens: 100, estimate })).toEqual({
			kind: "escalate_global_compaction",
			reason: "context_pressure",
		});
	});

	it("folds whole old turns, keeping the first turn and the recent ones", () => {
		const entries = history(12, 5_000);
		const plan = planFold({ entries, contextTokens: 70, thresholdTokens: 100, estimate });
		expect(plan.kind).toBe("fold");
		if (plan.kind !== "fold") return;
		const ids = new Set(plan.entryIds);
		expect(ids.has(entries[0]?.sourceEntry.id ?? "")).toBe(false); // first task
		expect(ids.has(entries.at(-1)?.sourceEntry.id ?? "")).toBe(false); // most recent turn
		expect(plan.entryIds.length % 2).toBe(0); // user + assistant pairs: no turn split
		expect(plan.estimatedTokens).toBeGreaterThanOrEqual(FOLD_MIN_TOKENS);
		const kept = entries.filter((e) => !ids.has(e.sourceEntry.id)).slice(2);
		expect(kept.reduce((sum, e) => sum + e.messages.reduce((s, m) => s + estimate(m), 0), 0)).toBeGreaterThanOrEqual(
			FOLD_KEEP_RECENT_TOKENS,
		);
	});

	it("leaves a context with too little to fold, and never folds a fold block again", () => {
		expect(planFold({ entries: history(3, 5_000), contextTokens: 70, thresholdTokens: 100, estimate })).toEqual({
			kind: "skip",
			reason: "protected_window",
		});
		const folded = history(12, 5_000);
		const block = entry("user", foldBlockText("b1", "summary"));
		const [firstFolded, secondFolded] = folded;
		if (!firstFolded || !secondFolded) throw new Error("expected folded entries");
		const withBlock = [firstFolded, secondFolded, block, ...folded.slice(20)];
		const plan = planFold({ entries: withBlock, contextTokens: 70, thresholdTokens: 100, estimate });
		expect(plan.kind === "fold" ? plan.entryIds.includes(block.sourceEntry.id) : false).toBe(false);
		expect(foldBlockText(undefined, "s")).toContain("were not archived");
		expect(foldBlockText("b9", "s").startsWith(FOLD_MARKER)).toBe(true);
	});
});

describe("tier-1 fold in a session", () => {
	it("replaces old turns with one block before the threshold and archives them", async () => {
		vi.stubEnv("NYCODE_EXP_LAYERED_COMPACTION", "1");
		const dir = mkdtempSync(join(tmpdir(), "fold-"));
		dirs.push(dir);
		const sessionManager = SessionManager.create(dir, dir);
		const harness = await createHarness({ sessionManager });
		harnesses.push(harness);
		harness.allowPrefixBreak("the tier-1 fold replaces old turns with one block");
		const model = harness.getModel();
		// Threshold 60k tokens (window minus reserve), and about 45k tokens (180k chars) of history: past 60% of it.
		harness.settingsManager.applyOverrides({ compaction: { reserveTokens: model.contextWindow - 60_000 } });
		// The context size comes from the last reply's usage, as in a real session.
		const assistant = (text: string, contextTokens = 2): AssistantMessage => ({
			...fauxAssistantMessage(text),
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: contextTokens,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: contextTokens + 1,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		});
		sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "first task" }], timestamp: 1 });
		sessionManager.appendMessage(assistant("ok"));
		for (let i = 0; i < 18; i++) {
			sessionManager.appendMessage({
				role: "user",
				content: [{ type: "text", text: `turn ${i} ${"q".repeat(5000)}` }],
				timestamp: i + 2,
			});
			sessionManager.appendMessage(assistant(`answer ${i} ${"r".repeat(5000)}`, i === 17 ? 45_000 : 2));
		}
		harness.session.agent.state.messages = sessionManager.buildSessionContext().messages;
		harness.setResponses([fauxAssistantMessage("FOLD SUMMARY of early turns"), fauxAssistantMessage("final")]);
		await harness.session.prompt("next");
		const edits = sessionManager.getEntries().filter((e) => e.type === "context_edit");
		expect(edits.length).toBeGreaterThan(2);
		const projected = JSON.stringify(sessionManager.buildSessionProjection().messages);
		expect(projected).toContain(FOLD_MARKER);
		expect(projected).toContain("FOLD SUMMARY of early turns");
		expect(projected).toContain("first task");
		expect(projected).toContain("turn 17");
		expect(projected).not.toContain("turn 0 ");
		expect(projected).toMatch(/archived as block b/);
	});
});
