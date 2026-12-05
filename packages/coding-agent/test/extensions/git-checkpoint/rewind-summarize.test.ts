import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage } from "@nycode/ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { prepareCompactionUpTo } from "../../../src/core/compaction/compaction.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { setCompactUpToHandler } from "../../../src/extensions/_shared/seams/rewind-files.ts";
import * as ckpt from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import gitCheckpointExtension from "../../../src/extensions/git-checkpoint/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "rewind-summarize-test-"));
const AGENT = join(tmp, "agent");
process.env[ENV_AGENT_DIR] = AGENT;
mkdirSync(AGENT);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => setCompactUpToHandler(undefined));

const SUMMARIZE_TO_HERE =
	ckpt.RESTORE_CHOICES.find((c) => c.mode === "summarize_to_here")?.label ??
	assert.fail("missing summarize_to_here choice");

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

async function setupExtension(opts: { checkpointEntryId: string; branch?: ReturnType<SessionManager["getBranch"]> }) {
	const handlers = new Map<string, (...args: never[]) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const runRewind = async (c: unknown) => {
		const cmd = commands.get("rewind");
		if (!cmd) throw new Error("rewind command not registered");
		await cmd.handler("", c);
	};
	const gitCalls: string[][] = [];
	const nycode = {
		on: (name: string, fn: (...args: never[]) => unknown) => handlers.set(name, fn),
		registerCommand: (name: string, cmd: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(name, cmd),
		appendEntry: () => {},
		exec: async (_cmd: string, args: string[]) => {
			gitCalls.push(args);
			return { code: 0, stdout: "", stderr: "", killed: false, truncated: false };
		},
	};
	gitCheckpointExtension(nycode as unknown as ExtensionAPI);

	const checkpoint: ckpt.Checkpoint = {
		entryId: opts.checkpointEntryId,
		ref: "refs/nycode/checkpoints/2",
		prompt: "second prompt",
		createdAt: "2026-01-01T00:00:00Z",
	};
	const notes: string[] = [];
	const answers: Array<string | undefined> = [];
	let inputResponse: string | undefined = "";
	let navigated = 0;

	const ctx = {
		cwd: tmp,
		hasUI: true,
		ui: {
			select: async (title: string, options: string[]) => {
				if (title === "Voltar para:") return options[0];
				return answers.shift();
			},
			input: async () => inputResponse,
			notify: (msg: string) => notes.push(msg),
			setEditorText: () => {},
		},
		sessionManager: {
			getSessionFile: () => join(tmp, "s.jsonl"),
			getEntries: () => [{ type: "custom", customType: ckpt.CUSTOM_TYPE, data: checkpoint }],
			getBranch: () => opts.branch ?? [],
		},
		navigateTree: async () => {
			navigated += 1;
			return { cancelled: false };
		},
		compact: undefined as ((options: unknown) => void) | undefined,
		compactUpTo: undefined as ((id: string, instructions?: string) => Promise<unknown>) | undefined,
	};

	await (handlers.get("session_start") as (e: unknown, c: unknown) => Promise<void>)({ reason: "startup" }, ctx);
	notes.length = 0;

	return {
		ctx,
		commands,
		runRewind,
		notes,
		answers,
		setInput: (value: string | undefined) => {
			inputResponse = value;
		},
		getNavigated: () => navigated,
		getCheckouts: () => gitCalls.filter((a) => a.includes("checkout")).length,
	};
}

describe("/rewind summarize_to_here", () => {
	it("invokes ctx.compactUpTo without touching code or moving tree leaf", async () => {
		const sm = SessionManager.inMemory();
		sm.appendMessage({ role: "user", content: "first prompt", timestamp: 1 });
		sm.appendMessage(makeAssistant("first reply", 2));
		const u2 = sm.appendMessage({ role: "user", content: "second prompt", timestamp: 3 });
		sm.appendMessage(makeAssistant("second reply", 4));

		const s = await setupExtension({ checkpointEntryId: u2, branch: sm.getBranch() });
		const calls: Array<{ entryId: string; instructions?: string }> = [];
		s.ctx.compactUpTo = async (entryId, instructions) => {
			calls.push({ entryId, ...(instructions !== undefined ? { instructions } : {}) });
		};
		s.answers.push(SUMMARIZE_TO_HERE);
		s.setInput("keep API contracts");

		await s.runRewind(s.ctx);

		expect(calls).toEqual([{ entryId: u2, instructions: "keep API contracts" }]);
		expect(s.getCheckouts()).toBe(0);
		expect(s.getNavigated()).toBe(0);
		expect(s.notes.some((n) => n.includes("Resumiu até"))).toBe(true);
	});

	it("supports registered compactUpToHandler seam and ctx.compact fallback", async () => {
		const sm = SessionManager.inMemory();
		sm.appendMessage({ role: "user", content: "p1", timestamp: 1 });
		sm.appendMessage(makeAssistant("r1", 2));
		const u2 = sm.appendMessage({ role: "user", content: "p2", timestamp: 3 });

		const seamCalls: string[] = [];
		setCompactUpToHandler(async (entryId) => {
			seamCalls.push(entryId);
		});
		const s1 = await setupExtension({ checkpointEntryId: u2, branch: sm.getBranch() });
		s1.answers.push(SUMMARIZE_TO_HERE);
		await s1.runRewind(s1.ctx);
		expect(seamCalls).toEqual([u2]);

		setCompactUpToHandler(undefined);
		const compactCalls: Array<{ firstKeptEntryId?: string; customInstructions?: string }> = [];
		const s2 = await setupExtension({ checkpointEntryId: u2, branch: sm.getBranch() });
		s2.ctx.compact = (options) => {
			const opts = options as { firstKeptEntryId?: string; customInstructions?: string; onComplete?: () => void };
			compactCalls.push({
				...(opts.firstKeptEntryId !== undefined ? { firstKeptEntryId: opts.firstKeptEntryId } : {}),
				...(opts.customInstructions !== undefined ? { customInstructions: opts.customInstructions } : {}),
			});
			opts.onComplete?.();
		};
		s2.answers.push(SUMMARIZE_TO_HERE);
		s2.setInput("focus on tests");
		await s2.runRewind(s2.ctx);
		expect(compactCalls).toEqual([{ firstKeptEntryId: u2, customInstructions: "focus on tests" }]);
	});

	it("aborts cleanly when nothing precedes checkpoint or user cancels optional instructions", async () => {
		const sm = SessionManager.inMemory();
		const u1 = sm.appendMessage({ role: "user", content: "only prompt", timestamp: 1 });
		sm.appendMessage(makeAssistant("only reply", 2));

		let invoked = 0;
		const s = await setupExtension({ checkpointEntryId: u1, branch: sm.getBranch() });
		s.ctx.compactUpTo = async () => {
			invoked += 1;
		};
		s.answers.push(SUMMARIZE_TO_HERE);
		await s.runRewind(s.ctx);
		expect(invoked).toBe(0);
		expect(s.notes).toContain("Nada antes deste ponto para resumir");

		const sCancel = await setupExtension({ checkpointEntryId: u1, branch: sm.getBranch() });
		sCancel.ctx.compactUpTo = async () => {
			invoked += 1;
		};
		sCancel.answers.push(SUMMARIZE_TO_HERE);
		sCancel.setInput(undefined);
		await sCancel.runRewind(sCancel.ctx);
		expect(invoked).toBe(0);
	});

	it("preserves checkpoint and subsequent turns in SessionManager context after appendCompaction", () => {
		const sm = SessionManager.inMemory();
		sm.appendMessage({ role: "user", content: "old turn 1", timestamp: 1 });
		sm.appendMessage(makeAssistant("old reply 1", 2));
		const u2 = sm.appendMessage({ role: "user", content: "kept turn 2", timestamp: 3 });
		sm.appendMessage(makeAssistant("kept reply 2", 4));
		sm.appendMessage({ role: "user", content: "kept turn 3", timestamp: 5 });

		const prep = prepareCompactionUpTo(sm.getBranch(), u2);
		if (!prep) throw new Error("expected compaction preparation");
		sm.appendCompaction("## Summary\nOld turn 1 summarized.", prep.firstKeptEntryId, prep.tokensBefore);

		const ctx = sm.buildSessionContext();
		expect(ctx.messages[0]?.role).toBe("compactionSummary");
		const texts = ctx.messages.map((m) => ("content" in m ? JSON.stringify(m.content) : ""));
		expect(texts.some((t) => t.includes("old turn 1"))).toBe(false);
		expect(texts.some((t) => t.includes("kept turn 2"))).toBe(true);
		expect(texts.some((t) => t.includes("kept reply 2"))).toBe(true);
		expect(texts.some((t) => t.includes("kept turn 3"))).toBe(true);
	});
});
