import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ToolResultMessage } from "@nycode/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager, type SessionMessageEntry } from "../../../../src/core/session/session-manager.ts";

function makeAssistant(text: string, timestamp: number): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-6",
		usage: {
			input: 100,
			output: 50,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 150,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

function makeLargeToolResult(toolCallId: string, body: string, timestamp: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "read",
		content: [{ type: "text", text: body }],
		isError: false,
		timestamp,
	};
}

describe("SessionManager cold payload eviction, byte-offset rehydration, and discovery bounds", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-reaping-test-"));
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("does not evict payloads for in-memory or unflushed sessions", () => {
		const inMem = SessionManager.inMemory(tempDir);
		inMem.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		const bigId = inMem.appendMessage(makeLargeToolResult("tc1", "A".repeat(80_000), 2));
		const keptId = inMem.appendMessage({ role: "user", content: "next", timestamp: 3 });
		inMem.appendCompaction("summary", keptId, 50_000);
		expect(inMem.evictColdPayloads()).toBe(0);
		expect((inMem.getEntry(bigId) as SessionMessageEntry).message).toBeDefined();

		const persisted = SessionManager.create(tempDir, tempDir);
		persisted.appendThinkingLevelChange("medium");
		expect(persisted.evictColdPayloads(1)).toBe(0);
	});

	it("evicts cold pre-compaction and context_edit payloads without rewriting disk JSONL and rehydrates on demand", () => {
		const sessionDir = join(tempDir, "sessions");
		mkdirSync(sessionDir, { recursive: true });
		const sm = SessionManager.create(tempDir, sessionDir);

		const multiBytePrefix = "café-日本語-payload:";
		const preCompactBigText = `${multiBytePrefix}${"X".repeat(70_000)}`;
		const editedBigText = `edited-target-αβγ:${"Y".repeat(70_000)}`;
		const activeBigText = `active-kept:${"Z".repeat(70_000)}`;

		sm.appendMessage({ role: "user", content: "turn 1", timestamp: 1 });
		const preCompactBigId = sm.appendMessage(makeLargeToolResult("tc_old", preCompactBigText, 2));
		const smallColdId = sm.appendMessage(makeLargeToolResult("tc_small", "tiny", 3));

		const firstKeptId = sm.appendMessage({ role: "user", content: "turn 2", timestamp: 4 });
		const editedTargetId = sm.appendMessage(makeLargeToolResult("tc_edit", editedBigText, 5));
		const activeKeptId = sm.appendMessage(makeLargeToolResult("tc_active", activeBigText, 6));
		sm.appendMessage(makeAssistant("done", 7));
		sm.appendCompaction("## Summary\nOld work", firstKeptId, 40_000);
		sm.appendContextEdit(editedTargetId, { content: "[cleared]" });

		const sessionFile = sm.getSessionFile()!;
		const diskBefore = readFileSync(sessionFile, "utf8");

		// Should evict preCompactBigId (before firstKeptId) and editedTargetId (targeted by context_edit),
		// skipping smallColdId (< 65_536 bytes) and activeKeptId (still live in projection).
		const evictedCount = sm.evictColdPayloads();
		expect(evictedCount).toBe(2);

		// Calling again evicts nothing more.
		expect(sm.evictColdPayloads()).toBe(0);

		// Disk JSONL is strictly untouched (append-only invariant).
		expect(readFileSync(sessionFile, "utf8")).toBe(diskBefore);

		// Projection works without rehydrating evicted cold entries, and activeKeptId stays intact.
		const projection = sm.buildSessionProjection();
		const projectedActive = projection.messages.find(
			(m) => m.role === "toolResult" && m.toolCallId === "tc_active",
		) as ToolResultMessage | undefined;
		expect(projectedActive?.content[0]).toEqual({ type: "text", text: activeBigText });
		const projectedEdited = projection.messages.find((m) => m.role === "toolResult" && m.toolCallId === "tc_edit") as
			| ToolResultMessage
			| undefined;
		expect(projectedEdited?.content[0]).toEqual({ type: "text", text: "[cleared]" });

		// Explicit rehydration restores the exact multi-byte UTF-8 payload from disk.
		const rehydratedPre = sm.rehydrateEntry(preCompactBigId) as SessionMessageEntry | undefined;
		expect(rehydratedPre?.type).toBe("message");
		expect((rehydratedPre?.message as ToolResultMessage).content[0]).toEqual({
			type: "text",
			text: preCompactBigText,
		});

		// Auto-rehydration via getEntry(), getBranch(), getEntries(), and getTree().
		const autoEntry = sm.getEntry(editedTargetId) as SessionMessageEntry | undefined;
		expect((autoEntry?.message as ToolResultMessage).content[0]).toEqual({
			type: "text",
			text: editedBigText,
		});

		// Re-evict and verify getBranch() / getEntries() / getTree() auto-rehydrate cleanly.
		expect(sm.evictColdPayloads()).toBe(2);
		const branchEntry = sm.getBranch().find((e) => e.id === preCompactBigId) as SessionMessageEntry | undefined;
		expect((branchEntry?.message as ToolResultMessage).content[0]).toEqual({
			type: "text",
			text: preCompactBigText,
		});

		expect(sm.evictColdPayloads()).toBe(2);
		const allEntry = sm.getEntries().find((e) => e.id === editedTargetId) as SessionMessageEntry | undefined;
		expect((allEntry?.message as ToolResultMessage).content[0]).toEqual({
			type: "text",
			text: editedBigText,
		});

		expect(sm.evictColdPayloads()).toBe(2);
		const tree = sm.getTree();
		expect(tree.length).toBeGreaterThan(0);
		// Re-evicting after getTree() finds both entries eligible again because getTree() rehydrated them.
		expect(sm.evictColdPayloads()).toBe(2);

		// Small cold entry and active kept entry were never evicted.
		const activeEntry = sm.getEntry(activeKeptId) as SessionMessageEntry;
		expect((activeEntry.message as ToolResultMessage).content[0]).toEqual({ type: "text", text: activeBigText });
		const smallEntry = sm.getEntry(smallColdId) as SessionMessageEntry;
		expect((smallEntry.message as ToolResultMessage).content[0]).toEqual({ type: "text", text: "tiny" });
	});

	it("tracks exact byte offsets when reopening a session file from disk", () => {
		const sessionDir = join(tempDir, "reopen-sessions");
		mkdirSync(sessionDir, { recursive: true });
		const writer = SessionManager.create(tempDir, sessionDir);

		const bigPayload = `reopen-éçü-漢字:${"Q".repeat(72_000)}`;
		writer.appendMessage({ role: "user", content: "initial", timestamp: 1 });
		const coldId = writer.appendMessage(makeLargeToolResult("tc_reopen", bigPayload, 2));
		const keptId = writer.appendMessage({ role: "user", content: "kept", timestamp: 3 });
		writer.appendCompaction("summary", keptId, 30_000);

		const sessionFile = writer.getSessionFile()!;
		const reopened = SessionManager.open(sessionFile, sessionDir);

		expect(reopened.evictColdPayloads()).toBe(1);
		const rehydrated = reopened.getEntry(coldId) as SessionMessageEntry | undefined;
		expect((rehydrated?.message as ToolResultMessage).content[0]).toEqual({
			type: "text",
			text: bigPayload,
		});
	});

	it("caps buildSessionInfo allMessagesText at 32,768 UTF-8 bytes without breaking multi-byte characters", async () => {
		const sessionDir = join(tempDir, "list-sessions");
		mkdirSync(sessionDir, { recursive: true });
		const sm = SessionManager.create(tempDir, sessionDir);

		sm.appendMessage({ role: "user", content: "first prompt hello", timestamp: 1000 });
		// Append multi-byte UTF-8 messages totaling well over 32 KB.
		const chunk = "áéíóú漢字".repeat(2_000); // ~26 KB UTF-8 per message
		sm.appendMessage(makeAssistant(chunk, 2000));
		sm.appendMessage({ role: "user", content: chunk, timestamp: 3000 });
		sm.appendMessage(makeAssistant(chunk, 4000));

		const sessions = await SessionManager.list(tempDir, sessionDir);
		expect(sessions).toHaveLength(1);
		const info = sessions[0]!;
		expect(info.firstMessage).toBe("first prompt hello");
		expect(info.messageCount).toBe(4);
		const byteLen = Buffer.byteLength(info.allMessagesText, "utf8");
		expect(byteLen).toBeLessThanOrEqual(32_768);
		expect(byteLen).toBeGreaterThan(20_000);
		// Ensure no U+FFFD replacement character from split UTF-8 sequences.
		expect(info.allMessagesText.includes("\uFFFD")).toBe(false);
	});

	it("discovers many sessions cleanly with bounded concurrency via listAll", async () => {
		const sessionDir = join(tempDir, "many-sessions");
		mkdirSync(sessionDir, { recursive: true });
		for (let i = 0; i < 24; i++) {
			const file = join(sessionDir, `2026-11-29_session-${String(i).padStart(2, "0")}.jsonl`);
			const header = JSON.stringify({
				type: "session",
				version: 3,
				id: `sess-${i}`,
				timestamp: new Date(1_700_000_000_000 + i * 1000).toISOString(),
				cwd: tempDir,
			});
			const msg = JSON.stringify({
				type: "message",
				id: `m-${i}`,
				parentId: null,
				timestamp: new Date(1_700_000_000_000 + i * 1000).toISOString(),
				message: { role: "user", content: `message ${i}`, timestamp: 1_700_000_000_000 + i * 1000 },
			});
			writeFileSync(file, `${header}\n${msg}\n`, "utf8");
		}

		const listed = await SessionManager.listAll(sessionDir);
		expect(listed).toHaveLength(24);
	});
});
