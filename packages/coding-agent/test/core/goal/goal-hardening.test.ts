import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Api,
	type AssistantMessageEventStream,
	type Context,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	fauxToolCall,
	type Model,
} from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import { runReadonlyAudit } from "../../../src/core/goal/auditor.ts";
import { turnMadeProgress } from "../../../src/core/goal/progress.ts";
import { GOAL_MESSAGE, goalExitCode, goalResultFromMessages } from "../../../src/core/goal/result.ts";
import { runVerifyCommand, trustVerifyCommand } from "../../../src/core/goal/verify.ts";

const dirs: string[] = [];
const temp = (prefix: string) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TEST_MODEL: Model<Api> = {
	id: "test-auditor",
	name: "Test Auditor",
	api: "openai-responses",
	provider: "test",
	baseUrl: "http://127.0.0.1:0",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 32_000,
	maxTokens: 4_096,
};

describe("goal auditor hardening", () => {
	// U01-RB-001
	it("denies ls and find calls targeting secret directories through the permission guard", async () => {
		const cwd = temp("goal-audit-guard-");
		const sshDir = join(homedir(), ".ssh");
		const replies = [
			fauxAssistantMessage([fauxToolCall("ls", { path: sshDir })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("find", { path: sshDir, pattern: "*" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Cannot inspect secret dirs.\n<disapproved/>"),
		];
		const toolResults: string[] = [];
		const stream = <TApi extends Api>(_model: Model<TApi>, context: Context): AssistantMessageEventStream => {
			const s = createAssistantMessageEventStream();
			const last = context.messages.at(-1);
			if (last?.role === "toolResult") toolResults.push(JSON.stringify(last.content));
			const message = replies.shift() ?? fauxAssistantMessage("done.\n<disapproved/>");
			queueMicrotask(() =>
				s.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message }),
			);
			return s;
		};

		const verdict = await runReadonlyAudit({
			model: TEST_MODEL,
			modelRegistry: { stream },
			cwd,
			condition: "check repository",
			transcript: "assistant checked files",
		});

		expect(verdict).toEqual({ ok: false, reason: "Cannot inspect secret dirs.", impossible: false });
		expect(toolResults).toHaveLength(2);
		expect(toolResults[0]).toContain("LS em área de segredos bloqueado");
		expect(toolResults[1]).toContain("Find em área de segredos bloqueado");
	});

	// U01-RB-002
	it("returns undefined immediately without streaming when the signal is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		let streamCalls = 0;
		const verdict = await runReadonlyAudit({
			model: TEST_MODEL,
			modelRegistry: {
				stream: () => {
					streamCalls += 1;
					return createAssistantMessageEventStream();
				},
			},
			cwd: temp("goal-audit-abort-"),
			condition: "x",
			transcript: "y",
			signal: controller.signal,
		});
		expect(verdict).toBeUndefined();
		expect(streamCalls).toBe(0);
	});
});

describe("goal verify hardening", () => {
	// U01-RB-003
	it("fails immediately without spawning when the signal is already aborted", async () => {
		const agentDir = temp("goal-verify-agent-");
		const cwd = temp("goal-verify-cwd-");
		const marker = join(cwd, "ran.txt");
		const cmd = `echo ran > ${JSON.stringify(marker)}`;
		trustVerifyCommand(cwd, cmd, agentDir);
		const controller = new AbortController();
		controller.abort();

		const outcome = await runVerifyCommand(cmd, cwd, { agentDir, signal: controller.signal });
		expect(outcome).toEqual({ kind: "failed", exitCode: null, timedOut: false, outputExcerpt: "" });
		expect(existsSync(marker)).toBe(false);
	});
});

describe("goal progress and result defensive parsing", () => {
	it("ignores null and primitive blocks in assistant content without throwing", () => {
		expect(
			turnMadeProgress([{ role: "assistant", content: [null, "text", 42, { type: "toolCall", name: "read" }] }]),
		).toBe(false);
		expect(turnMadeProgress([{ role: "assistant", content: [null, { type: "toolCall", name: "bash" }] }])).toBe(true);
	});

	it("ignores malformed goal details and falls back cleanly on non-numeric iteration fields", () => {
		const result = goalResultFromMessages([
			{ role: "custom", customType: GOAL_MESSAGE, details: null },
			{ role: "custom", customType: GOAL_MESSAGE, details: { kind: "set" } },
			{ role: "custom", customType: GOAL_MESSAGE, details: { kind: "not_met", turn: "bad" } },
			{ role: "custom", customType: GOAL_MESSAGE, details: { kind: "failed", cause: "budget", summary: "bad" } },
		]);
		expect(result).toEqual({ state: "budget", iterations: 0 });
		expect(result ? goalExitCode(result) : -1).toBe(6);
	});
});
