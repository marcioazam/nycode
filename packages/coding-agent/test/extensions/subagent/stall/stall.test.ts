// ZCode audit finding 15: the stall clock of background subagent runs (NYCODE_SUBAGENT_STALL_WARN=1). It warns after
// 15 quiet minutes with backoff, real progress resets it, and the background parser stamps progress on real events only.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as bgMod from "../../../../src/extensions/subagent/fleet/background.ts";
import {
	createStallWatch,
	STALL_FIRST_MS,
	type StallRun,
	stallIntervalMs,
	stallText,
	stallWarnEnabled,
} from "../../../../src/extensions/subagent/stall/index.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

const { tmp } = fleetTestEnv("stall-");
const MIN = 60_000;

afterEach(() => {
	vi.useRealTimers();
	bgMod.resetBackgroundRuns();
});

/** A live run with its last progress at `progressAt`, and a watch collecting the warnings it sends. */
function watch(progressAt = 0) {
	const run: StallRun = { id: "bg-1", agent: "Explore", state: "running", live: true, progressAt };
	const warnings: number[] = [];
	const stall = createStallWatch(
		() => [run],
		(_run, quietMs) => warnings.push(quietMs),
	);
	return { run, warnings, stall };
}

describe("stall clock", () => {
	it("is off unless the flag is 1", () => {
		expect(stallWarnEnabled({})).toBe(false);
		expect(stallWarnEnabled({ NYCODE_SUBAGENT_STALL_WARN: "1" })).toBe(true);
	});

	it("backs off 15 min, 30 min, 1 h, 2 h, then every 4 h", () => {
		expect([0, 1, 2, 3, 4, 9].map(stallIntervalMs)).toEqual([15, 30, 60, 120, 240, 240].map((m) => m * MIN));
	});

	it("warns after 15 quiet minutes, then on the backoff schedule", () => {
		vi.useFakeTimers({ now: 0 });
		const { warnings, stall } = watch();
		stall.arm();
		vi.advanceTimersByTime(STALL_FIRST_MS - 1);
		expect(warnings).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(warnings).toEqual([15 * MIN]);
		vi.advanceTimersByTime(30 * MIN);
		vi.advanceTimersByTime(60 * MIN);
		expect(warnings).toEqual([15 * MIN, 45 * MIN, 105 * MIN]);
		stall.stop();
	});

	it("restarts the count on real progress, even when the next warning was hours away", () => {
		vi.useFakeTimers({ now: 0 });
		const { run, warnings, stall } = watch();
		stall.arm();
		vi.advanceTimersByTime(105 * MIN); // three warnings: the next one is two hours out
		expect(warnings).toHaveLength(3);
		run.progressAt = Date.now();
		vi.advanceTimersByTime(15 * MIN + MIN);
		expect(warnings).toHaveLength(4);
		expect(warnings[3]).toBeGreaterThanOrEqual(15 * MIN);
		expect(warnings[3]).toBeLessThanOrEqual(16 * MIN);
		stall.stop();
	});

	it("never sleeps long, ignores finished runs and stops on stop()", () => {
		vi.useFakeTimers({ now: 0 });
		const spy = vi.spyOn(globalThis, "setTimeout");
		const { run, warnings, stall } = watch();
		stall.arm();
		for (const call of spy.mock.calls) expect(call[1]).toBeLessThanOrEqual(MIN);
		run.state = "done";
		vi.advanceTimersByTime(60 * MIN);
		expect(warnings).toEqual([]);
		run.state = "running";
		stall.stop();
		vi.advanceTimersByTime(60 * MIN);
		expect(warnings).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
		spy.mockRestore();
	});

	it("tells the coordinator how to check and stop the run", () => {
		const text = stallText({ id: "bg-1", agent: "Explore" }, 16 * MIN);
		expect(text).toMatch(/run bg-1 \(Explore\) has shown no model or tool activity for 16 min/);
		expect(text).toContain('{cancel: "bg-1"}');
	});
});

describe("background progress stamps", () => {
	it("the parser reports message_end and tool_execution_start, not streamed deltas", () => {
		let progress = 0;
		const parser = bgMod.createJsonlOutputParser(undefined, () => {
			progress++;
		});
		const lines = [
			{ type: "message_update", message: { role: "assistant" } },
			{ type: "message_end", message: { role: "user", content: [] } },
			{ type: "tool_execution_start", toolName: "bash" },
			{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
		];
		parser.push(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
		expect(progress).toBe(3);
		expect(parser.flush().turns).toBe(1);
	});

	it("a background run records progress from its child's events", async () => {
		const child = join(tmp, "progress-child.mjs");
		writeFileSync(
			child,
			"setTimeout(() => { process.stdout.write(JSON.stringify({ type: 'tool_execution_start', toolName: 'bash' }) + '\\n'); }, 150);\nsetTimeout(() => {}, 300);\n",
		);
		const before = Date.now();
		let finished: (run: bgMod.BackgroundRun) => void = () => {};
		const done = new Promise<bgMod.BackgroundRun>((resolve) => {
			finished = resolve;
		});
		const id = bgMod.startBackgroundRun(
			"fake",
			"go",
			{ command: process.execPath, args: [child], cwd: tmp },
			finished,
		);
		expect(id).toBeTruthy();
		const spawnedAt = bgMod.backgroundRun(id ?? "")?.progressAt ?? 0;
		expect(spawnedAt).toBeGreaterThanOrEqual(before);
		const run = await done;
		expect(run.progressAt).toBeGreaterThanOrEqual(spawnedAt + 100);
	});
});
