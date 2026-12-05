// W2-U3: stopRun on Windows kills the tree with taskkill /F /T /PID by absolute path (process.kill of a
// group throws there), and on macOS a detected run's descendants are collected with `ps` because /proc
// does not exist. Platform, spawn and kill are injected; no Windows or macOS machine is needed.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunRegistry } from "../../../src/extensions/run/registry.ts";
import { stopRun, treeFromPsOutput } from "../../../src/extensions/run/shell.ts";

const { spawnMock, execFileMock } = vi.hoisted(() => ({
	spawnMock: vi.fn(),
	execFileMock: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
	execFile: execFileMock,
}));
vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
	execFile: execFileMock,
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

function makeSpawnedChild(): object {
	const child = new EventEmitter();
	return child;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("extensions/run stopRun platform branches (W2-U3)", () => {
	beforeEach(() => {
		spawnMock.mockReset();
		spawnMock.mockImplementation(() => makeSpawnedChild());
		execFileMock.mockReset();
		vi.spyOn(process, "kill").mockReturnValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	});

	it("win32: SIGTERM/SIGKILL stages call taskkill /F /T /PID by absolute path, never a negative pid", async () => {
		setPlatform("win32");
		const reg = new RunRegistry();
		const rec = reg.add({ name: "w", command: "ping -t localhost", cwd: "/tmp", pid: 4321, pgid: 4321 });

		expect(stopRun(reg, rec, { termMs: 15, killMs: 15 })).toBe("stopping");
		await sleep(60);
		reg.finish(rec, {});

		const killCalls = vi.mocked(process.kill).mock.calls;
		expect(killCalls.every(([target]) => typeof target === "number" && target > 0)).toBe(true);

		const taskkill = spawnMock.mock.calls.find((call) => String(call[0]).toLowerCase().includes("taskkill.exe"));
		expect(taskkill).toBeDefined();
		expect(String(taskkill?.[0])).toMatch(/system32[\\/]taskkill\.exe$/i);
		expect(taskkill?.[1]).toEqual(["/F", "/T", "/PID", "4321"]);
	});

	it("win32: the SIGINT stage kills the tree with taskkill while the root is alive, never process.kill", () => {
		// process.kill(pid, "SIGINT") is TerminateProcess on Windows: the root dies before the
		// SIGTERM/SIGKILL stages run taskkill /F /T, and taskkill can no longer walk the tree from
		// a dead root, so grandchildren survive. The SIGINT stage must kill the tree itself.
		setPlatform("win32");
		const reg = new RunRegistry();
		const rec = reg.add({ name: "w", command: "x", cwd: "/tmp", pid: 4321, pgid: 4321 });

		stopRun(reg, rec, { termMs: 10_000, killMs: 10_000 });
		// repeat stop takes the same SIGINT path and must not process.kill either
		expect(stopRun(reg, rec, { termMs: 10_000, killMs: 10_000 })).toBe("stopping");
		expect(vi.mocked(process.kill).mock.calls).toEqual([]);
		const taskkill = spawnMock.mock.calls.find((call) => String(call[0]).toLowerCase().includes("taskkill.exe"));
		expect(taskkill).toBeDefined();
		expect(String(taskkill?.[0])).toMatch(/system32[\\/]taskkill\.exe$/i);
		expect(taskkill?.[1]).toEqual(["/F", "/T", "/PID", "4321"]);
		reg.finish(rec, {});
	});

	it("linux: the shell's process group is signalled with the negative pgid", () => {
		setPlatform("linux");
		const reg = new RunRegistry();
		const rec = reg.add({ name: "l", command: "x", cwd: "/tmp", pid: 4321, pgid: 4321 });

		stopRun(reg, rec, { termMs: 10_000, killMs: 10_000 });
		expect(vi.mocked(process.kill).mock.calls).toEqual([[-4321, "SIGINT"]]);
		reg.finish(rec, {});
	});

	it("darwin: a detected run's descendants from `ps` are signalled at the SIGTERM stage", async () => {
		setPlatform("darwin");
		execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: object, cb: unknown) => {
			const callback = cb as (error: Error | null, stdout: string) => void;
			// root 100 with child 200 and grandchild 300; 999 unrelated
			callback(null, "  100     1\n  200   100\n  300   200\n  999     1\n");
			return new EventEmitter();
		});
		const reg = new RunRegistry();
		const rec = reg.add({ name: "d", command: "x", cwd: "/tmp", pid: 100, detected: true, repeatable: false });

		stopRun(reg, rec, { termMs: 30, killMs: 10_000 });
		await sleep(80);
		reg.finish(rec, {});

		const signalled = vi.mocked(process.kill).mock.calls.map(([target]) => target);
		expect(signalled).toContain(200);
		expect(signalled).toContain(300);
		expect(signalled).not.toContain(999);
	});

	it("treeFromPsOutput walks pid/ppid links transitively and stays finite on cycles", () => {
		const out = treeFromPsOutput(100, "  100     1\n  200   100\n  300   200\n  400   300\n  999     1\n");
		expect(out).toEqual([100, 200, 300, 400]);
	});
});
