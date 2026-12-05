import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBashTool, createBashToolDefinition } from "../../../../src/core/tools/shell/bash.ts";
import { classifyBashExit } from "../../../../src/core/tools/shell/bash-exit.ts";
import { createPowerShellToolDefinition } from "../../../../src/core/tools/shell/powershell.ts";
import {
	backgroundShell,
	backgroundShellAdopt,
	sendNowDetach,
} from "../../../../src/extensions/_shared/seams/background-shell.ts";
import bashMainGuardExtension from "../../../../src/extensions/bash-main-guard/index.ts";
import { sendNow } from "../../../../src/modes/interactive/send-now/index.ts";
import { killProcessTreeGraceful } from "../../../../src/process/shell.ts";

describe("Finding 29: benign exit-1, graceful SIGTERM, powershell bg/guard, adopt & send-now detach", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-bash-resilient-"));
	});

	afterEach(() => {
		backgroundShell.set(undefined);
		backgroundShellAdopt.set(undefined);
		sendNowDetach.set(undefined);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("classifies stderr-free exit code 1 accurately for benign search/diff/test vs real failures", () => {
		expect(classifyBashExit("grep foo file.txt", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: no matches found]",
		});
		expect(classifyBashExit("cat a.txt | rg missing", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: no matches found]",
		});
		expect(classifyBashExit("diff a.txt b.txt", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: differences found]",
		});
		expect(classifyBashExit("git diff --quiet", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: differences found]",
		});
		expect(classifyBashExit("test -f nope", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: condition evaluated to false]",
		});
		expect(classifyBashExit("[ -f nope ]", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: condition evaluated to false]",
		});
		expect(classifyBashExit("[[ -f nope ]]", 1, false)).toEqual({
			isError: false,
			semanticNote: "[Exit code 1: condition evaluated to false]",
		});
		expect(classifyBashExit("cd /tmp && grep nope a.txt", 1, false).isError).toBe(false);

		// Must stay isError: true
		expect(classifyBashExit("grep foo file.txt", 1, true).isError).toBe(true);
		expect(classifyBashExit("grep foo file.txt", 2, false).isError).toBe(true);
		expect(classifyBashExit("rg foo && false", 1, false).isError).toBe(true);
		expect(classifyBashExit("false && rg foo", 1, false).isError).toBe(true);
		expect(classifyBashExit("set -e; grep foo file.txt", 1, false).isError).toBe(true);
		expect(classifyBashExit("exit 1", 1, false).isError).toBe(true);
		expect(classifyBashExit("grep foo file.txt", 1, false, { NYCODE_BASH_BENIGN_EXIT1: "0" }).isError).toBe(true);
	});

	it("returns non-error result for stderr-free grep exit 1 and keeps error for generic exit 1", async () => {
		fs.writeFileSync(path.join(tmpDir, "sample.txt"), "hello world\n", "utf8");
		const bashTool = createBashTool(tmpDir);

		const noMatch = await bashTool.execute("b1", { command: "grep NONEXISTENT sample.txt" });
		expect(noMatch.isError).toBeFalsy();
		expect((noMatch.structuredContent as { exit_code: number }).exit_code).toBe(1);
		expect((noMatch.content[0] as { text: string }).text).toContain("no matches found");

		const errCmd = await bashTool.execute("b2", { command: "exit 1" });
		expect(errCmd.isError).toBe(true);

		const stderrCmd = await bashTool.execute("b3", { command: "grep NONEXISTENT does-not-exist.txt" });
		expect(stderrCmd.isError).toBe(true);
	});

	it("delivers SIGTERM grace before SIGKILL in killProcessTreeGraceful", async () => {
		if (process.platform === "win32") return;
		const lockFile = path.join(tmpDir, "test.lock");
		const readyFile = path.join(tmpDir, "ready");
		fs.writeFileSync(lockFile, "locked", "utf8");

		const child = spawn(
			process.execPath,
			[
				"-e",
				`const fs = require("node:fs");
				process.on("SIGTERM", () => {
					try { fs.unlinkSync(${JSON.stringify(lockFile)}); } catch {}
					process.exit(0);
				});
				fs.writeFileSync(${JSON.stringify(readyFile)}, "ok");
				setInterval(() => {}, 1000);`,
			],
			{ detached: true, stdio: "ignore" },
		);

		while (!fs.existsSync(readyFile)) await new Promise((r) => setTimeout(r, 15));
		const pid = child.pid;
		if (pid === undefined) throw new Error("child did not start");
		await killProcessTreeGraceful(pid, 1500);
		expect(fs.existsSync(lockFile)).toBe(false);
	});

	it("adopts timed-out foreground bash ONLY in interactive UI and never in headless -p", async () => {
		const adopted: Array<{ command: string; shell?: string | undefined }> = [];
		backgroundShellAdopt.set((input) => {
			adopted.push({ command: input.command, shell: input.shell });
			input.child.kill("SIGKILL");
			return { id: "bg-adopted-1", logPath: path.join(tmpDir, "bg.log") };
		});

		const bashTool = createBashToolDefinition(tmpDir, { backgroundOnTimeout: true });

		// Headless (-p): must NEVER adopt; must time out cleanly.
		await expect(
			bashTool.execute(
				"h1",
				{ command: "node -e 'setTimeout(() => {}, 5000)'", timeout: 0.2 },
				undefined,
				undefined,
				{
					hasUI: false,
					cwd: tmpDir,
					sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
				} as never,
			),
		).rejects.toThrow(/Command timed out/);
		expect(adopted).toHaveLength(0);

		// Interactive UI: adopts into RunRegistry seam.
		const interactiveRes = await bashTool.execute(
			"i1",
			{ command: "node -e 'setTimeout(() => {}, 5000)'", timeout: 0.2 },
			undefined,
			undefined,
			{
				hasUI: true,
				cwd: tmpDir,
				sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
			} as never,
		);
		expect(adopted).toHaveLength(1);
		expect(adopted[0]?.shell).toBe("bash");
		expect((interactiveRes.content[0] as { text: string }).text).toContain("bg-adopted-1");
	});

	it("passes shell: powershell on run_in_background and enforces bash-main-guard on powershell", async () => {
		const started: Array<{ command: string; shell?: string | undefined }> = [];
		backgroundShell.set((command, _cwd, opts) => {
			started.push({ command, shell: opts?.shell });
			return { id: "ps-1", logPath: "/tmp/ps-1.log" };
		});

		const psTool = createPowerShellToolDefinition(tmpDir);
		const res = await psTool.execute("p1", { command: "Get-Date", run_in_background: true }, undefined, undefined, {
			hasUI: true,
			cwd: tmpDir,
			sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
		} as never);
		expect(started).toEqual([{ command: "Get-Date", shell: "powershell" }]);
		expect((res.content[0] as { text: string }).text).toContain("ps-1");

		let toolCallHandler:
			| ((event: { toolName: string; input: object }, ctx: { hasUI: boolean }) => unknown)
			| undefined;
		bashMainGuardExtension(
			{
				on: (ev: string, fn: NonNullable<typeof toolCallHandler>) => {
					if (ev === "tool_call") toolCallHandler = fn;
				},
				getSettings: () => ({}),
			} as never,
			{},
		);
		const psInput: { command: string; timeout?: number } = { command: "Get-Process" };
		const verdict = toolCallHandler?.({ toolName: "powershell", input: psInput }, { hasUI: true });
		expect(verdict).toBeUndefined();
		expect(psInput.timeout).toBe(120);
	});

	it("detaches running work in sendNow before aborting and skips abortBash when detached", async () => {
		let isBashRunning = true;
		let isIdle = false;
		const abortBash = vi.fn(() => {
			isBashRunning = false;
		});
		const abort = vi.fn(async () => {
			isIdle = true;
		});
		const submitted: string[] = [];
		const detachSpy = vi.fn(async () => {
			isBashRunning = false;
			isIdle = true;
			return true;
		});

		const host = {
			session: {
				agent: {
					steeringQueue: { messages: [] },
					followUpQueue: { messages: [] },
					steer: () => {},
					followUp: () => {},
				},
				get isIdle() {
					return isIdle;
				},
				get isBashRunning() {
					return isBashRunning;
				},
				abort,
				abortBash,
			},
			editor: {
				getText: () => "follow up now",
				setText: vi.fn(),
				handleInput: vi.fn(),
			},
			defaultEditor: {
				onSubmit: (text: string) => submitted.push(text),
			},
			renderer: { getFocusedComponent: () => null },
			keybindings: { matches: () => false },
			getAllQueuedMessages: () => ({ steering: [], followUp: [] }),
			clearAllQueues: () => {},
			addExtensionTerminalInputListener: () => () => {},
		} as never; // a partial host: sendNow reads only the members above

		await sendNow(host, 2000, { detach: detachSpy });
		expect(detachSpy).toHaveBeenCalledOnce();
		expect(abortBash).not.toHaveBeenCalled();
		expect(abort).not.toHaveBeenCalled();
		expect(submitted).toEqual(["follow up now"]);
	});
});
