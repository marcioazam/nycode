// W2-U8: Windows tree termination uses the trusted System32 taskkill, never a bare name searched in cwd/PATH.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StdioTransport } from "../../src/index.ts";

const { spawnMock, crossSpawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), crossSpawnMock: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
}));
vi.mock("cross-spawn", () => ({ default: crossSpawnMock }));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

function fakeServerChild() {
	const child = new EventEmitter() as EventEmitter & {
		pid: number;
		exitCode: number | null;
		signalCode: string | null;
		stdout: EventEmitter;
		stderr: EventEmitter;
		stdin: { end(): void; on(): void };
		kill(): boolean;
	};
	const stdout = new EventEmitter();
	const stderr = new EventEmitter();
	Object.assign(child, {
		pid: 4321,
		exitCode: null,
		signalCode: null,
		stdout,
		stderr,
		stdin: {
			on: () => {},
			end: () => setImmediate(() => child.emit("close", 0, null)),
		},
		kill: () => true,
	});
	setImmediate(() => child.emit("spawn"));
	return child;
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	spawnMock.mockReset();
	crossSpawnMock.mockReset();
	if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
});

describe("StdioTransport Windows taskkill", () => {
	it("kills the tree through %SystemRoot%\\System32\\taskkill.exe", async () => {
		setPlatform("win32");
		vi.stubEnv("SystemRoot", "D:\\WinRoot");
		crossSpawnMock.mockImplementation(() => fakeServerChild());
		spawnMock.mockImplementation(() => new EventEmitter());

		const transport = new StdioTransport({ command: "server.cmd", closeTimeoutMs: 100 });
		await transport.start();
		await transport.close();

		expect(spawnMock).toHaveBeenCalled();
		expect(spawnMock.mock.calls[0]?.[0]).toBe(win32.join("D:\\WinRoot", "System32", "taskkill.exe"));
		expect(spawnMock.mock.calls[0]?.[1]).toEqual(["/pid", "4321", "/T", "/F"]);
		expect(spawnMock.mock.calls[0]?.[2]).toMatchObject({ stdio: "ignore", windowsHide: true });
	});
});
