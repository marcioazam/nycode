// W2-U4: execCommand, the LSP client and the DAP client spawn through `spawnProcess` (cross-spawn on
// win32, so `.cmd` shims of npm-installed servers start), each with `windowsHide: true`, and the LSP
// termination kills the process tree on Windows because cross-spawn wraps `.cmd` in cmd.exe. Platform
// and both spawn backends are injected; no Windows machine is needed.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execCommand } from "../../src/core/exec/exec.ts";
import { DapClient } from "../../src/extensions/dap/client.ts";
import type { PathPlaceholders } from "../../src/extensions/lsp/_shared/types.ts";
import { LspClient } from "../../src/extensions/lsp/client.ts";
import { DiagnosticsStore } from "../../src/extensions/lsp/diagnostics.ts";
import { terminateChild } from "../../src/extensions/lsp/process.ts";

const { spawnMock, crossSpawnMock } = vi.hoisted(() => ({
	spawnMock: vi.fn(),
	crossSpawnMock: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
}));
vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
}));
vi.mock("cross-spawn", () => ({ default: crossSpawnMock }));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function testPlaceholders(root: string): PathPlaceholders {
	return {
		workspace: root,
		root,
		file: join(root, "f.ts"),
		relFile: "f.ts",
		dir: root,
		relDir: ".",
		config: join(root, "lsp.json"),
		configDir: root,
	};
}

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

interface FakeStreams {
	stdout: EventEmitter & { destroy(): void };
	stderr: EventEmitter & { destroy(): void };
	stdin: EventEmitter & {
		write(data: string | Buffer, encodingOrCb?: unknown, cb?: unknown): boolean;
		end(): void;
		writable: boolean;
		destroyed: boolean;
		writableEnded: boolean;
		destroy(): void;
	};
}

/** A child process double: pipes as emitters, `close` emitted on demand, stdin writes captured. */
function makeFakeChild(
	pid = 12345,
): EventEmitter & FakeStreams & { pid: number; exitCode: null; signalCode: null; kill(): boolean } {
	const child = new EventEmitter();
	const stdout = Object.assign(new EventEmitter(), { destroy: () => {} });
	const stderr = Object.assign(new EventEmitter(), { destroy: () => {} });
	const stdin = Object.assign(new EventEmitter(), {
		write: (_data: string | Buffer, encodingOrCb?: unknown, cb?: unknown) => {
			const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
			if (typeof callback === "function") (callback as () => void)();
			return true;
		},
		end: () => {},
		writable: true,
		destroyed: false,
		writableEnded: false,
		destroy: () => {},
	});
	return Object.assign(child, {
		pid,
		stdout,
		stderr,
		stdin,
		exitCode: null,
		signalCode: null,
		kill: () => true,
	}) as EventEmitter & FakeStreams & { pid: number; exitCode: null; signalCode: null; kill(): boolean };
}

type FakeChild = ReturnType<typeof makeFakeChild>;

/** A fake child that answers the LSP `initialize` request, so the client handshake completes. */
function makeLspAwareChild(pid = 12345): FakeChild {
	const child = makeFakeChild(pid);
	let buffer = "";
	child.stdin.write = (data: string | Buffer, encodingOrCb?: unknown, cb?: unknown) => {
		buffer += data.toString();
		for (;;) {
			const header = /Content-Length: (\d+)\r\n\r\n/.exec(buffer);
			if (!header || header.index !== 0) break;
			const start = header[0].length;
			const length = Number(header[1]);
			if (buffer.length < start + length) break;
			const body = buffer.slice(start, start + length);
			buffer = buffer.slice(start + length);
			const message = JSON.parse(body) as { id?: number | string; method?: string };
			if (message.method === "initialize") {
				const result = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
				const payload = `Content-Length: ${Buffer.byteLength(result)}\r\n\r\n${result}`;
				setImmediate(() => child.stdout.emit("data", Buffer.from(payload)));
			}
		}
		const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
		if (typeof callback === "function") (callback as () => void)();
		return true;
	};
	return child;
}

const close = (child: FakeChild, code: number): void => {
	setImmediate(() => {
		child.stdout.emit("end");
		child.stderr.emit("end");
		child.emit("exit", code, null);
		child.emit("close", code);
	});
};

describe("W2-U4: win32 spawns go through cross-spawn with windowsHide", () => {
	beforeEach(() => {
		spawnMock.mockReset();
		crossSpawnMock.mockReset();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	});

	it("execCommand uses cross-spawn on win32 and node spawn elsewhere", async () => {
		setPlatform("win32");
		crossSpawnMock.mockImplementation(() => {
			const child = makeFakeChild();
			close(child, 0);
			return child;
		});
		const win = await execCommand("server.cmd", ["--flag"], "/tmp");
		expect(win.code).toBe(0);
		expect(crossSpawnMock).toHaveBeenCalledTimes(1);
		expect(crossSpawnMock.mock.calls[0]?.[0]).toBe("server.cmd");
		expect(crossSpawnMock.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true, shell: false });
		expect(spawnMock).not.toHaveBeenCalled();

		setPlatform("linux");
		crossSpawnMock.mockClear();
		spawnMock.mockImplementation(() => {
			const child = makeFakeChild();
			close(child, 0);
			return child;
		});
		const linux = await execCommand("server", ["--flag"], "/tmp");
		expect(linux.code).toBe(0);
		expect(spawnMock).toHaveBeenCalledTimes(1);
		expect(crossSpawnMock).not.toHaveBeenCalled();
	});

	it("DapClient spawns through cross-spawn with windowsHide on win32", () => {
		setPlatform("win32");
		crossSpawnMock.mockImplementation(() => makeFakeChild());
		const client = new DapClient("adapter.cmd", ["--port", "0"], "/tmp");
		expect(crossSpawnMock).toHaveBeenCalledTimes(1);
		expect(crossSpawnMock.mock.calls[0]?.[0]).toBe("adapter.cmd");
		expect(crossSpawnMock.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true });
		expect(spawnMock).not.toHaveBeenCalled();
		client.kill();
	});

	it("LspClient spawns through cross-spawn with windowsHide on win32", async () => {
		setPlatform("win32");
		crossSpawnMock.mockImplementation(() => makeLspAwareChild());
		const client = new LspClient(
			{ id: "fake", bin: process.execPath },
			"/tmp",
			{ id: "fake", bin: process.execPath, args: [], cwd: "/tmp", placeholders: testPlaceholders("/tmp") },
			new DiagnosticsStore(),
		);
		await client.ensureStarted();
		expect(crossSpawnMock).toHaveBeenCalledTimes(1);
		expect(crossSpawnMock.mock.calls[0]?.[2]).toMatchObject({ windowsHide: true, shell: false });
		expect(spawnMock).not.toHaveBeenCalled();
		await client.shutdown();
	});

	it("terminateChild kills the process tree with taskkill on win32", () => {
		setPlatform("win32");
		spawnMock.mockImplementation(() => new EventEmitter());
		const child = makeFakeChild(777);
		terminateChild(child as unknown as Parameters<typeof terminateChild>[0], 20);
		const taskkill = spawnMock.mock.calls.find((call) => String(call[0]).toLowerCase().includes("taskkill.exe"));
		expect(taskkill).toBeDefined();
		expect(taskkill?.[1]).toEqual(["/F", "/T", "/PID", "777"]);
	});

	it("terminateChild keeps the staged SIGTERM then SIGKILL off Windows", async () => {
		setPlatform("linux");
		const child = makeFakeChild(777);
		const signals: Array<string | undefined> = [];
		child.kill = (signal?: string) => {
			signals.push(signal);
			return true;
		};
		terminateChild(child as unknown as Parameters<typeof terminateChild>[0], 15);
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(spawnMock.mock.calls.filter((call) => String(call[0]).includes("taskkill"))).toEqual([]);
	});
});
