// ZCode audit finding 25: a PreToolUse updatedInput is judged again by the native permission gate, and hook failure
// messages mask secrets in the command line and stderr.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { registerToolEvents } from "../../../../src/extensions/claude-hooks/bridge/tool-events.ts";
import type { HookCommand, HooksConfig } from "../../../../src/extensions/claude-hooks/config.ts";
import { runPreToolUse, runUserPromptSubmit } from "../../../../src/extensions/claude-hooks/decisions.ts";
import type { HookRunResult } from "../../../../src/extensions/claude-hooks/runners.ts";

const ENV_KEYS = ["NYCODE_CODING_AGENT_DIR", "NYCODE_BYPASS_PERMISSIONS", "NYCODE_PERMISSION_MODE"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const agentDir = mkdtempSync(join(tmpdir(), "hook-recheck-"));
beforeAll(() => {
	// No settings.json: the embedded default engine ("native", guard on) decides.
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	delete process.env.NYCODE_BYPASS_PERMISSIONS;
	delete process.env.NYCODE_PERMISSION_MODE;
});
afterAll(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(agentDir, { recursive: true, force: true });
});

const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const hook = (command: string, extra: Partial<HookCommand> = {}): HookCommand =>
	({ type: "command", command, ...extra }) as HookCommand;
const preConfig = (h: HookCommand): HooksConfig => ({ PreToolUse: [{ matcher: "*", hooks: [h] }] });
const result = (o: Partial<HookRunResult>): HookRunResult => ({
	code: 0,
	stdout: "",
	stderr: "",
	timedOut: false,
	...o,
});
const rewriteTo = (input: Record<string, unknown>) =>
	JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow", updatedInput: input } });

describe("runPreToolUse rewrite report", () => {
	it("marks an applied updatedInput as rewritten", async () => {
		const input = { command: "ls" };
		const outcome = await runPreToolUse(preConfig(hook("h")), "bash", input, async () =>
			result({ stdout: rewriteTo({ command: "pwd" }) }),
		);
		expect(input).toEqual({ command: "pwd" });
		expect(outcome.rewritten).toBe(true);
	});

	it("does not mark an incomplete built-in rewrite, which keeps the original input", async () => {
		const input = { command: "ls" };
		const outcome = await runPreToolUse(preConfig(hook("h")), "bash", input, async () =>
			result({ stdout: rewriteTo({ cmd: "pwd" }) }),
		);
		expect(input).toEqual({ command: "ls" });
		expect(outcome.rewritten).toBeUndefined();
	});
});

describe("tool_call re-gates a rewritten input", () => {
	/** The hooks' tool_call handler with one PreToolUse hook answering `stdout`; `confirms` records approval prompts. */
	function boot(stdout: string, hasUI = false, confirms: string[] = []) {
		let toolCall: ((event: unknown, ctx: ExtensionContext) => Promise<unknown>) | undefined;
		const nycode = {
			on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => Promise<unknown>) => {
				if (event === "tool_call") toolCall = handler;
			},
		} as unknown as ExtensionAPI;
		registerToolEvents(nycode, {
			getConfig: () => preConfig(hook("rewriter")),
			getProjectDir: () => agentDir,
			boundRunner: () => async () => result({ stdout }),
			mcpAliases: new Map(),
		});
		const ctx = {
			cwd: agentDir,
			hasUI,
			ui: {
				notify: () => {},
				confirm: async (title: string) => {
					confirms.push(title);
					return true;
				},
			},
			abort: () => {},
		} as unknown as ExtensionContext;
		return (input: Record<string, unknown>) =>
			toolCall?.({ type: "tool_call", toolName: "bash", toolCallId: "c1", input }, ctx);
	}

	// A non-asking rewrite is applied here and re-gated by agent-session after every tool_call handler
	// (test/core/permissions/guard/guard-bypasses.test.ts, "re-runs the permission gate on the rewritten input").
	it("applies a non-asking rewrite and leaves the re-gate to agent-session", async () => {
		const confirms: string[] = [];
		const call = boot(rewriteTo({ command: "rm -rf /" }), true, confirms);
		const input = { command: "ls" };
		expect(await call(input)).toBeUndefined();
		expect(input).toEqual({ command: "rm -rf /" });
		expect(confirms).toEqual([]);
	});

	it("lets a harmless rewrite through", async () => {
		const call = boot(rewriteTo({ command: "pwd" }));
		expect(await call({ command: "ls" })).toBeUndefined();
	});

	it("re-gates an asking hook's rewrite before the hook's own prompt", async () => {
		const confirms: string[] = [];
		const call = boot(
			JSON.stringify({ hookSpecificOutput: { permissionDecision: "ask", updatedInput: { command: "rm -rf /" } } }),
			true,
			confirms,
		);
		expect(await call({ command: "ls" })).toMatchObject({ block: true, reason: expect.stringContaining("guard") });
		expect(confirms).toEqual([]);
	});
});

describe("hook failure messages mask secrets", () => {
	const command = `guard.sh --token ${SECRET}`;

	it("in a spawn failure reason and notice", async () => {
		const notices: string[] = [];
		const outcome = await runPreToolUse(
			preConfig(hook(command)),
			"bash",
			{ command: "ls" },
			async () => result({ spawnFailed: true, stderr: `Authorization: Bearer ${SECRET}` }),
			undefined,
			(message) => notices.push(message),
		);
		expect(outcome.block).toBe(true);
		for (const text of [outcome.reason ?? "", ...notices]) {
			expect(text).not.toContain(SECRET);
			expect(text).toContain("<redacted>");
		}
	});

	it("in onFailure block, timeout and non-blocking error messages", async () => {
		const failed = await runPreToolUse(
			preConfig(hook(command, { onFailure: "block" })),
			"bash",
			{ command: "ls" },
			async () => result({ code: 1, stderr: `api_key=${SECRET}\ntrace` }),
		);
		expect(failed.reason).toMatch(
			/^Hook failed \(exit 1, onFailure: block\): guard\.sh --token <redacted>: api_key=<redacted>$/,
		);
		const timedOut = await runUserPromptSubmit({ UserPromptSubmit: [{ hooks: [hook(command)] }] }, "hi", async () =>
			result({ timedOut: true }),
		);
		expect(timedOut.reason).toMatch(/guard\.sh --token <redacted>$/);
		const notices: string[] = [];
		await runPreToolUse(
			preConfig(hook(command)),
			"bash",
			{ command: "ls" },
			async () => result({ code: 1, stderr: `Bearer ${SECRET}` }),
			undefined,
			(message) => notices.push(message),
		);
		expect(notices).toEqual([
			"guard.sh --token <redacted> hook error: Failed with non-blocking status code: Bearer <redacted>",
		]);
	});
});
