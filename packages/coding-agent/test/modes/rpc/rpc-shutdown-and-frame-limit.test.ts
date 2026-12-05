// RPC extension shutdown requests, shutdown triggers, and set_frame_limit.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import { MAX_INPUT_LINE_CHARS } from "../../../src/modes/rpc/frame-limit.ts";
import { runRpcMode } from "../../../src/modes/rpc/rpc-mode.ts";
import type * as Shell from "../../../src/process/shell.ts";
import { killTrackedDetachedChildren } from "../../../src/process/shell.ts";
import { createTestExtensionsResult } from "../../session-builders/session-builders.ts";
import { createRuntimeHost, parseOutputLines, sleep } from "./rpc-mode-test-support.ts";

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	lineHandler: undefined as ((line: string) => void) | undefined,
	readerOptions: undefined as { maxLineChars?: number; onOverflow?: (limit: number) => void } | undefined,
}));

vi.mock("../../../src/core/lifecycle/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));

vi.mock("../../../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

vi.mock("../../../src/process/shell.js", async (importOriginal) => {
	const actual = await importOriginal<typeof Shell>();
	return { ...actual, killTrackedDetachedChildren: vi.fn(actual.killTrackedDetachedChildren) };
});

vi.mock("../../../src/modes/rpc/jsonl.js", () => ({
	attachJsonlLineReader: vi.fn(
		(
			_stream: NodeJS.ReadableStream,
			onLine: (line: string) => void,
			options?: { maxLineChars?: number; onOverflow?: (limit: number) => void },
		) => {
			rpcIo.lineHandler = onLine;
			rpcIo.readerOptions = options;
			return () => {};
		},
	),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

async function startRpcMode(options: Parameters<typeof createRuntimeHost>[0]): Promise<{
	lineHandler: (line: string) => void;
	runtimeHost: AgentSessionRuntime;
	cleanup: () => Promise<void>;
}> {
	rpcIo.outputLines = [];
	rpcIo.lineHandler = undefined;
	rpcIo.readerOptions = undefined;

	const { runtimeHost, cleanup } = await createRuntimeHost(options);
	void runRpcMode(runtimeHost);
	await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());

	return { lineHandler: rpcIo.lineHandler!, runtimeHost, cleanup };
}

describe("RPC extension shutdown requests", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
		vi.restoreAllMocks();
	});

	// #11599: an async ctx.shutdown() while idle must not wait for another stdin command.
	it("shuts down an idle session when an extension requests shutdown asynchronously", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		let requestShutdown: (() => void) | undefined;
		const { cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(nycode) => {
					nycode.on("session_start", (_event, ctx) => {
						requestShutdown = () => ctx.shutdown();
					});
				},
			]),
		});

		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			expect(exitSpy).not.toHaveBeenCalled();
			requestShutdown!();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
			expect(exitSpy).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("writes the command response before shutting down for a shutdown requested by an extension command", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			rpcIo.outputLines.push(`${JSON.stringify({ type: "exit" })}\n`);
		}) as never);
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(nycode) => {
					nycode.registerCommand("quit-now", {
						handler: async (_args, ctx) => {
							ctx.shutdown();
							await sleep(10);
						},
					});
				},
			]),
		});

		try {
			lineHandler(JSON.stringify({ id: "q", type: "prompt", message: "/quit-now" }));
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(1));
			const types = parseOutputLines(rpcIo.outputLines).map((line) => (line.id === "q" ? "response" : line.type));
			expect(types.indexOf("response")).toBeGreaterThanOrEqual(0);
			expect(types.indexOf("response")).toBeLessThan(types.indexOf("exit"));
		} finally {
			await cleanup();
		}
	});

	it("still triggers pending extension shutdown after a throwing RPC command writes its error response", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			rpcIo.outputLines.push(`${JSON.stringify({ type: "exit" })}\n`);
		}) as never);
		let requestShutdown: (() => void) | undefined;
		const { lineHandler, runtimeHost, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(nycode) => {
					nycode.on("session_start", (_event, ctx) => {
						requestShutdown = () => ctx.shutdown();
					});
				},
			]),
		});

		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			vi.mocked(runtimeHost.newSession).mockImplementationOnce(async () => {
				requestShutdown!();
				// Wait past shutdownHandler's setImmediate check while activeCommands > 0.
				await sleep(10);
				throw new Error("new session boom");
			});

			lineHandler(JSON.stringify({ id: "err-quit", type: "new_session" }));
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));

			const records = parseOutputLines(rpcIo.outputLines);
			const errorIndex = records.findIndex(
				(record) =>
					record.id === "err-quit" &&
					record.type === "response" &&
					record.command === "new_session" &&
					record.success === false &&
					record.error === "new session boom",
			);
			const exitIndex = records.findIndex((record) => record.type === "exit");
			expect(errorIndex).toBeGreaterThanOrEqual(0);
			expect(errorIndex).toBeLessThan(exitIndex);
			expect(runtimeHost.dispose).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("waits for a command that arrives before an idle shutdown request is processed", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			rpcIo.outputLines.push(`${JSON.stringify({ type: "exit" })}\n`);
		}) as never);
		let requestShutdown: (() => void) | undefined;
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(nycode) => {
					nycode.on("session_start", (_event, ctx) => {
						requestShutdown = () => ctx.shutdown();
					});
					nycode.registerCommand("slow", {
						handler: async () => {
							await sleep(50);
						},
					});
				},
			]),
		});

		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			// The idle check is scheduled for the next tick; the command starts before it runs.
			requestShutdown!();
			lineHandler(JSON.stringify({ id: "s", type: "prompt", message: "/slow" }));
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(1));
			const types = parseOutputLines(rpcIo.outputLines).map((line) => (line.id === "s" ? "response" : line.type));
			expect(types.filter((type) => type === "response" || type === "exit")).toEqual(["response", "exit"]);
		} finally {
			await cleanup();
		}
	});
});

describe("RPC shutdown triggers", () => {
	// Earlier tests leave RPC instances listening (process.exit never runs). Detach every signal and
	// stdin "end" listener so emitted triggers reach only this test's instance, then restore them.
	const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];
	let savedSignalListeners: Array<[NodeJS.Signals, NodeJS.SignalsListener[]]> = [];
	let savedEndListeners: Array<() => void> = [];

	beforeEach(() => {
		savedSignalListeners = signals.map((signal) => [signal, process.listeners(signal)]);
		savedEndListeners = process.stdin.listeners("end") as Array<() => void>;
		for (const signal of signals) process.removeAllListeners(signal);
		process.stdin.removeAllListeners("end");
	});

	afterEach(() => {
		for (const signal of signals) process.removeAllListeners(signal);
		process.stdin.removeAllListeners("end");
		for (const [signal, listeners] of savedSignalListeners) {
			for (const listener of listeners) process.on(signal, listener);
		}
		for (const listener of savedEndListeners) process.stdin.on("end", listener);
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
		vi.restoreAllMocks();
	});

	async function startWithSlowDispose() {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);
		const started = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
		let finishDispose = () => {};
		const disposeFinished = new Promise<void>((resolve) => {
			finishDispose = resolve;
		});
		vi.mocked(started.runtimeHost.dispose).mockImplementation(() => disposeFinished);
		return { ...started, exitSpy, finishDispose };
	}

	// fcatuhe's report on #11599: Paseo closes stdin and sends SIGTERM together.
	it("lets a shutdown started by stdin EOF finish when one SIGTERM follows", async () => {
		const { runtimeHost, exitSpy, finishDispose, cleanup } = await startWithSlowDispose();
		try {
			process.stdin.emit("end");
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			// Without a listener, a real SIGTERM would kill the process mid-dispose.
			expect(process.listenerCount("SIGTERM")).toBe(1);
			process.emit("SIGTERM");
			await sleep(10);
			expect(exitSpy).not.toHaveBeenCalled();

			finishDispose();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
			expect(exitSpy).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("lets a shutdown started by SIGTERM finish when stdin EOF follows", async () => {
		const { runtimeHost, exitSpy, finishDispose, cleanup } = await startWithSlowDispose();
		try {
			process.emit("SIGTERM");
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			process.stdin.emit("end");
			await sleep(10);
			expect(exitSpy).not.toHaveBeenCalled();

			finishDispose();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(143));
			expect(exitSpy).toHaveBeenCalledTimes(1);
			expect(runtimeHost.dispose).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	// On Windows, dispose() kills a running `bash` command with an asynchronous taskkill, which lost the
	// race with process.exit and left the command's processes running.
	it("kills tracked shell trees after dispose on stdin EOF", async () => {
		vi.mocked(killTrackedDetachedChildren).mockClear();
		const { runtimeHost, exitSpy, finishDispose, cleanup } = await startWithSlowDispose();
		try {
			process.stdin.emit("end");
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			expect(killTrackedDetachedChildren).not.toHaveBeenCalled();

			finishDispose();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
			expect(killTrackedDetachedChildren).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("exits at once on a repeated signal during shutdown", async () => {
		const { runtimeHost, exitSpy, cleanup } = await startWithSlowDispose();
		try {
			process.stdin.emit("end");
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			process.emit("SIGTERM");
			process.emit("SIGTERM");
			expect(exitSpy).toHaveBeenCalledTimes(1);
			expect(exitSpy).toHaveBeenCalledWith(143);
		} finally {
			await cleanup();
		}
	});
	// Audit 26: a JSON line that is not an object used to throw inside the error handler and crash the process.
	it("answers a non-object JSON line with an error and keeps serving", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
		try {
			for (const line of ["null", "42", '"text"', "[1]"]) lineHandler(line);
			lineHandler(JSON.stringify({ id: "s1", type: "get_state" }));
			await vi.waitFor(() => {
				const records = parseOutputLines(rpcIo.outputLines);
				expect(records.filter((record) => record.command === "parse" && record.success === false)).toHaveLength(4);
				expect(records.some((record) => record.id === "s1" && record.success === true)).toBe(true);
			});
		} finally {
			await cleanup();
		}
	});

	// An input line over the reader's limit is dropped by the reader; the client is told and the next line is served.
	it("limits the input line length and answers an oversized line with a parse error", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
		try {
			expect(rpcIo.readerOptions?.maxLineChars).toBe(MAX_INPUT_LINE_CHARS);
			rpcIo.readerOptions?.onOverflow?.(MAX_INPUT_LINE_CHARS);
			lineHandler(JSON.stringify({ id: "s2", type: "get_state" }));
			await vi.waitFor(() => {
				const records = parseOutputLines(rpcIo.outputLines);
				expect(records).toContainEqual(
					expect.objectContaining({
						type: "response",
						command: "parse",
						success: false,
						error: expect.stringContaining("exceeds"),
					}),
				);
				expect(records.some((record) => record.id === "s2" && record.success === true)).toBe(true);
			});
		} finally {
			await cleanup();
		}
	});

	it("runs commands sent after a session switch only once the switch finished", async () => {
		const { lineHandler, runtimeHost, cleanup } = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
		let finishSwitch = () => {};
		vi.mocked(runtimeHost.newSession).mockImplementation(
			() =>
				new Promise((resolve) => {
					finishSwitch = () => resolve({ cancelled: true });
				}),
		);
		try {
			lineHandler(JSON.stringify({ id: "n1", type: "new_session" }));
			lineHandler(JSON.stringify({ id: "g1", type: "get_state" }));
			await sleep(20);
			expect(parseOutputLines(rpcIo.outputLines).some((record) => record.id === "g1")).toBe(false);
			finishSwitch();
			await vi.waitFor(() => {
				const ids = parseOutputLines(rpcIo.outputLines)
					.filter((record) => record.type === "response")
					.map((record) => record.id);
				expect(ids).toEqual(["n1", "g1"]);
			});
		} finally {
			await cleanup();
		}
	});

	it("ignores input lines once shutdown started", async () => {
		const { lineHandler, runtimeHost, finishDispose, cleanup } = await startWithSlowDispose();
		try {
			process.stdin.emit("end");
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			lineHandler(JSON.stringify({ id: "late", type: "get_state" }));
			await sleep(20);
			expect(parseOutputLines(rpcIo.outputLines).some((record) => record.id === "late")).toBe(false);
			finishDispose();
		} finally {
			await cleanup();
		}
	});
});

// Audit finding 21: opt-in event frame cap.
describe("RPC set_frame_limit", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	it("rejects a cap below the minimum and caps events once set, never responses", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: true, responseDelayMs: 0 });
		try {
			lineHandler(JSON.stringify({ id: "f0", type: "set_frame_limit", maxBytes: 10 }));
			lineHandler(JSON.stringify({ id: "f1", type: "set_frame_limit", maxBytes: 16_384 }));
			await vi.waitFor(() => {
				const responses = parseOutputLines(rpcIo.outputLines).filter((line) => line.type === "response");
				expect(responses.map((r) => [r.id, r.success])).toEqual([
					["f0", false],
					["f1", true],
				]);
			});
			const big = "x".repeat(100_000);
			lineHandler(JSON.stringify({ id: "p1", type: "prompt", message: big }));
			await vi.waitFor(() =>
				expect(parseOutputLines(rpcIo.outputLines).some((line) => line.type === "agent_end")).toBe(true),
			);
			const lines = rpcIo.outputLines.flatMap((line) => line.split("\n")).filter(Boolean);
			for (const line of lines) expect(Buffer.byteLength(line) + 1).toBeLessThanOrEqual(16_384);
			const userStart = parseOutputLines(rpcIo.outputLines).find(
				(line) =>
					line.type === "message_start" && (line as { message?: { role?: string } }).message?.role === "user",
			);
			expect(userStart?.truncatedFrame).toBe(true);
		} finally {
			await cleanup();
		}
	});
});
