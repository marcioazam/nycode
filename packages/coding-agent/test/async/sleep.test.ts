import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sleep } from "../../src/async/sleep.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("sleep", () => {
	it("resolves after the delay without a signal", async () => {
		vi.useFakeTimers();
		const done = sleep(50);
		await vi.advanceTimersByTimeAsync(50);
		await expect(done).resolves.toBeUndefined();
	});

	it("rejects at once for a signal that is already aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(sleep(10_000, controller.signal)).rejects.toThrow("Aborted");
	});

	it("rejects when the signal aborts during the wait and stops the timer", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const pending = sleep(10_000, controller.signal);
		const assertion = expect(pending).rejects.toThrow("Aborted");
		controller.abort();
		await assertion;
		expect(vi.getTimerCount()).toBe(0);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	// F22-001: the listener used to stay on the signal after the timer fired.
	it("leaves no abort listener on a long-lived signal after the delay elapsed", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const waits = Array.from({ length: 20 }, () => sleep(5, controller.signal));
		await vi.advanceTimersByTimeAsync(5);
		await Promise.all(waits);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});
});
