// Achado 06 (A-02): one resume for a child whose last turn was an empty provider or compaction abort, and a private
// TMPDIR per child, swept only when its owner is proven gone.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	abortRecoveryInput,
	type PlannedMessage,
	planAbortRecovery,
} from "../../../../src/core/subagent/abort-recovery.ts";
import {
	createScratch,
	enterScratch,
	ownerAlive,
	processStartToken,
	sweepScratch,
} from "../../../../src/core/subagent/scratch.ts";
import { type RespawnInput, shouldRespawn } from "../../../../src/extensions/subagent/respawn/index.ts";

const aborted = (content: unknown[]): PlannedMessage & { stopReason: string } => ({
	role: "assistant",
	stopReason: "aborted",
	content,
});

describe("planAbortRecovery", () => {
	const base = { hasOpenToolCalls: false, hasAssistantText: false, recoveryAttempts: 0 };

	it("resumes an empty abort once", () => {
		expect(planAbortRecovery(base).kind).toBe("recover");
		expect(planAbortRecovery({ ...base, recoveryAttempts: 1 })).toEqual({
			kind: "skip",
			reason: "already resumed once",
		});
	});

	it.each([
		[{ hasOpenToolCalls: true }, "tool calls still open"],
		[{ hasAssistantText: true }, "the turn already has an answer"],
	])("skips %j", (change, reason) => {
		expect(planAbortRecovery({ ...base, ...change })).toEqual({ kind: "skip", reason });
	});

	it("reads open tool calls and text from the messages", () => {
		const call = aborted([{ type: "toolCall", id: "1" }]);
		expect(abortRecoveryInput([call], call, 0).hasOpenToolCalls).toBe(true);
		const answered = [call, { role: "toolResult", content: [] }];
		expect(abortRecoveryInput(answered, call, 0).hasOpenToolCalls).toBe(false);
		const text = aborted([{ type: "text", text: "partial" }]);
		expect(abortRecoveryInput([text], text, 0).hasAssistantText).toBe(true);
		const blank = aborted([{ type: "text", text: "  " }, { type: "thinking" }]);
		expect(abortRecoveryInput([blank], blank, 2)).toEqual({
			hasOpenToolCalls: false,
			hasAssistantText: false,
			recoveryAttempts: 2,
		});
		expect(abortRecoveryInput([{ role: "assistant" }], { role: "assistant" }, 0).hasAssistantText).toBe(false);
	});
});

describe("shouldRespawn on an aborted last turn", () => {
	const input = (messages: RespawnInput["messages"], extra: Partial<RespawnInput> = {}): RespawnInput => ({
		wasAborted: false,
		attempts: 0,
		exitCode: 0,
		messages,
		env: {},
		...extra,
	});

	it("resumes an empty abort and claims the lane budget", () => {
		let claimed = 0;
		const claimBudget = (): undefined => {
			claimed++;
		};
		const why = shouldRespawn(input([aborted([])], { claimBudget }));
		expect(why).toBe("aborted turn with no output (provider stream or compaction)");
		expect(claimed).toBe(1);
	});

	it("keeps the stop when the budget is spent, after a respawn, or with an answer", () => {
		expect(shouldRespawn(input([aborted([])], { claimBudget: () => "spent" }))).toBeUndefined();
		expect(shouldRespawn(input([aborted([])], { attempts: 1 }))).toBeUndefined();
		expect(shouldRespawn(input([aborted([{ type: "text", text: "done" }])]))).toBeUndefined();
	});

	it("never resumes a cancel from the parent", () => {
		expect(shouldRespawn(input([aborted([])], { wasAborted: true }))).toBeUndefined();
	});
});

describe("scratch TMPDIR", () => {
	const roots: string[] = [];
	const freshBase = (): string => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-scratch-test-"));
		roots.push(dir);
		return dir;
	};
	afterAll(() => {
		for (const dir of roots) rmSync(dir, { recursive: true, force: true });
	});

	it("makes a 0700 directory with its owner's manifest", () => {
		const lease = createScratch(freshBase(), process.pid);
		expect(statSync(lease.dir).mode & 0o777).toBe(0o700);
		const manifest = JSON.parse(readFileSync(join(lease.dir, "manifest.json"), "utf8"));
		expect(manifest).toEqual({ pid: process.pid, processStartToken: lease.processStartToken });
		expect(lease.processStartToken).not.toBe("");
	});

	it("sweeps a dead owner's directory and keeps live, own and unprovable ones", () => {
		const base = freshBase();
		const dead = createScratch(base, 111);
		const live = createScratch(base, 222);
		const own = createScratch(base, process.pid);
		const noManifest = join(base, "nycode-scratch", "333-abcd");
		mkdirSync(noManifest);
		const broken = join(base, "nycode-scratch", "444-abcd");
		mkdirSync(broken);
		writeFileSync(join(broken, "manifest.json"), "{not json");
		const removed = sweepScratch(base, (pid) => pid !== 111);
		expect(removed).toEqual([dead.dir]);
		for (const kept of [live.dir, own.dir, noManifest, broken]) expect(existsSync(kept)).toBe(true);
		expect(sweepScratch(join(base, "missing"))).toEqual([]);
	});

	it("proves a pid gone (ESRCH) or reused (another start token), and assumes alive otherwise", () => {
		const exited = spawnSync(process.execPath, ["-e", "0"]).pid;
		expect(ownerAlive(exited, "any")).toBe(false);
		expect(ownerAlive(process.pid, processStartToken(process.pid) ?? "")).toBe(true);
		expect(ownerAlive(process.pid, "another-boot:1")).toBe(false);
		expect(ownerAlive(process.pid, "")).toBe(true);
		expect(processStartToken(exited)).toBeUndefined();
	});

	it("gives a child its scratch TMPDIR under one base and leaves the main session alone", () => {
		const base = freshBase();
		expect(enterScratch({ TMPDIR: base })).toBeUndefined();
		expect(enterScratch({ NYCODE_SUBAGENT: "1", NYCODE_SUBAGENT_SCRATCH: "0" })).toBeUndefined();
		const env: Record<string, string | undefined> = { NYCODE_SUBAGENT: "1", NYCODE_SCRATCH_BASE: base };
		const lease = enterScratch(env);
		expect(lease?.dir.startsWith(join(base, "nycode-scratch"))).toBe(true);
		expect(env.TMPDIR).toBe(lease?.dir);
		expect(env.NYCODE_SCRATCH_BASE).toBe(base);
	});
});
