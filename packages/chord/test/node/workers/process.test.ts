// Tests of worker processes (slice 10 §3): forked with their output piped (the stderr tail kept), the link made at the
// fork (an early frame queued), control messages told, the whole tree killed, and the link closed at the exit before
// the exit is told.

import type * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromWorker } from "../../../src/node/workers/coordination/control.ts";
import { WorkerProcess } from "../../../src/node/workers/process.ts";
import { until } from "./support.ts";

const forkOverride: { next: (() => childProcess.ChildProcess) | undefined } = { next: undefined };

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof childProcess>();
	return {
		...actual,
		fork: (...args: Parameters<typeof actual.fork>) => {
			if (forkOverride.next !== undefined) {
				const fn = forkOverride.next;
				forkOverride.next = undefined;
				return fn();
			}
			return actual.fork(...args);
		},
	};
});

const CHILD = fileURLToPath(new URL("../fixtures/workers/child.ts", import.meta.url));

/** Whether process `pid` lives. */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe("a worker process", () => {
	afterEach(() => {
		forkOverride.next = undefined;
		vi.restoreAllMocks();
	});

	it("pipes its output, keeps its stderr tail, queues an early frame on its link, tells control messages", async () => {
		const output: string[] = [];
		const control: FromWorker[] = [];
		const child = new WorkerProcess(
			{
				entry: CHILD,
				execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
				onOutput: (stream, chunk) => output.push(`${stream}: ${Buffer.from(chunk).toString().trim()}`),
			},
			{ control: (message) => control.push(message), linkLost: () => {}, linkClosed: () => {}, exited: () => {} },
		);
		await until(() => control.length > 0 && output.length >= 2);
		const frames: number[][] = [];
		child.link.onMessage((message) => frames.push([...message]));
		expect(frames).toEqual([[1, 2, 3]]);
		expect(control).toEqual([{ kind: "started" }]);
		expect(child.stderrTail).toBe("an error line\n");
		const grandchild = Number(/grandchild (\d+)/.exec(output.join("\n"))![1]);
		expect(alive(grandchild)).toBe(true);
		const realKill = process.kill.bind(process);
		const killSpy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => realKill(pid, signal));
		child.kill();
		expect(killSpy).toHaveBeenCalledWith(-child.pid, "SIGKILL");
		expect(await child.exited).toEqual({ code: null, signal: "SIGKILL" });
		await until(() => !alive(grandchild));
	});

	it("closes its link at its exit, before the exit is told, as neither a lost nor a closed link", async () => {
		const events: string[] = [];
		const child = new WorkerProcess(
			{
				entry: CHILD,
				execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
				onOutput: () => {},
			},
			{
				control: () => events.push("started"),
				linkLost: () => events.push("link lost"),
				linkClosed: () => events.push("link closed"),
				exited: () => events.push("exited"),
			},
		);
		child.link.onClose(() => events.push("closed"));
		await until(() => events.length > 0);
		// Only the leader ends: its grandchild holds the channel, which closes by itself only once the tree was killed,
		// at the exit.
		process.kill(child.pid, "SIGTERM");
		expect(await child.exited).toEqual({ code: null, signal: "SIGTERM" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(events).toEqual(["started", "closed", "exited"]);
	});

	it("never signals PID 1 or any positive PID when fork fails with pid undefined (S04R3-3)", async () => {
		const fakeChild = Object.assign(new EventEmitter(), {
			pid: undefined,
			stdout: null,
			stderr: null,
			connected: false,
			send: () => false,
			disconnect: () => {},
			kill: vi.fn(() => false),
		});
		// Cast: test double implements only the ChildProcess surface WorkerProcess and ipcLink read.
		forkOverride.next = () => fakeChild as unknown as childProcess.ChildProcess;

		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
		const exitedEvents: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
		const child = new WorkerProcess(
			{ entry: CHILD, onOutput: () => {} },
			{
				control: () => {},
				linkLost: () => {},
				linkClosed: () => {},
				exited: (exit) => exitedEvents.push(exit),
			},
		);

		fakeChild.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
		expect(await child.exited).toEqual({ code: null, signal: null });
		expect(exitedEvents).toEqual([{ code: null, signal: null }]);

		child.kill();
		expect(killSpy).not.toHaveBeenCalled();
	});
});
