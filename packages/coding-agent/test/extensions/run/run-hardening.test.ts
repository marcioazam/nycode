import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionToolContext,
	ToolDefinition,
} from "../../../src/core/extensions/types.ts";
import { type SandboxRuntime, setActiveSandboxRuntime } from "../../../src/core/sandbox/runtime.ts";
import { extractPid, instrument, PID_MARK } from "../../../src/extensions/run/detect.ts";
import runExtension from "../../../src/extensions/run/index.ts";
import { RunRegistry, utf8Tail } from "../../../src/extensions/run/registry.ts";
import {
	adoptRunningProcess,
	ensurePolling,
	pollOnce,
	startShell,
	stopRun,
} from "../../../src/extensions/run/shell.ts";
import { execute, registerTaskSurface } from "../../../src/extensions/run/tool.ts";
import { sanitize } from "../../../src/extensions/run/view.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("extensions/run hardening (U02-EXT31-004..008)", () => {
	it("U02-EXT31-004: ensurePolling tracks separate RunRegistry instances independently and stopRun is idempotent", () => {
		const dir = makeTempDir("run-poll-");
		const logA = join(dir, "a.log");
		const logB = join(dir, "b.log");
		writeFileSync(logA, "from-a\n");
		writeFileSync(logB, "from-b\n");

		const regA = new RunRegistry();
		const regB = new RunRegistry();
		const recA = regA.add({ name: "a", command: "a", cwd: dir, logPath: logA });
		const recB = regB.add({ name: "b", command: "b", cwd: dir, logPath: logB });

		ensurePolling(regA);
		ensurePolling(regB);
		pollOnce(regA, false);
		pollOnce(regB, false);
		expect(recA.tail).toEqual(["from-a"]);
		expect(recB.tail).toEqual(["from-b"]);

		expect(stopRun(regA, recA, { termMs: 10_000, killMs: 10_000 })).toBe("stopping");
		expect(stopRun(regA, recA, { termMs: 10_000, killMs: 10_000 })).toBe("stopping");
		regA.finish(recA, {});
		regB.finish(recB, {});
	});

	it("U02-EXT31-005: startShell does not spawn a detached process if stopped while sandbox preparation is pending", async () => {
		const dir = makeTempDir("run-sandbox-race-");
		const prevDir = process.env.NYCODE_RUNS_DIR;
		process.env.NYCODE_RUNS_DIR = dir;
		const sentinel = join(dir, "spawned");
		let resolvePrepare: ((value: unknown) => void) | undefined;
		const fakeSandbox = {
			getStatus: () => ({ enabled: true }),
			prepareCommandSpawn: () =>
				new Promise((resolve) => {
					resolvePrepare = resolve;
				}),
		} as unknown as SandboxRuntime;
		setActiveSandboxRuntime(fakeSandbox);
		try {
			const reg = new RunRegistry();
			const rec = startShell(reg, { command: "echo hi", cwd: dir });
			expect(stopRun(reg, rec, { termMs: 10_000, killMs: 10_000 })).toBe("stopping");
			resolvePrepare?.({
				sandboxed: true,
				file: process.execPath,
				args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "ran")`],
				cwd: dir,
				env: process.env,
			});
			await new Promise((r) => setTimeout(r, 30));
			expect(rec.state).toBe("stopped");
			expect(rec.pid).toBeUndefined();
			expect(existsSync(sentinel)).toBe(false);
		} finally {
			setActiveSandboxRuntime(undefined);
			if (prevDir === undefined) delete process.env.NYCODE_RUNS_DIR;
			else process.env.NYCODE_RUNS_DIR = prevDir;
		}
	});

	it("U02-EXT31-006: adoptRunningProcess finishes already-exited children and avoids duplicating pre-existing log bytes", async () => {
		const dir = makeTempDir("run-adopt-");
		const prevDir = process.env.NYCODE_RUNS_DIR;
		process.env.NYCODE_RUNS_DIR = dir;
		try {
			const reg = new RunRegistry();
			const logPath = join(dir, "existing.log");
			writeFileSync(logPath, "already-on-disk\n");

			const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: ["ignore", "pipe", "pipe"] });
			await new Promise<void>((resolve) => child.once("exit", () => resolve()));

			const rec = adoptRunningProcess(reg, child, {
				command: "node -e exit0",
				cwd: dir,
				logPath,
				existingOutput: "already-on-disk\n",
			});
			expect(rec.state).toBe("done");
			expect(rec.exitCode).toBe(0);
			pollOnce(reg, false);
			expect(rec.tail).toEqual(["already-on-disk"]);
		} finally {
			if (prevDir === undefined) delete process.env.NYCODE_RUNS_DIR;
			else process.env.NYCODE_RUNS_DIR = prevDir;
		}
	});

	it("U02-EXT31-007: detect does not treat |& as background and honors escaped quotes before semicolons", () => {
		expect(instrument("cmd1 |& cmd2", "/w")).toBeUndefined();
		const quoted = instrument('echo "a\\" ; b" &', "/w");
		expect(quoted?.display).toBe('echo "a\\" ; b"');
		expect(quoted?.trailing).toBe(true);
	});

	it("U02-EXT31-007: tool_result binds PID extraction to its own toolCallId nonce", () => {
		const handlers = new Map<string, (event: Record<string, unknown>, ctx: ExtensionContext) => unknown>();
		const api: Pick<ExtensionAPI, "registerTool" | "on" | "sendMessage" | "getSettings" | "events"> = {
			registerTool: () => () => {},
			on: ((name: string, fn: (event: Record<string, unknown>, ctx: ExtensionContext) => unknown) => {
				handlers.set(name, fn);
			}) as unknown as ExtensionAPI["on"],
			sendMessage() {},
			getSettings: () => ({}),
			events: { emit() {}, on: () => () => {} },
		};
		runExtension(api as ExtensionAPI);
		const onCall = handlers.get("tool_call");
		const onResult = handlers.get("tool_result");
		expect(onCall).toBeDefined();
		expect(onResult).toBeDefined();

		const dir = makeTempDir("run-nonce-");
		const ctx = { cwd: dir, hasUI: false } as ExtensionContext;
		const call1Input = { command: "sleep 10 &" };
		const call2Input = { command: "sleep 20 &" };
		onCall?.({ toolName: "bash", toolCallId: "tc-1", input: call1Input }, ctx);
		onCall?.({ toolName: "bash", toolCallId: "tc-2", input: call2Input }, ctx);

		const nonce1 = new RegExp(`${PID_MARK}([0-9a-f]{24}):`).exec(call1Input.command)?.[1];
		expect(nonce1).toBeDefined();

		// Tool call 2 outputs call 1's nonce: must NOT match call 2.
		const res2 = onResult?.(
			{
				toolName: "bash",
				toolCallId: "tc-2",
				input: call2Input,
				isError: false,
				content: [{ type: "text", text: `out\n${PID_MARK}${nonce1}:99999\n` }],
			},
			ctx,
		) as { content: Array<{ type: string; text: string }> } | undefined;
		expect(res2?.content[0]?.text).toContain(`${PID_MARK}${nonce1}:99999`);
	});

	it("U02-EXT31-008: run tool guards NaN/Infinity numeric params and task_stop rejects blank task_id", async () => {
		const dir = makeTempDir("run-tool-");
		const reg = new RunRegistry();
		const rec = reg.add({ name: "job", command: "echo hi", cwd: dir });
		for (let i = 1; i <= 30; i++) reg.push(rec, `line ${i}\n`);

		const tailNan = await execute(reg, { action: "tail", id: rec.id, lines: Number.NaN }, dir);
		expect(tailNan.content[0]?.text).toContain("line 30");
		expect(tailNan.content[0]?.text).not.toContain("line 1\n");

		const cursorNan = await execute(reg, { action: "tail", id: rec.id, cursor: Number.NaN }, dir);
		expect(cursorNan.isError).toBe(true);
		expect(cursorNan.content[0]?.text).toContain("cursor inválido");

		const cursorInf = await execute(reg, { action: "tail", id: rec.id, cursor: Number.POSITIVE_INFINITY }, dir);
		expect(cursorInf.isError).toBe(true);

		const controller = new AbortController();
		controller.abort();
		const waitNan = await execute(reg, { action: "wait", id: rec.id, timeout_s: Number.NaN }, dir, controller.signal);
		expect(waitNan.content[0]?.text).toContain("ainda rodando após 300s");

		const tools: Record<string, ToolDefinition> = {};
		// Only registerTool is used; the generic registerTool signature has no structural stand-in.
		const api = {
			registerTool: (tool: ToolDefinition) => {
				tools[tool.name] = tool;
				return () => {};
			},
		} as unknown as ExtensionAPI;
		registerTaskSurface(api, reg);
		const stopTool = tools.task_stop;
		if (!stopTool) throw new Error("task_stop not registered");
		await expect(
			stopTool.execute("t1", { task_id: "   " }, undefined, undefined, {} as ExtensionToolContext),
		).rejects.toThrow("task_id is required");
	});

	it("property: utf8Tail respects byte budget and preserves valid UTF-8 boundaries", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 300 }), fc.integer({ min: 0, max: 400 }), (text, maxBytes) => {
				const res = utf8Tail(text, maxBytes);
				const actualBytes = Buffer.byteLength(res.text, "utf8");
				expect(res.bytes).toBe(actualBytes);
				expect(actualBytes).toBeLessThanOrEqual(maxBytes);
				if (maxBytes === 0) expect(res.text).toBe("");
			}),
			{ numRuns: 150 },
		);
	});

	it("property: sanitize removes ANSI/control escapes and carriage returns", () => {
		const osc = "\x1b]52;c;QQ==\x07";
		const csi = "\x1b[31m";
		fc.assert(
			fc.property(fc.string({ maxLength: 100 }), fc.string({ maxLength: 100 }), (a, b) => {
				const out = sanitize(`${a}${osc}${csi}\r${b}\t\n\x07`);
				expect(out).not.toContain("\x1b");
				expect(out).not.toContain("\x07");
				expect(out).not.toContain("\r");
				expect(out).not.toContain("\n");
				expect(out).not.toContain("\t");
			}),
			{ numRuns: 100 },
		);
	});

	it("property: instrument/extractPid authenticates only its own nonce", () => {
		const wordArb = fc.stringMatching(/^[a-z0-9_./-]{1,20}$/);
		fc.assert(
			fc.property(wordArb, fc.integer({ min: 2, max: 99_999 }), (cmd, pid) => {
				const inst = instrument(`${cmd} &`, "/tmp");
				expect(inst).toBeDefined();
				if (!inst) return;
				const wrong = extractPid(`hello\n${PID_MARK}${"0".repeat(24)}:${pid}\n`, inst.nonce);
				expect(wrong.pid).toBeUndefined();
				const right = extractPid(`hello\n${PID_MARK}${inst.nonce}:${pid}\n`, inst.nonce);
				expect(right.pid).toBe(pid);
				expect(right.text).toBe("hello\n");
			}),
			{ numRuns: 100 },
		);
	});
});
