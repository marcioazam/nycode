import { afterEach, describe, expect, it, vi } from "vitest";
import { runRpcMode } from "../../../../src/modes/rpc/rpc-mode.ts";
import { MAX_LIVE_WAITERS, MAX_WAIT_MS, RpcWaiters } from "../../../../src/modes/rpc/rpc-wait.ts";
import { createTestExtensionsResult } from "../../../session-builders/session-builders.ts";
import { createRpcHarness, type RpcHarness } from "./rpc-harness.ts";

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../../../../src/core/lifecycle/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));
vi.mock("../../../../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));
vi.mock("../../../../src/modes/rpc/jsonl.js", () => ({
	attachJsonlLineReader: vi.fn((_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
		rpcIo.lineHandler = onLine;
		return () => {};
	}),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

type Line = Record<string, unknown>;
const lines = (): Line[] =>
	rpcIo.outputLines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Line);
const waitResponse = (id: string): Line | undefined =>
	lines().find((line) => line.type === "response" && line.id === id);

async function start(options: Parameters<typeof createRpcHarness>[0]): Promise<{
	send: (command: object) => void;
	harness: RpcHarness;
}> {
	rpcIo.outputLines = [];
	rpcIo.lineHandler = undefined;
	const harness = await createRpcHarness(options);
	void runRpcMode(harness.runtimeHost);
	await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());
	const handler = rpcIo.lineHandler!;
	return { send: (command) => handler(JSON.stringify(command)), harness };
}

afterEach(() => {
	vi.useRealTimers();
	rpcIo.outputLines = [];
	rpcIo.lineHandler = undefined;
});

describe("RPC wait", () => {
	it("answers at once when the agent is idle", async () => {
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 0 });
		try {
			send({ id: "w", type: "wait" });
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			expect(waitResponse("w")).toMatchObject({ command: "wait", success: true, data: { timedOut: false } });
		} finally {
			await harness.cleanup();
		}
	});

	it("holds the response until the run ends", async () => {
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 200 });
		try {
			send({ id: "p", type: "prompt", message: "go" });
			send({ id: "w", type: "wait" });
			await vi.waitFor(() => expect(waitResponse("p")).toBeDefined());
			expect(waitResponse("w")).toBeUndefined();
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			expect(waitResponse("w")).toMatchObject({ success: true, data: { timedOut: false } });
			const order = lines().map((line) => (line.type === "response" ? `response:${line.id}` : line.type));
			expect(order.indexOf("agent_end")).toBeGreaterThanOrEqual(0);
			expect(order.indexOf("response:w")).toBeGreaterThan(order.indexOf("agent_end"));
		} finally {
			await harness.cleanup();
		}
	});

	it("times out with timedOut: true while the run continues", async () => {
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 600 });
		try {
			send({ id: "p", type: "prompt", message: "go" });
			send({ id: "w", type: "wait", timeoutMs: 40 });
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			expect(waitResponse("w")).toMatchObject({ success: true, data: { timedOut: true } });
			expect(lines().some((line) => line.type === "agent_end")).toBe(false);
		} finally {
			await harness.cleanup();
		}
	});

	it("rejects a timeoutMs that is not a non-negative number", async () => {
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 0 });
		try {
			send({ id: "w", type: "wait", timeoutMs: "soon" });
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			expect(waitResponse("w")).toMatchObject({ success: false });
		} finally {
			await harness.cleanup();
		}
	});

	it("answers when an extension interaction is pending", async () => {
		const extensionsResult = await createTestExtensionsResult([
			(nycode) => {
				nycode.registerCommand("ask", {
					handler: async (_args, ctx) => {
						await ctx.ui.confirm("Sure?", "Proceed?");
					},
				});
			},
		]);
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 0, extensionsResult });
		try {
			send({ id: "p", type: "prompt", message: "/ask" });
			send({ id: "w", type: "wait" });
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			expect(waitResponse("w")).toMatchObject({ success: true, data: { timedOut: false } });
			const request = lines().find((line) => line.type === "extension_ui_request");
			expect(request).toMatchObject({ method: "confirm" });
			send({ type: "extension_ui_response", id: request?.id, confirmed: true });
			await vi.waitFor(() => expect(harness.runtimeHost.session.isIdle).toBe(true));
		} finally {
			await harness.cleanup();
		}
	});
});

describe("RPC wait under load and shutdown", () => {
	it("refuses a wait above the live cap with an error and keeps the earlier waits pending", async () => {
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 400 });
		try {
			send({ id: "p", type: "prompt", message: "go" });
			await vi.waitFor(() => expect(waitResponse("p")).toBeDefined());
			for (let i = 0; i < MAX_LIVE_WAITERS; i++) send({ id: `w${i}`, type: "wait" });
			send({ id: "over", type: "wait" });
			await vi.waitFor(() => expect(waitResponse("over")).toBeDefined());
			expect(waitResponse("over")).toMatchObject({ command: "wait", success: false });
			expect(waitResponse("w0")).toBeUndefined();
			await vi.waitFor(() => expect(waitResponse(`w${MAX_LIVE_WAITERS - 1}`)).toBeDefined());
			expect(waitResponse("w0")).toMatchObject({ success: true, data: { timedOut: false } });
		} finally {
			await harness.cleanup();
		}
	});

	it("answers a pending wait when the process shuts down", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 5000 });
		try {
			send({ id: "p", type: "prompt", message: "go" });
			await vi.waitFor(() => expect(waitResponse("p")).toBeDefined());
			send({ id: "w", type: "wait" });
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(waitResponse("w")).toBeUndefined();
			process.stdin.emit("end");
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined(), { timeout: 1000 });
			expect(waitResponse("w")).toMatchObject({ success: true, data: { timedOut: false } });
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalled());
		} finally {
			exitSpy.mockRestore();
			await harness.cleanup();
		}
	});

	it("does not hold an extension shutdown request behind a pending wait", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		let requestShutdown: (() => void) | undefined;
		const extensionsResult = await createTestExtensionsResult([
			(nycode) => {
				nycode.on("session_start", (_event, ctx) => {
					requestShutdown = () => ctx.shutdown();
				});
			},
		]);
		const { send, harness } = await start({ withAuth: true, responseDelayMs: 200, extensionsResult });
		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			send({ id: "p", type: "prompt", message: "go" });
			await vi.waitFor(() => expect(waitResponse("p")).toBeDefined());
			send({ id: "w", type: "wait" });
			await new Promise((resolve) => setTimeout(resolve, 20));
			requestShutdown?.();
			await vi.waitFor(() => expect(waitResponse("w")).toBeDefined());
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
		} finally {
			exitSpy.mockRestore();
			await harness.cleanup();
		}
	});
});

describe("RpcWaiters", () => {
	it("counts live waiters and drops them on release", () => {
		const waiters = new RpcWaiters();
		void waiters.wait(undefined);
		void waiters.wait(undefined);
		expect(waiters.size).toBe(2);
		waiters.release();
		expect(waiters.size).toBe(0);
	});

	it("caps the wait at 60 s however large timeoutMs is", async () => {
		vi.useFakeTimers();
		const waiters = new RpcWaiters();
		const done = vi.fn();
		void waiters.wait(10 * MAX_WAIT_MS).then(done);
		await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 1);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toHaveBeenCalledWith({ timedOut: true });
	});

	it("release answers every waiter with timedOut: false", async () => {
		const waiters = new RpcWaiters();
		const first = waiters.wait(undefined);
		const second = waiters.wait(5);
		waiters.release();
		expect(await Promise.all([first, second])).toEqual([{ timedOut: false }, { timedOut: false }]);
	});
});
