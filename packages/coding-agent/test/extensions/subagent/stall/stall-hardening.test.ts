import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createStallWatch,
	STALL_FIRST_MS,
	type StallRun,
	stallIntervalMs,
} from "../../../../src/extensions/subagent/stall/index.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("stall/index.ts hardening (U02-EXT35-009)", () => {
	it("isolates throwing warn callbacks so remaining runs and future timer ticks keep firing", () => {
		vi.useFakeTimers({ now: 0 });
		const runs: StallRun[] = [
			{ id: "bg-1", agent: "a", state: "running", live: true, progressAt: 0 },
			{ id: "bg-2", agent: "b", state: "running", live: true, progressAt: 0 },
		];
		const warnedIds: string[] = [];
		const watch = createStallWatch(
			() => runs,
			(run) => {
				warnedIds.push(run.id);
				if (run.id === "bg-1") throw new Error("delivery boom");
			},
		);
		watch.arm();
		vi.advanceTimersByTime(STALL_FIRST_MS);
		expect(warnedIds).toEqual(["bg-1", "bg-2"]);

		vi.advanceTimersByTime(30 * 60_000);
		expect(warnedIds).toEqual(["bg-1", "bg-2", "bg-1", "bg-2"]);
		watch.stop();
	});

	it("does not re-arm the timer when warn() calls stop() synchronously", () => {
		vi.useFakeTimers({ now: 0 });
		const run: StallRun = { id: "bg-1", agent: "a", state: "running", live: true, progressAt: 0 };
		let count = 0;
		const watch = createStallWatch(
			() => [run],
			() => {
				count++;
				watch.stop();
			},
		);
		watch.arm();
		vi.advanceTimersByTime(STALL_FIRST_MS);
		expect(count).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(120 * 60_000);
		expect(count).toBe(1);
	});

	it("clamps negative and non-finite warning counts in stallIntervalMs", () => {
		expect(stallIntervalMs(-2)).toBe(STALL_FIRST_MS);
		expect(stallIntervalMs(Number.NaN)).toBe(STALL_FIRST_MS);
		expect(stallIntervalMs(Number.POSITIVE_INFINITY)).toBe(STALL_FIRST_MS);
	});
});
