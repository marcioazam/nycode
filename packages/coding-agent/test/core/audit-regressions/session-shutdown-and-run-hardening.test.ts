import { spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExtensionRuntime } from "../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../src/core/extensions/runner.ts";
import type { Extension, ToolRendererResolver } from "../../../src/core/extensions/types.ts";
import { createProcessShutdown, PROCESS_SHUTDOWN_TIMEOUT_MS } from "../../../src/core/lifecycle/process-shutdown.ts";
import type { ModelRegistry } from "../../../src/core/models/model-registry.ts";
import {
	removeStaleSessionLock,
	SessionLockError,
	SessionManager,
	sanitizeSessionTitle,
} from "../../../src/core/session/session-manager.ts";
import { finishMessage, MAX_FINISH_INLINE_BYTES } from "../../../src/extensions/run/index.ts";
import { MAX_TAIL_BYTES, RunRegistry, TAIL_LINES, utf8Tail } from "../../../src/extensions/run/registry.ts";
import { execute } from "../../../src/extensions/run/tool.ts";
import { cleanTitle } from "../../../src/extensions/session-title/index.ts";
import { InteractiveMode } from "../../../src/modes/interactive/interactive-mode.ts";
import { assistantMsg, userMsg } from "../../session-builders/session-builders.ts";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	vi.useRealTimers();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function header(version: unknown): string {
	return `${JSON.stringify({ type: "session", version, id: "sess", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" })}\n`;
}

describe("session format version guard (Achado 21)", () => {
	it.each([99, 0, -1, 2.5, "3"])("rejects version %s without modifying the file", (version) => {
		const dir = tempDir("nycode-sess-version-");
		const file = join(dir, "s.jsonl");
		const content = `${header(version)}{"type":"message","id":"a","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"role":"user","content":"hi","timestamp":1}}\n`;
		writeFileSync(file, content);
		expect(() => SessionManager.open(file, dir)).toThrow(/session format/);
		expect(readFileSync(file, "utf8")).toBe(content);
		expect(existsSync(`${file}.lock`)).toBe(false);
		expect(() => SessionManager.forkFrom(file, dir, dir)).toThrow(/session format/);
	});

	it("migrates v1 atomically and keeps a backup of the original", () => {
		const dir = tempDir("nycode-sess-migrate-");
		const file = join(dir, "s.jsonl");
		const original = `${JSON.stringify({ type: "session", id: "sess", timestamp: "2025-01-01T00:00:00Z", cwd: "/tmp" })}\n{"type":"message","timestamp":"2025-01-01T00:00:01Z","message":{"role":"user","content":"hi","timestamp":1}}\n`;
		writeFileSync(file, original);
		const sm = SessionManager.open(file, dir);
		expect(sm.getHeader()?.version).toBe(3);
		expect(JSON.parse(readFileSync(file, "utf8").split("\n")[0]!).version).toBe(3);
		expect(readFileSync(`${file}.v1.bak`, "utf8")).toBe(original);
		expect(readdirSync(dir).some((name) => name.includes(".nycode-tmp-"))).toBe(false);
		sm.dispose();
	});
});

describe("session write lock and flush (Achado 04)", () => {
	it("rejects a writer held by another live process and reclaims a stale lock", () => {
		const dir = tempDir("nycode-sess-lock-");
		const sm = SessionManager.create(dir, dir);
		sm.appendMessage(userMsg("hello"));
		const file = sm.getSessionFile()!;
		sm.dispose();
		expect(existsSync(`${file}.lock`)).toBe(false);

		// The parent process of the test runner is alive and is not us.
		writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.ppid, started: null, sessionId: "x" }));
		expect(() => SessionManager.open(file, dir)).toThrow(SessionLockError);

		// A live pid whose kernel start marker differs from the recorded one was recycled: the lock is stale.
		writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.ppid, started: "old-start", sessionId: "x" }));
		const reopened = SessionManager.open(file, dir);
		expect(JSON.parse(readFileSync(`${file}.lock`, "utf8")).pid).toBe(process.pid);
		reopened.appendMessage(assistantMsg("ok"));
		reopened.flush();
		reopened.dispose();
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("rejects a second exclusive writer in the same process; read-only opens never lock", () => {
		const dir = tempDir("nycode-sess-excl-");
		const sm = SessionManager.create(dir, dir);
		sm.appendMessage(userMsg("hello"));
		const file = sm.getSessionFile()!;
		sm.dispose();

		const first = SessionManager.open(file, dir, undefined, { exclusive: true });
		expect(() => SessionManager.open(file, dir, undefined, { exclusive: true })).toThrow(SessionLockError);
		const reader = SessionManager.open(file, dir, undefined, { readOnly: true });
		expect(reader.isPersisted()).toBe(false);
		expect(reader.getEntries()).toHaveLength(1);
		first.dispose();
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("managers of one process share the lock until the last one releases (resume of the open session)", () => {
		const dir = tempDir("nycode-sess-share-");
		const first = SessionManager.create(dir, dir);
		first.appendMessage(userMsg("hello"));
		const file = first.getSessionFile()!;
		const second = SessionManager.open(file, dir);
		first.dispose();
		expect(existsSync(`${file}.lock`)).toBe(true);
		second.appendMessage(assistantMsg("still locked"));
		second.dispose();
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("a branch releases the source file and locks the new one", () => {
		const dir = tempDir("nycode-sess-branch-");
		const sm = SessionManager.create(dir, dir);
		const leaf = sm.appendMessage(userMsg("hello"));
		sm.appendMessage(assistantMsg("hi"));
		const source = sm.getSessionFile()!;
		const branched = sm.createBranchedSession(leaf)!;
		expect(existsSync(`${source}.lock`)).toBe(false);
		expect(existsSync(`${branched}.lock`)).toBe(true);
		sm.dispose();
		expect(existsSync(`${branched}.lock`)).toBe(false);
	});

	it("reclaims a lock carrying our pid that no manager of this process holds (pid reuse)", () => {
		const dir = tempDir("nycode-sess-pidreuse-");
		const sm = SessionManager.create(dir, dir);
		sm.appendMessage(userMsg("hello"));
		const file = sm.getSessionFile()!;
		sm.dispose();
		writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, started: "earlier-process", sessionId: "x" }));
		const reopened = SessionManager.open(file, dir);
		expect(JSON.parse(readFileSync(`${file}.lock`, "utf8")).started).not.toBe("earlier-process");
		reopened.dispose();
		expect(existsSync(`${file}.lock`)).toBe(false);
	});

	it("never removes a fresh lock that replaced the stale one another process judged", () => {
		const dir = tempDir("nycode-sess-reclaim-race-");
		const lockPath = join(dir, "s.jsonl.lock");
		writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, started: null, sessionId: "dead" }));
		const staleIno = statSync(lockPath).ino;
		// Process A reclaims the stale lock and writes its own before process B, which judged the same stale lock,
		// gets to remove it.
		// Moving the stale file aside keeps its inode alive, so the fresh lock cannot reuse that inode number.
		renameSync(lockPath, join(dir, "held-stale"));
		const fresh = JSON.stringify({ pid: process.ppid, started: null, sessionId: "a" });
		writeFileSync(lockPath, fresh);
		unlinkSync(join(dir, "held-stale"));
		expect(removeStaleSessionLock(lockPath, staleIno)).toBe(false);
		expect(readFileSync(lockPath, "utf8")).toBe(fresh);
		expect(readdirSync(dir).filter((name) => name.includes(".stale-"))).toEqual([]);

		// The stale lock itself is removed.
		expect(removeStaleSessionLock(lockPath, statSync(lockPath).ino)).toBe(true);
		expect(existsSync(lockPath)).toBe(false);
	});

	it("treats a fresh empty lock as a writer mid-create and an old one as corrupt", () => {
		const dir = tempDir("nycode-sess-empty-");
		const sm = SessionManager.create(dir, dir);
		sm.appendMessage(userMsg("hello"));
		const file = sm.getSessionFile()!;
		sm.dispose();
		writeFileSync(`${file}.lock`, "");
		expect(() => SessionManager.open(file, dir)).toThrow(SessionLockError);
		const old = new Date(Date.now() - 60_000);
		utimesSync(`${file}.lock`, old, old);
		const reopened = SessionManager.open(file, dir);
		expect(JSON.parse(readFileSync(`${file}.lock`, "utf8")).pid).toBe(process.pid);
		reopened.dispose();
	});

	it("reclaims the lock of a writer process killed with SIGKILL", async () => {
		const dir = tempDir("nycode-sess-sigkill-");
		const sm = SessionManager.create(dir, dir);
		sm.appendMessage(userMsg("hello"));
		const file = sm.getSessionFile()!;
		sm.dispose();

		const script = join(dir, "writer.mjs");
		writeFileSync(
			script,
			[
				"const { SessionManager } = await import(process.argv[2]);",
				"const sm = SessionManager.open(process.argv[3], process.argv[4]);",
				'sm.appendMessage({ role: "user", content: "from child", timestamp: 1 });',
				'process.stdout.write("locked\\n");',
				"setInterval(() => {}, 1000);",
			].join("\n"),
		);
		const moduleUrl = pathToFileURL(join(import.meta.dirname, "../../../src/core/session/session-manager.ts")).href;
		const child = spawn(process.execPath, [script, moduleUrl, file, dir], { stdio: ["ignore", "pipe", "inherit"] });
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("exit", (code) => reject(new Error(`writer exited early with ${code}`)));
			child.stdout.on("data", (chunk: Buffer) => {
				if (chunk.toString().includes("locked")) resolve();
			});
		});
		expect(JSON.parse(readFileSync(`${file}.lock`, "utf8")).pid).toBe(child.pid);
		expect(() => SessionManager.open(file, dir)).toThrow(SessionLockError);

		child.removeAllListeners("exit");
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGKILL");
		await exited;
		const reopened = SessionManager.open(file, dir);
		expect(JSON.parse(readFileSync(`${file}.lock`, "utf8")).pid).toBe(process.pid);
		expect(reopened.getEntries().some((e) => e.type === "message" && e.message.role === "user")).toBe(true);
		reopened.dispose();
	}, 20_000);

	it("in-memory sessions flush and dispose without touching disk", () => {
		const sm = SessionManager.inMemory("/tmp");
		sm.appendMessage(userMsg("x"));
		expect(() => sm.flush()).not.toThrow();
		expect(() => sm.dispose()).not.toThrow();
	});
});

describe("session title sanitization and source (Achado 22)", () => {
	it("strips OSC/CSI/ESC, C0/C1 and bidi controls", () => {
		expect(sanitizeSessionTitle("\x1b]0;evil\x07Fix \x1b[31mParser\x1b[0m")).toBe("Fix Parser");
		expect(sanitizeSessionTitle("abc\u202Edef\u200B\tghi\x00\x85")).toBe("abcdef ghi");
		expect(sanitizeSessionTitle("\x1b")).toBe("");
		expect(cleanTitle("# \x1b[1mBold\x1b[0m Title.")).toBe("Bold Title");
	});

	it("truncates on a codepoint boundary within the byte budget", () => {
		const out = sanitizeSessionTitle("ação 🚀 ".repeat(40), 32);
		expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(32);
		expect(out.endsWith("…")).toBe(true);
		expect(out).not.toContain("\uFFFD");
		expect(sanitizeSessionTitle("abcdef", 2)).toBe("ab");
	});

	it("records the name source; legacy entries count as user", () => {
		const sm = SessionManager.inMemory("/tmp");
		expect(sm.getSessionNameSource()).toBeUndefined();
		sm.appendSessionInfo("Auto Name", { source: "auto" });
		expect(sm.getSessionNameSource()).toBe("auto");
		sm.appendSessionInfo("Mine");
		expect(sm.getSessionNameSource()).toBe("user");
		sm.appendSessionInfo("");
		expect(sm.getSessionNameSource()).toBeUndefined();
	});
});

describe("bounded process shutdown (Achado 17)", () => {
	it("coalesces shutdown calls and completes after dispose", async () => {
		const complete = vi.fn();
		const forceExit = vi.fn();
		const dispose = vi.fn(async () => {});
		const ctl = createProcessShutdown(dispose, { complete, forceExit });
		await Promise.all([ctl.shutdown(0), ctl.shutdown(1)]);
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(complete).toHaveBeenCalledWith(0);
		expect(forceExit).not.toHaveBeenCalled();
	});

	it("forces exit when dispose hangs past the timeout", async () => {
		vi.useFakeTimers();
		const forceExit = vi.fn();
		const ctl = createProcessShutdown(() => new Promise<void>(() => {}), { complete: vi.fn(), forceExit });
		void ctl.shutdown(3);
		await vi.advanceTimersByTimeAsync(PROCESS_SHUTDOWN_TIMEOUT_MS - 1);
		expect(forceExit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(forceExit).toHaveBeenCalledWith(3);
	});

	it("forces exit when dispose throws", async () => {
		const forceExit = vi.fn();
		const ctl = createProcessShutdown(
			async () => {
				throw new Error("boom");
			},
			{ complete: vi.fn(), forceExit },
		);
		await ctl.shutdown(2);
		expect(forceExit).toHaveBeenCalledWith(2);
	});

	it("escalates immediately on a second interrupt", () => {
		const forceExit = vi.fn();
		const ctl = createProcessShutdown(() => new Promise<void>(() => {}), { complete: vi.fn(), forceExit });
		ctl.interrupt(143);
		expect(forceExit).not.toHaveBeenCalled();
		ctl.interrupt(143);
		expect(forceExit).toHaveBeenCalledWith(143);
		expect(ctl.interruptCount).toBe(2);
	});

	it("an interrupt during a running shutdown exits with the signal code when configured", async () => {
		let finish = () => {};
		const forceExit = vi.fn();
		const complete = vi.fn();
		const ctl = createProcessShutdown(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
			{ complete, forceExit, exitOnInterruptDuringShutdown: true },
		);
		const done = ctl.shutdown(0);
		ctl.interrupt(129);
		finish();
		await done;
		expect(forceExit).toHaveBeenCalledWith(129);
		expect(complete).not.toHaveBeenCalled();
		ctl.cancel();
	});

	it("interactive shutdown restores the terminal and exits when dispose hangs or throws", async () => {
		vi.useFakeTimers();
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as typeof process.exit);
		try {
			for (const dispose of [() => new Promise<void>(() => {}), () => Promise.reject(new Error("boom"))]) {
				exit.mockClear();
				const ctx = interactiveShutdownContext(dispose);
				// A hung dispose never settles; a thrown one rejects and must not cancel the forced exit.
				void interactiveProto.shutdown.call(ctx, { fromSignal: true }).catch(() => {});
				await vi.advanceTimersByTimeAsync(PROCESS_SHUTDOWN_TIMEOUT_MS - 1);
				expect(exit).not.toHaveBeenCalled();
				await vi.advanceTimersByTimeAsync(1);
				expect(ctx.ui.stop).toHaveBeenCalledTimes(1);
				expect(exit).toHaveBeenCalledWith(0);
			}
		} finally {
			exit.mockRestore();
		}
	});

	it("a second signal during a stuck interactive shutdown exits with the signal code", () => {
		const handlers = new Map<string, () => void>();
		const prepend = vi.spyOn(process, "prependListener").mockImplementation(((event: string, fn: () => void) => {
			handlers.set(event, fn);
			return process;
		}) as typeof process.prependListener);
		const ctx = {
			isShuttingDown: false,
			signalCleanupHandlers: [] as Array<() => void>,
			unregisterSignalHandlers: vi.fn(),
			shutdown: vi.fn(async () => {
				ctx.isShuttingDown = true;
			}),
			forceExitStuckShutdown: vi.fn(),
			emergencyTerminalExit: vi.fn(),
		};
		try {
			interactiveProto.registerSignalHandlers.call(ctx);
			handlers.get("SIGHUP")!();
			expect(ctx.forceExitStuckShutdown).not.toHaveBeenCalled();
			handlers.get("SIGHUP")!();
			expect(ctx.forceExitStuckShutdown).toHaveBeenCalledWith(129);
		} finally {
			prepend.mockRestore();
			for (const cleanup of ctx.signalCleanupHandlers) cleanup();
		}
	});
});

interface InteractiveShutdownContext {
	isShuttingDown: boolean;
	runtimeHost: { dispose: () => Promise<void> };
	ui: { stop: ReturnType<typeof vi.fn>; terminal: { drainInput: () => Promise<void> } };
	themeController: { disableAutoSync: () => void };
	stop: ReturnType<typeof vi.fn>;
	forceExitStuckShutdown(code: number): never;
}

const interactiveProto = InteractiveMode.prototype as unknown as {
	shutdown(this: InteractiveShutdownContext, options?: { fromSignal?: boolean }): Promise<void>;
	forceExitStuckShutdown(this: InteractiveShutdownContext, code: number): never;
	registerSignalHandlers(this: object): void;
};

function interactiveShutdownContext(dispose: () => Promise<void>): InteractiveShutdownContext {
	return {
		isShuttingDown: false,
		runtimeHost: { dispose },
		ui: { stop: vi.fn(), terminal: { drainInput: async () => {} } },
		themeController: { disableAutoSync: () => {} },
		stop: vi.fn(),
		forceExitStuckShutdown(code: number): never {
			return interactiveProto.forceExitStuckShutdown.call(this, code);
		},
	};
}

describe("run registry (Achados 20 and 28)", () => {
	it("waitFor resolves on finish without polling, and on timeout/abort", async () => {
		const reg = new RunRegistry();
		const rec = reg.add({ name: "x", command: "x", cwd: "/" });
		const waiting = reg.waitFor(rec.id, 60_000);
		expect(rec.waiters).toBe(1);
		reg.finish(rec, { exitCode: 0 });
		expect((await waiting)?.state).toBe("done");
		expect(rec.waiters).toBe(0);

		const other = reg.add({ name: "y", command: "y", cwd: "/" });
		expect((await reg.waitFor(other.id, 5))?.state).toBe("running");
		const controller = new AbortController();
		const aborted = reg.waitFor(other.id, 60_000, controller.signal);
		controller.abort();
		expect((await aborted)?.state).toBe("running");
		expect(other.waiters).toBe(0);
		expect(await reg.waitFor("missing", 10)).toBeUndefined();
	});

	it("caps the tail by UTF-8 bytes and keeps codepoints whole", () => {
		const reg = new RunRegistry();
		const rec = reg.add({ name: "x", command: "x", cwd: "/" });
		reg.push(rec, `${"é".repeat(MAX_TAIL_BYTES)}\n`);
		expect(rec.tail).toHaveLength(1);
		expect(Buffer.byteLength(rec.tail[0]!, "utf8")).toBeLessThanOrEqual(MAX_TAIL_BYTES);
		expect(rec.tail[0]).not.toContain("\uFFFD");
		reg.push(rec, `${Array.from({ length: 600 }, (_, i) => `${i}${"x".repeat(1000)}`).join("\n")}\n`);
		expect(rec.tailBytes!).toBeLessThanOrEqual(MAX_TAIL_BYTES);
		expect(rec.tail.length).toBeLessThanOrEqual(TAIL_LINES);
		expect(rec.tail.at(-1)?.startsWith("599")).toBe(true);
		expect(rec.totalLines).toBe(601);
		expect(utf8Tail("a🚀", 3)).toEqual({ text: "", bytes: 0 });
		expect(utf8Tail("", 3)).toEqual({ text: "", bytes: 0 });
	});

	it("caps the inline finish snippet and points to the log", () => {
		const reg = new RunRegistry();
		const rec = reg.add({ name: "x", command: "x", cwd: "/", logPath: "/tmp/x.log" });
		reg.push(rec, `${"y".repeat(5000)}\n`);
		reg.finish(rec, { exitCode: 0 });
		const msg = finishMessage(rec, reg.now());
		expect(msg.content).toContain("log: /tmp/x.log");
		expect(Buffer.byteLength(msg.content, "utf8")).toBeLessThan(MAX_FINISH_INLINE_BYTES + 400);
	});

	it("tail with a cursor returns only new lines", async () => {
		const reg = new RunRegistry();
		const rec = reg.add({ name: "x", command: "x", cwd: "/" });
		reg.push(rec, "a\nb\n");
		const text = async (cursor: number) => {
			const res = await execute(reg, { action: "tail", id: rec.id, cursor }, "/");
			return res.content[0]!.text;
		};
		expect(await text(0)).toMatch(/\[lines 0\.\.2; cursor=2\]\na\nb$/);
		reg.push(rec, "c\n");
		expect(await text(2)).toMatch(/cursor=3\]\nc$/);
		expect(await text(3)).toMatch(/sem novo output/);
	});
});

describe("tool renderer chain guard (Achado 16)", () => {
	const runnerWith = (resolvers: ToolRendererResolver[]) =>
		new ExtensionRunner(
			resolvers.map((resolver) => ({ toolRenderers: [resolver] }) as unknown as Extension),
			createExtensionRuntime(),
			"/tmp",
			SessionManager.inMemory("/tmp"),
			{} as ModelRegistry,
		);

	it("passes through a chain and throws when next() runs twice", () => {
		const base = { renderCall: () => undefined } as never;
		const passthrough: ToolRendererResolver = (_name, next) => next();
		expect(runnerWith([passthrough, passthrough]).resolveToolRenderers("read", () => base)).toBe(base);
		const twice: ToolRendererResolver = (_name, next) => {
			next();
			return next();
		};
		expect(() => runnerWith([twice]).resolveToolRenderers("read", () => base)).toThrow(
			/next\(\) called multiple times/,
		);
	});
});
