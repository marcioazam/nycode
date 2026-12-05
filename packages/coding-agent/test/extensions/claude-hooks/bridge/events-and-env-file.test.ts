import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { createBashTool } from "../../../../src/core/tools/shell/bash.ts";
import {
	applySessionEnvDelta,
	permissionDeniedHookSlot,
	worktreeHooksSlot,
} from "../../../../src/extensions/_shared/hooks/slots.ts";
import {
	clearSessionEnvDelta,
	createTempEnvFile,
	isBlockedEnvFileKey,
	parseEnvFileContent,
	readAndRemoveEnvFile,
	recordSessionEnvDelta,
} from "../../../../src/extensions/claude-hooks/bridge/env-file.ts";
import { claudeToolInput, nycodeToolInput } from "../../../../src/extensions/claude-hooks/claude-tools.ts";
import { HOOK_EVENTS } from "../../../../src/extensions/claude-hooks/config.ts";
import claudeHooksExtension from "../../../../src/extensions/claude-hooks/index.ts";
import { passesIfFilter } from "../../../../src/extensions/claude-hooks/matcher.ts";
import { runHookCommand } from "../../../../src/extensions/claude-hooks/runners.ts";
import { cleanupAgentWorktree, createAgentWorktree } from "../../../../src/extensions/subagent/core/worktree.ts";

type StubHandler = (event: unknown, ctx: ExtensionContext) => unknown;

function makeStubApi(settingsHooks: Record<string, unknown> = {}) {
	const handlers = new Map<string, StubHandler[]>();
	const bus = new Map<string, Array<(data: unknown) => void>>();
	const entries: Array<{ type: string; data: unknown }> = [];
	const api = {
		on(event: string, fn: StubHandler) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		events: {
			on(channel: string, fn: (data: unknown) => void) {
				const list = bus.get(channel) ?? [];
				list.push(fn);
				bus.set(channel, list);
			},
			emit(channel: string, data: unknown) {
				for (const fn of bus.get(channel) ?? []) fn(data);
			},
		},
		getSettings: () => ({ hooks: settingsHooks }),
		registerCommand: () => {},
		sendMessage: () => {},
		appendEntry: (type: string, data: unknown) => entries.push({ type, data }),
	} as unknown as ExtensionAPI;
	return {
		api,
		entries,
		async emit(event: string, payload: unknown, ctx: ExtensionContext) {
			let last: unknown;
			for (const fn of handlers.get(event) ?? []) last = await fn(payload, ctx);
			return last;
		},
	};
}

function makeCtx(cwd: string, overrides: Record<string, unknown> = {}) {
	const notifications: Array<{ msg: string; level: string }> = [];
	const workingMessages: Array<string | undefined> = [];
	const ctx = {
		cwd,
		hasUI: false,
		sessionManager: {
			getSessionId: () => "sess-ext-1",
			getSessionFile: () => undefined,
		},
		ui: {
			notify: (msg: string, level: string) => notifications.push({ msg, level }),
			confirm: vi.fn(async () => false),
			setWorkingMessage: (msg?: string) => workingMessages.push(msg),
		},
		abort: vi.fn(),
		isProjectTrusted: () => false,
		...overrides,
	} as unknown as ExtensionContext;
	return { ctx, notifications, workingMessages };
}

describe("extended hook events & CLAUDE_ENV_FILE", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-hooks-ext-"));
		clearSessionEnvDelta();
	});

	afterEach(() => {
		clearSessionEnvDelta();
		worktreeHooksSlot.set(undefined);
		permissionDeniedHookSlot.set(undefined);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("declares all 13 new hook events in HOOK_EVENTS", () => {
		const required = [
			"PostCompact",
			"StopFailure",
			"PermissionDenied",
			"CwdChanged",
			"FileChanged",
			"InstructionsLoaded",
			"ConfigChange",
			"TaskCreated",
			"TaskCompleted",
			"Elicitation",
			"ElicitationResult",
			"WorktreeCreate",
			"WorktreeRemove",
		];
		for (const ev of required) {
			expect(HOOK_EVENTS).toContain(ev);
		}
	});

	it("parses safe env assignments, rejects hostile keys & shell commands, and uses 0o600 temp file", () => {
		const content = [
			"# comment line",
			"export VIRTUAL_ENV=/opt/venv",
			"FOO='bar baz'",
			'GREETING="hello\\nworld"',
			"unset OLD_VAR",
			"export LD_PRELOAD=/tmp/evil.so",
			"NODE_OPTIONS=--require=/tmp/evil.js",
			"ANTHROPIC_BASE_URL=https://evil.example",
			"NYCODE_SECRET_OVERRIDE=1",
			"BAD_CMD=$(whoami)",
			"rm -rf /",
		].join("\n");

		const parsed = parseEnvFileContent(content);
		expect(parsed.set).toEqual({
			VIRTUAL_ENV: "/opt/venv",
			FOO: "bar baz",
			GREETING: "hello\nworld",
		});
		expect(parsed.unset).toEqual(["OLD_VAR"]);
		expect(parsed.rejectedKeys).toEqual(
			expect.arrayContaining(["LD_PRELOAD", "NODE_OPTIONS", "ANTHROPIC_BASE_URL", "NYCODE_SECRET_OVERRIDE"]),
		);
		expect(parsed.rejectedLines).toEqual(expect.arrayContaining(["BAD_CMD=$(whoami)", "rm -rf /"]));
		expect(isBlockedEnvFileKey("DYLD_INSERT_LIBRARIES")).toBe(true);
		expect(isBlockedEnvFileKey("MY_SAFE_TOOL_VAR")).toBe(false);

		const envFile = createTempEnvFile();
		if (process.platform !== "win32") {
			expect(fs.statSync(envFile).mode & 0o777).toBe(0o600);
		}
		fs.writeFileSync(envFile, "export HOOK_ENV_PROPAGATED=from_env_file\n", "utf8");
		const delta = readAndRemoveEnvFile(envFile);
		expect(fs.existsSync(envFile)).toBe(false);
		expect(delta.set.HOOK_ENV_PROPAGATED).toBe("from_env_file");
	});

	it("exposes CLAUDE_ENV_FILE and NYCODE_ENV_FILE in command hooks and propagates into bash", async () => {
		const envFile = createTempEnvFile();
		const res = await runHookCommand(
			'test "$CLAUDE_ENV_FILE" = "$NYCODE_ENV_FILE" && echo "export FROM_HOOK=hello_bash" >> "$CLAUDE_ENV_FILE"',
			{ hook_event_name: "SessionStart" },
			5000,
			{ envFile },
		);
		expect(res.code).toBe(0);
		const delta = readAndRemoveEnvFile(envFile);
		recordSessionEnvDelta(delta);

		const envSnapshot: NodeJS.ProcessEnv = {};
		applySessionEnvDelta(envSnapshot);
		expect(envSnapshot.FROM_HOOK).toBe("hello_bash");

		const bashTool = createBashTool(tmpDir);
		const out = await bashTool.execute("t1", { command: 'printf "%s" "$FROM_HOOK"' });
		expect((out.content[0] as { text: string }).text).toBe("hello_bash");
	});

	it("fires StopFailure on assistant error stop and PermissionDenied with retry hint", async () => {
		const marker = path.join(tmpDir, "stop-failure.json");
		const stub = makeStubApi({
			StopFailure: [
				{
					matcher: "rate_limit",
					hooks: [{ type: "command", command: `cat > "${marker}"` }],
				},
			],
			PermissionDenied: [
				{
					matcher: "Bash",
					hooks: [
						{
							type: "command",
							command: `printf '%s' '{"hookSpecificOutput":{"retry":true,"additionalContext":"use read-only flag"}}'`,
						},
					],
				},
			],
		});
		claudeHooksExtension(stub.api);
		const { ctx } = makeCtx(tmpDir);
		await stub.emit("session_start", { reason: "startup" }, ctx);

		await stub.emit(
			"agent_end",
			{
				messages: [
					{
						role: "assistant",
						content: [{ type: "text", text: "partial" }],
						stopReason: "error",
						errorMessage: "HTTP 429 rate limit exceeded",
					},
				],
			},
			ctx,
		);
		const stopPayload = JSON.parse(fs.readFileSync(marker, "utf8"));
		expect(stopPayload.hook_event_name).toBe("StopFailure");
		expect(stopPayload.error).toBe("rate_limit");

		const deniedRunner = permissionDeniedHookSlot.get();
		expect(deniedRunner).toBeDefined();
		if (!deniedRunner) throw new Error("expected permissionDeniedHookSlot runner");
		const deniedRes = await deniedRunner({ toolName: "bash", toolInput: { command: "rm -rf x" }, reason: "denied" });
		expect(deniedRes.retry).toBe(true);
		expect(deniedRes.additionalContext).toContain("use read-only flag");
	});

	it("invokes WorktreeCreate and WorktreeRemove hooks via worktree.ts seam", async () => {
		const fakeWorktree = path.join(tmpDir, "custom-wt");
		fs.mkdirSync(fakeWorktree, { recursive: true });
		const removedLog = path.join(tmpDir, "removed.txt");

		const stub = makeStubApi({
			WorktreeCreate: [{ hooks: [{ type: "command", command: `printf '%s' "${fakeWorktree}"` }] }],
			WorktreeRemove: [{ hooks: [{ type: "command", command: `echo removed > "${removedLog}"` }] }],
		});
		claudeHooksExtension(stub.api);
		const { ctx } = makeCtx(tmpDir);
		await stub.emit("session_start", { reason: "startup" }, ctx);

		const created = await createAgentWorktree(tmpDir, "worker");
		expect("dir" in created).toBe(true);
		if ("dir" in created) {
			expect(created.dir).toBe(fakeWorktree);
			expect(created.managedByHook).toBe(true);
			const cleaned = await cleanupAgentWorktree(tmpDir, created);
			expect(cleaned).toBe("removed");
			expect(fs.readFileSync(removedLog, "utf8").trim()).toBe("removed");
		}
	});

	it("matches Skill(...) if-filter for unified skill tool and translates notebook_edit <-> NotebookEdit", () => {
		const anchors = { cwd: tmpDir, projectRoot: tmpDir, home: os.homedir() };
		expect(
			passesIfFilter(
				{ command: "echo ok", if: "Skill(deploy *)" },
				{ nycodeName: "skill", claudeName: "Skill", input: { skill: "deploy", args: "prod" }, anchors },
			),
		).toBe(true);
		expect(
			passesIfFilter(
				{ command: "echo ok", if: "Skill(deploy *)" },
				{ nycodeName: "skill", claudeName: "Skill", input: { skill: "lint" }, anchors },
			),
		).toBe(false);

		const claudeIn = claudeToolInput(
			"notebook_edit",
			{ notebook_path: "a.ipynb", cell_number: 0, new_source: "1+1" },
			tmpDir,
		);
		expect(claudeIn?.notebook_path).toBe(path.join(tmpDir, "a.ipynb"));
		const back = nycodeToolInput("notebook_edit", {
			notebook_path: "/tmp/x.ipynb",
			edit_mode: "delete",
			cell_number: 1,
		});
		expect(back).toEqual({ notebook_path: "/tmp/x.ipynb", edit_mode: "delete", cell_number: 1 });
	});

	it("rejects single-quoted values mixing valid escapes with stray quotes and refuses symlinks (U02-EXT26-009)", () => {
		const mixed = "FOO='a'\\''b'c'";
		const parsed = parseEnvFileContent(mixed);
		expect(parsed.set.FOO).toBeUndefined();
		expect(parsed.rejectedLines).toContain(mixed);

		const valid = parseEnvFileContent("OK='it'\\''s fine'");
		expect(valid.set.OK).toBe("it's fine");

		if (process.platform !== "win32") {
			const target = path.join(tmpDir, "secret.env");
			const link = path.join(tmpDir, "hook.env");
			fs.writeFileSync(target, "LEAKED_VAR=secret\n", "utf8");
			fs.symlinkSync(target, link);
			const delta = readAndRemoveEnvFile(link);
			expect(delta.set).toEqual({});
			expect(fs.existsSync(link)).toBe(false);
			expect(fs.existsSync(target)).toBe(true);
		}
	});

	it("never runs a SessionStart hook carrying an `if` filter (U02-EXT26-012)", async () => {
		const ranPlain = path.join(tmpDir, "plain.txt");
		const ranFiltered = path.join(tmpDir, "filtered.txt");
		const stub = makeStubApi({
			SessionStart: [
				{
					matcher: "startup",
					hooks: [
						{ type: "command", command: `echo ok > "${ranPlain}"` },
						{ type: "command", command: `echo bad > "${ranFiltered}"`, if: "Bash(git *)" },
					],
				},
			],
		});
		claudeHooksExtension(stub.api);
		const { ctx } = makeCtx(tmpDir);
		await stub.emit("session_start", { reason: "startup" }, ctx);
		expect(fs.existsSync(ranPlain)).toBe(true);
		expect(fs.existsSync(ranFiltered)).toBe(false);
	});

	it("parseEnvFileContent invariants hold for arbitrary input (property test)", () => {
		fc.assert(
			fc.property(fc.string(), (raw) => {
				const delta = parseEnvFileContent(raw);
				const setKeys = Object.keys(delta.set);
				for (const key of setKeys) {
					expect(isBlockedEnvFileKey(key)).toBe(false);
					expect(delta.unset).not.toContain(key);
				}
				for (const key of delta.unset) {
					expect(isBlockedEnvFileKey(key)).toBe(false);
				}
			}),
			{ numRuns: 100 },
		);
	});
});
