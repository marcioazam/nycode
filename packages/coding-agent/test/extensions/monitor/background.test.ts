// Upstream parity (1.8–1.10): Claude Code's background commands on Nycode. bash run_in_background starts a run of
// the shared registry, task_stop stops it, Claude's BASH_*_TIMEOUT_MS env vars move the timeout policy, the guard and
// Bash-matched hooks judge a monitor command as Bash, and the monitor tool shapes stdout lines into rate-limited events.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getBinDir } from "../../../src/config.ts";
import type { ExtensionAPI, ExtensionToolContext } from "../../../src/core/extensions/types.ts";
import { createBashToolDefinition } from "../../../src/core/tools/shell/bash.ts";
import { applyBashTimeout, decideTimeout } from "../../../src/core/tools/shell/bash-timeout.ts";
import { backgroundShell } from "../../../src/extensions/_shared/seams/background-shell.ts";
import { claudePreCall } from "../../../src/extensions/claude-hooks/claude-tools.ts";
import { runPreToolUse } from "../../../src/extensions/claude-hooks/decisions.ts";
import {
	deadlineMs,
	eventGate,
	lineBatcher,
	MAX_DEADLINE_MS,
	MAX_EVENT_CHARS,
	MIN_DEADLINE_MS,
} from "../../../src/extensions/monitor/events.ts";
import monitorExtension from "../../../src/extensions/monitor/index.ts";
import { sharedRegistry } from "../../../src/extensions/run/registry.ts";
import { registerTaskSurface } from "../../../src/extensions/run/tool.ts";

const dir = mkdtempSync(join(tmpdir(), "bg-"));
const savedRuns = process.env.NYCODE_RUNS_DIR;
beforeAll(() => {
	process.env.NYCODE_RUNS_DIR = dir;
});
afterAll(() => {
	if (savedRuns === undefined) delete process.env.NYCODE_RUNS_DIR;
	else process.env.NYCODE_RUNS_DIR = savedRuns;
	backgroundShell.set(undefined);
	rmSync(dir, { recursive: true });
});

const textOf = (r: { content: Array<{ type: string; text?: string }> }): string => r.content[0]?.text ?? "";

describe("timeout policy env", () => {
	it("BASH_DEFAULT_TIMEOUT_MS replaces the default and BASH_MAX_TIMEOUT_MS the cap (at least the default)", () => {
		expect(decideTimeout(undefined, { BASH_DEFAULT_TIMEOUT_MS: "120000" })).toBe(120);
		expect(decideTimeout(5000, { BASH_MAX_TIMEOUT_MS: "3600000" })).toBe(3600);
		expect(decideTimeout(5000, { BASH_MAX_TIMEOUT_MS: "60000" })).toBe(600);
		expect(decideTimeout(5000, { BASH_DEFAULT_TIMEOUT_MS: "90000", BASH_MAX_TIMEOUT_MS: "60000" })).toBe(90);
		expect(decideTimeout(undefined, { BASH_DEFAULT_TIMEOUT_MS: "nope" })).toBe(600);
	});

	it("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 stops a command at its timeout instead of backgrounding it", () => {
		process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
		try {
			expect(applyBashTimeout("make", 5, "id", true).command).toBe("make");
		} finally {
			delete process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
		}
	});
});

describe("bash run_in_background", () => {
	const ui = { cwd: dir, hasUI: true } as unknown as ExtensionToolContext;

	it("refuses without the run extension or a UI instead of blocking in the foreground", async () => {
		const bash = createBashToolDefinition(dir);
		backgroundShell.set(undefined);
		await expect(
			bash.execute("t", { command: "true", run_in_background: true }, undefined, undefined, ui),
		).rejects.toThrow(/not available/);
		backgroundShell.set(() => ({ id: "x", logPath: "/l" }));
		const headless = { cwd: dir, hasUI: false } as unknown as ExtensionToolContext;
		await expect(
			bash.execute("t", { command: "true", run_in_background: true }, undefined, undefined, headless),
		).rejects.toThrow(/not available/);
	});

	it("hands the command to the registered starter and returns its id and log", async () => {
		const started: string[] = [];
		backgroundShell.set((command, cwd) => {
			started.push(`${cwd}:${command}`);
			return { id: "r1", logPath: "/tmp/r1.log" };
		});
		const result = await createBashToolDefinition(dir).execute(
			"t",
			{ command: "npm run dev", run_in_background: true },
			undefined,
			undefined,
			ui,
		);
		expect(started).toEqual([`${dir}:npm run dev`]);
		expect(textOf(result)).toContain(
			"Command running in background with ID: r1. Output is being written to: /tmp/r1.log",
		);
	});
});

describe("task_stop", () => {
	it("stops a run by task_id (shell_id accepted) and reports unknown ids", async () => {
		let tool:
			| { execute: (...a: unknown[]) => Promise<{ content: Array<{ type: string; text?: string }> }> }
			| undefined;
		const reg = sharedRegistry();
		registerTaskSurface({ registerTool: (t: typeof tool) => (tool = t) } as unknown as ExtensionAPI, reg);
		const rec = reg.add({ name: "x", command: "x", cwd: dir });
		rec.state = "done";
		expect(textOf(await (tool as NonNullable<typeof tool>).execute("i", { shell_id: rec.id }))).toBe(
			`Background command ${rec.id} is not running.`,
		);
		await expect((tool as NonNullable<typeof tool>).execute("i", { task_id: "nope" })).rejects.toThrow(
			/No background/,
		);
		await expect((tool as NonNullable<typeof tool>).execute("i", {})).rejects.toThrow(/task_id is required/);
	});
});

describe("monitor command under Bash rules", () => {
	it("is judged as a Bash call by the guard and hooks", () => {
		expect(claudePreCall("monitor", { command: "tail -F x", description: "d" }, dir)).toEqual({
			name: "Bash",
			input: { command: "tail -F x" },
		});
	});
});

describe("monitor events", () => {
	it("batches lines within the window, trims blanks and cuts long lines", () => {
		const out: string[] = [];
		let now = 0;
		const b = lineBatcher({ emit: (e) => out.push(e), windowMs: 200, now: () => now });
		b.push("a\n\n  b  \n");
		now = 250;
		b.push(`${"x".repeat(600)}\nrest`);
		expect(out).toEqual(["a\nb"]);
		expect(b.drain()).toBe(`${"x".repeat(500)}...(truncated)\nrest`);
	});

	it("sends a burst, suppresses past it, reports the count, and stops after a long suppression", () => {
		let now = 0;
		const sent: string[] = [];
		const stops: string[] = [];
		const gate = eventGate({
			send: (e) => sent.push(e),
			stop: (n) => stops.push(n),
			capacity: 2,
			refillMs: 1000,
			suppressionLimitMs: 5000,
			now: () => now,
		});
		for (const e of ["1", "2", "3", "4"]) gate.offer(e);
		expect(sent).toEqual(["1", "2"]);
		now = 1000;
		gate.offer("5");
		expect(sent.slice(2)).toEqual([
			"[2 events suppressed: output rate too high. Consider using task_stop to restart this monitor with a more selective filter.]",
			"5",
		]);
		for (let i = 0; i < 12; i++) {
			now += 500;
			gate.offer("flood");
			gate.offer("flood");
			gate.offer("flood");
		}
		expect(stops[0]).toMatch(/^\[Monitor stopped: too much output/);
	});

	it("deadlines default to 5 min, cap at 30 and refuse under a second", () => {
		expect(deadlineMs(undefined)).toBe(300_000);
		expect(deadlineMs(10 * MAX_DEADLINE_MS)).toBe(MAX_DEADLINE_MS);
		expect(() => deadlineMs(10)).toThrow(/at least/);
	});
});

describe("monitor tool", () => {
	it("delivers stdout lines as events and one end notice; refuses without a UI", async () => {
		const handlers = new Map<string, (e: unknown, c: unknown) => void>();
		const messages: string[] = [];
		let tool:
			| { execute: (...a: unknown[]) => Promise<{ content: Array<{ type: string; text?: string }> }> }
			| undefined;
		const api = {
			on: (n: string, h: (e: unknown, c: unknown) => void) => handlers.set(n, h),
			registerTool: (t: typeof tool) => (tool = t),
			getActiveTools: () => ["bash", "monitor"],
			setActiveTools: () => {},
			getSettings: () => ({}),
			sendMessage: (m: { content: string }) => messages.push(m.content),
		};
		monitorExtension(api as unknown as ExtensionAPI);
		handlers.get("session_start")?.({}, { sessionManager: { getBranch: () => [] } });
		const run = tool as NonNullable<typeof tool>;
		await expect(
			run.execute("i", { description: "d", command: "echo hi" }, undefined, undefined, { hasUI: false, cwd: dir }),
		).rejects.toThrow(/without a UI/);
		const started = await run.execute(
			"i",
			{ description: "eco", command: "echo one; echo two >&2; echo three" },
			undefined,
			undefined,
			{ hasUI: true, cwd: dir },
		);
		expect(textOf(started)).toMatch(/^Monitor started with ID: \S+\./);
		for (let i = 0; i < 100 && !messages.some((m) => m.includes("ended")); i++)
			await new Promise((r) => setTimeout(r, 20));
		const all = messages.join("\n");
		expect(all).toMatch(/Monitor \S+ \("eco"\) output:\none\nthree/);
		expect(all).not.toContain("two");
		expect(all).toMatch(/ended: the command exited with code 0/);
	});

	it("uses getShellConfig(shellPath) from settings and getShellEnv() with getBinDir() on PATH", async () => {
		const customShell = join(dir, "custom-monitor-shell.sh");
		writeFileSync(customShell, '#!/bin/sh\nprintf "MON_SHELL:%s:%s\\n" "$*" "$PATH"\n');
		chmodSync(customShell, 0o755);

		const handlers = new Map<string, (e: unknown, c: unknown) => void>();
		const messages: string[] = [];
		let tool:
			| { execute: (...a: unknown[]) => Promise<{ content: Array<{ type: string; text?: string }> }> }
			| undefined;
		const api = {
			on: (n: string, h: (e: unknown, c: unknown) => void) => handlers.set(n, h),
			registerTool: (t: typeof tool) => (tool = t),
			getActiveTools: () => ["bash", "monitor"],
			setActiveTools: () => {},
			getSettings: () => ({ shellPath: customShell }),
			sendMessage: (m: { content: string }) => messages.push(m.content),
		};
		monitorExtension(api as unknown as ExtensionAPI);
		handlers.get("session_start")?.({}, { sessionManager: { getBranch: () => [] } });
		const run = tool as NonNullable<typeof tool>;
		await run.execute("i", { description: "custom", command: "watch-cmd" }, undefined, undefined, {
			hasUI: true,
			cwd: dir,
		});
		for (let i = 0; i < 100 && !messages.some((m) => m.includes("ended")); i++)
			await new Promise((r) => setTimeout(r, 20));
		const all = messages.join("\n");
		expect(all).toContain("MON_SHELL:-c watch-cmd:");
		expect(all).toContain(getBinDir());
	});

	it("registers deferred by default, direct with NYCODE_ENABLE_MONITOR=1, and deactivates in headless sessions", () => {
		const saved = process.env.NYCODE_ENABLE_MONITOR;
		delete process.env.NYCODE_ENABLE_MONITOR;
		try {
			const register = () => {
				const handlers = new Map<string, (e: unknown, c: unknown) => void>();
				let registered: { exposure?: string } | undefined;
				let active = ["bash", "monitor"];
				const api = {
					on: (n: string, h: (e: unknown, c: unknown) => void) => handlers.set(n, h),
					registerTool: (t: { exposure?: string }) => (registered = t),
					getActiveTools: () => [...active],
					setActiveTools: (next: string[]) => {
						active = next;
					},
					getSettings: () => ({}),
				};
				monitorExtension(api as unknown as ExtensionAPI);
				return { handlers, registered, getActive: () => active };
			};

			const def = register();
			expect(def.registered?.exposure).toBe("deferred");
			def.handlers.get("session_start")?.({}, { hasUI: false, sessionManager: { getBranch: () => [] } });
			expect(def.getActive()).toEqual(["bash"]);

			const ui = register();
			ui.handlers.get("session_start")?.({}, { hasUI: true, sessionManager: { getBranch: () => [] } });
			expect(ui.getActive()).toEqual(["bash", "monitor"]);

			process.env.NYCODE_ENABLE_MONITOR = "1";
			const opted = register();
			expect(opted.registered?.exposure).toBe("direct");
			opted.handlers.get("session_start")?.({}, { hasUI: false, sessionManager: { getBranch: () => [] } });
			expect(opted.getActive()).toEqual(["bash", "monitor"]);
		} finally {
			if (saved === undefined) delete process.env.NYCODE_ENABLE_MONITOR;
			else process.env.NYCODE_ENABLE_MONITOR = saved;
		}
	});
});

describe("a Bash-matched hook rewriting a monitor or run command", () => {
	it("replaces the command and keeps the tool's own fields", async () => {
		const stdout = JSON.stringify({ hookSpecificOutput: { updatedInput: { command: "safe" } } });
		const config = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command" as const, command: "h" }] }] };
		const runner = async () => ({ code: 0, stdout, stderr: "", timedOut: false });
		const monitorInput = { command: "tail -F x", description: "logs", timeout_ms: 2000 };
		await runPreToolUse(config, "monitor", monitorInput, runner);
		expect(monitorInput).toEqual({ command: "safe", description: "logs", timeout_ms: 2000 });
		const runInput = { action: "start", command: "make", name: "build" };
		await runPreToolUse(config, "run", runInput, runner);
		expect(runInput).toEqual({ action: "start", command: "safe", name: "build" });
	});
});

describe("monitor hardening regressions and properties (U02-EXT30)", () => {
	it("stops invoking stop() and refuses further admissions once eventGate triggers a flood stop", () => {
		let clock = 0;
		const sent: string[] = [];
		const stops: string[] = [];
		const gate = eventGate({
			send: (event) => sent.push(event),
			stop: (notice) => stops.push(notice),
			capacity: 2,
			refillMs: 1_000,
			suppressionLimitMs: 2_000,
			now: () => clock,
		});
		gate.offer("first");
		gate.offer("second");
		gate.offer("suppressed-1");
		clock = 1_000;
		// Refill 1 token (< capacity = 2) so allowance is not whole again and suppression stays unbroken.
		gate.offer("after-1");
		gate.offer("suppressed-2");
		clock = 2_500;
		gate.offer("after-2");
		gate.offer("flood-trigger");
		expect(stops).toHaveLength(1);
		const sentAtStop = sent.length;
		gate.offer("flood-again");
		clock = 20_000;
		expect(gate.admit()).toBe(false);
		gate.offer("late-event");
		expect(stops).toHaveLength(1);
		expect(sent).toHaveLength(sentAtStop);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"finishes the run and delivers its end notice even when the log stream fails to open",
		async () => {
			const roDir = join(dir, "ro-runs");
			mkdirSync(roDir, { recursive: true });
			chmodSync(roDir, 0o500);
			const previousRunsDir = process.env.NYCODE_RUNS_DIR;
			process.env.NYCODE_RUNS_DIR = roDir;
			try {
				const handlers = new Map<string, (e: unknown, c: unknown) => void>();
				const messages: string[] = [];
				let tool:
					| { execute: (...a: unknown[]) => Promise<{ content: Array<{ type: string; text?: string }> }> }
					| undefined;
				const api = {
					on: (n: string, h: (e: unknown, c: unknown) => void) => handlers.set(n, h),
					registerTool: (t: typeof tool) => (tool = t),
					getActiveTools: () => ["bash", "monitor"],
					setActiveTools: () => {},
					getSettings: () => ({}),
					sendMessage: (m: { content: string }) => messages.push(m.content),
				};
				monitorExtension(api as unknown as ExtensionAPI);
				handlers.get("session_start")?.({}, { sessionManager: { getBranch: () => [] } });
				const run = tool as NonNullable<typeof tool>;
				const started = await run.execute(
					"i",
					{ description: "ro-log", command: "echo survived" },
					undefined,
					undefined,
					{ hasUI: true, cwd: dir },
				);
				const idMatch = /^Monitor started with ID: (\S+)\./.exec(textOf(started));
				const id = idMatch?.[1];
				expect(id).toBeTruthy();
				for (let i = 0; i < 100 && !messages.some((m) => m.includes("ended")); i++)
					await new Promise((r) => setTimeout(r, 20));
				expect(messages.join("\n")).toContain("ended: the command exited with code 0");
				if (id) expect(sharedRegistry().get(id)?.state).toBe("done");
			} finally {
				chmodSync(roDir, 0o700);
				if (previousRunsDir === undefined) delete process.env.NYCODE_RUNS_DIR;
				else process.env.NYCODE_RUNS_DIR = previousRunsDir;
			}
		},
	);

	it("holds invariants for deadlineMs, lineBatcher, and eventGate across arbitrary inputs", () => {
		fc.assert(
			fc.property(fc.double({ min: MIN_DEADLINE_MS, max: 10 * MAX_DEADLINE_MS, noNaN: true }), (requested) => {
				const ms = deadlineMs(requested);
				expect(Number.isInteger(ms)).toBe(true);
				expect(ms).toBeGreaterThanOrEqual(MIN_DEADLINE_MS);
				expect(ms).toBeLessThanOrEqual(MAX_DEADLINE_MS);
			}),
		);

		fc.assert(
			fc.property(fc.array(fc.string({ maxLength: 600 }), { maxLength: 20 }), (chunks) => {
				const emitted: string[] = [];
				const batcher = lineBatcher({ emit: (event) => emitted.push(event), windowMs: 1_000, now: () => 0 });
				for (const chunk of chunks) batcher.push(chunk);
				const rest = batcher.drain();
				if (rest !== undefined) emitted.push(rest);
				for (const event of emitted) {
					expect(event.trim().length).toBeGreaterThan(0);
					expect(event.length).toBeLessThanOrEqual(MAX_EVENT_CHARS + "\n...(truncated)".length);
				}
			}),
		);

		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 10 }),
				fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 30 }),
				(capacity, events) => {
					const sent: string[] = [];
					const gate = eventGate({
						send: (event) => sent.push(event),
						stop: () => {},
						capacity,
						now: () => 0,
					});
					for (const event of events) gate.offer(event);
					expect(sent.length).toBeLessThanOrEqual(capacity);
				},
			),
		);
	});
});
