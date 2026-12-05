// Audit finding 8: a read covered by a later read of the same file is replaced by a notice.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall, type ToolResultMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	findSupersededReads,
	READ_SUPERSEDE_IDLE_MS,
	SUPERSEDED_NOTICE,
	shouldPruneReads,
} from "../../../src/core/compaction/pruning/read-supersede-and-shake.ts";
import { createHarness } from "../harness.ts";

afterEach(() => vi.unstubAllEnvs());

function readResult(path: string, startLine: number, endLine: number, text = "x".repeat(400)): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `${path}:${startLine}-${endLine}:${Math.random()}`,
		toolName: "read",
		content: [{ type: "text", text }],
		details: { range: { absolutePath: path, startLine, endLine, totalLines: 100 } },
		isError: false,
		timestamp: 0,
	};
}

describe("findSupersededReads", () => {
	it("marks earlier reads fully covered by a later read of the same file", () => {
		const older = readResult("/a", 1, 100);
		const partial = readResult("/a", 10, 20);
		const latest = readResult("/a", 1, 100);
		expect(findSupersededReads([older, partial, latest])).toEqual([partial, older]);
	});

	it("keeps reads of other files, uncovered ranges and error results", () => {
		const wide = readResult("/a", 1, 50);
		const narrowLater = readResult("/a", 1, 10);
		const other = readResult("/b", 1, 100);
		const failed = { ...readResult("/a", 1, 5), isError: true };
		expect(findSupersededReads([wide, other, failed, narrowLater])).toEqual([]);
	});

	it("does not prune twice", () => {
		const notice = readResult("/a", 1, 100, SUPERSEDED_NOTICE);
		expect(findSupersededReads([notice, readResult("/a", 1, 100)])).toEqual([]);
	});
});

describe("shouldPruneReads", () => {
	const assistant = (timestamp: number) => ({ ...fauxAssistantMessage("ok"), timestamp }) as AgentMessage;

	it("prunes once the message cache has expired", () => {
		const old = readResult("/a", 1, 100, "x".repeat(10));
		const messages = [old, assistant(0), readResult("/a", 1, 100, "y".repeat(100_000))];
		expect(shouldPruneReads(messages, [old], READ_SUPERSEDE_IDLE_MS)).toBe(true);
		expect(shouldPruneReads(messages, [old], READ_SUPERSEDE_IDLE_MS - 1)).toBe(false);
	});

	it("prunes in a warm cache only when the saving outweighs the suffix rewrite", () => {
		const big = readResult("/a", 1, 100, "x".repeat(40_000));
		const messages = [big, assistant(1000), readResult("/b", 1, 1, "y".repeat(400))];
		expect(shouldPruneReads(messages, [big], 1000)).toBe(true);
		expect(shouldPruneReads(messages, [], 1000)).toBe(false);
	});
});

describe("session wiring (NYCODE_READ_SUPERSEDE=1)", () => {
	it("replaces the older read before the next prompt and keeps the latest one", async () => {
		vi.stubEnv("NYCODE_READ_SUPERSEDE", "1");
		const harness = await createHarness();
		harness.allowPrefixBreak("read supersede replaces the older read result on purpose");
		try {
			writeFileSync(join(harness.tempDir, "f.txt"), "line one\nline two\n");
			const old = Date.now() - 2 * READ_SUPERSEDE_IDLE_MS;
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: "f.txt" }, { id: "r1" }), {
					stopReason: "toolUse",
					timestamp: old,
				}),
				fauxAssistantMessage("first", { timestamp: old }),
				fauxAssistantMessage(fauxToolCall("read", { path: "f.txt" }, { id: "r2" }), {
					stopReason: "toolUse",
					timestamp: old,
				}),
				fauxAssistantMessage("second", { timestamp: old }),
				fauxAssistantMessage("third"),
			]);
			await harness.session.prompt("read it");
			await harness.session.prompt("read it again");
			await harness.session.prompt("thanks");
			const reads = harness.session.agent.state.messages.filter(
				(m): m is ToolResultMessage => m.role === "toolResult",
			);
			expect(reads.map((m) => m.toolCallId)).toEqual(["r1", "r2"]);
			expect(reads[0].content).toEqual([{ type: "text", text: SUPERSEDED_NOTICE }]);
			expect(JSON.stringify(reads[1].content)).toContain("line one");
		} finally {
			harness.cleanup();
		}
	});
});
