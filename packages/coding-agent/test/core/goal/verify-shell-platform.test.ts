// W2-U6: the /goal verify command runs through the platform shell of getShellConfig instead of a fixed
// `sh`, hides the console window and is not detached on win32 (a detached console window of its own),
// and the timeout/abort kill goes through killProcessTree (taskkill /F /T on Windows, where killing a
// process group throws). Platform and spawn are injected for the win32 cases; Linux runs the real shell.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVerifyCommand, trustVerifyCommand } from "../../../src/core/goal/verify.ts";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => {
	const original = await importOriginal<typeof ChildProcess>();
	return { ...original, spawn: spawnMock };
});
vi.mock("child_process", async (importOriginal) => {
	const original = await importOriginal<typeof ChildProcess>();
	return { ...original, spawn: spawnMock };
});

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

const tempDirs: string[] = [];
function temp(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeFakeChild(pid: number): EventEmitter & {
	pid: number;
	stdout: EventEmitter;
	stderr: EventEmitter;
	stdin: EventEmitter & { end(): void };
} {
	const child = new EventEmitter();
	return Object.assign(child, {
		pid,
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
		stdin: Object.assign(new EventEmitter(), { end: () => {} }),
	}) as EventEmitter & {
		pid: number;
		stdout: EventEmitter;
		stderr: EventEmitter;
		stdin: EventEmitter & { end(): void };
	};
}

describe("goal verify platform shell (W2-U6)", () => {
	beforeEach(() => {
		spawnMock.mockReset();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
		delete process.env.ProgramFiles;
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) rmSync(dir, { recursive: true, force: true });
		}
	});

	it("win32: spawns the getShellConfig shell not-detached with windowsHide, command in the env transport", async () => {
		setPlatform("win32");
		// platform is injected on Linux: getShellConfig builds `<pf>\Git\bin\bash.exe`, a single
		// filename component here, so the file is written at that literal backslash path.
		const pf = temp("verify-pf-");
		const bashPath = `${pf}\\Git\\bin\\bash.exe`;
		writeFileSync(bashPath, "");
		process.env.ProgramFiles = pf;

		const child = makeFakeChild(5150);
		spawnMock.mockImplementation(() => child);
		const agentDir = temp("verify-agent-");
		const cwd = temp("verify-cwd-");
		const command = "echo verify-ok";
		trustVerifyCommand(cwd, command, agentDir);

		const outcomePromise = runVerifyCommand(command, cwd, { agentDir });
		await new Promise((resolve) => setImmediate(resolve));
		expect(spawnMock).toHaveBeenCalledTimes(1);
		const [shell, args, options] = spawnMock.mock.calls[0] as [string, string[], Record<string, unknown>];
		expect(shell).toBe(bashPath);
		expect(args).not.toContain(command);
		expect(options).toMatchObject({ cwd, detached: false, windowsHide: true });
		expect((options.env as NodeJS.ProcessEnv | undefined)?.NYCODE_BASH_COMMAND).toBe(command);

		child.emit("close", 0);
		const outcome = await outcomePromise;
		expect(outcome.kind).toBe("passed");
	});

	it("win32: a timeout kills the tree with taskkill /F /T /PID instead of a process group", async () => {
		setPlatform("win32");
		const pf = temp("verify-pf-");
		writeFileSync(`${pf}\\Git\\bin\\bash.exe`, "");
		process.env.ProgramFiles = pf;

		const child = makeFakeChild(5150);
		spawnMock.mockImplementation(() => child);
		const killSpy = vi.spyOn(process, "kill").mockReturnValue(true);
		const agentDir = temp("verify-agent-");
		const cwd = temp("verify-cwd-");
		const command = "echo verify-ok";
		trustVerifyCommand(cwd, command, agentDir);

		const outcomePromise = runVerifyCommand(command, cwd, { agentDir, timeoutMs: 25 });
		await vi.waitFor(() => {
			const taskkill = spawnMock.mock.calls.find((call) => String(call[0]).toLowerCase().includes("taskkill.exe"));
			expect(taskkill).toBeDefined();
			expect(taskkill?.[1]).toEqual(["/F", "/T", "/PID", "5150"]);
		});
		expect(killSpy.mock.calls.every(([target]) => typeof target !== "number" || target > 0)).toBe(true);
		child.emit("close", null);
		const outcome = await outcomePromise;
		expect(outcome).toMatchObject({ kind: "failed", timedOut: true });
	});

	it("linux: a trusted command passes through the real shell", async () => {
		const original = await vi.importActual<typeof ChildProcess>("node:child_process");
		spawnMock.mockImplementation(((...args: Parameters<typeof original.spawn>) =>
			original.spawn(...args)) as typeof original.spawn);
		const agentDir = temp("verify-agent-");
		const cwd = temp("verify-cwd-");
		const command = "echo verify-ok";
		trustVerifyCommand(cwd, command, agentDir);

		const outcome = await runVerifyCommand(command, cwd, { agentDir });
		expect(outcome).toMatchObject({ kind: "passed" });
		if (outcome.kind === "passed") expect(outcome.outputExcerpt).toContain("verify-ok");
	}, 15_000);

	it("linux: a timeout kills the process group and nothing survives", async () => {
		const original = await vi.importActual<typeof ChildProcess>("node:child_process");
		spawnMock.mockImplementation(((...args: Parameters<typeof original.spawn>) =>
			original.spawn(...args)) as typeof original.spawn);
		const agentDir = temp("verify-agent-");
		const cwd = temp("verify-cwd-");
		const marker = join(cwd, "survived.txt");
		// A grandchild in the shell's process group; only a group kill keeps it from writing the marker.
		const command = `(sleep 1; echo x > ${marker}) & sleep 30`;
		trustVerifyCommand(cwd, command, agentDir);

		const outcome = await runVerifyCommand(command, cwd, { agentDir, timeoutMs: 200 });
		expect(outcome).toMatchObject({ kind: "failed", timedOut: true });
		await new Promise((resolve) => setTimeout(resolve, 1200));
		expect(existsSync(marker)).toBe(false);
	}, 15_000);
});
