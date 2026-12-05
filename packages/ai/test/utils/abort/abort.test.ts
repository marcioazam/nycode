import { afterEach, describe, expect, it, vi } from "vitest";
import { operationSignal, raceWithAbortSignal } from "../../../src/utils/abort/abort.ts";
import { combineAbortSignals } from "../../../src/utils/abort/abort-signals.ts";
import { sleep } from "../../../src/utils/abort/sleep.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("combineAbortSignals", () => {
	it("returns no signal for no active signal and the signal itself for one", () => {
		expect(combineAbortSignals([]).signal).toBeUndefined();
		expect(combineAbortSignals([undefined, undefined]).signal).toBeUndefined();
		const only = new AbortController();
		expect(combineAbortSignals([undefined, only.signal]).signal).toBe(only.signal);
	});

	it("aborts with the reason of the first signal that aborts", () => {
		const first = new AbortController();
		const second = new AbortController();
		const combined = combineAbortSignals([first.signal, second.signal]);
		expect(combined.signal?.aborted).toBe(false);
		second.abort("second reason");
		expect(combined.signal?.aborted).toBe(true);
		expect(combined.signal?.reason).toBe("second reason");
		first.abort("first reason");
		expect(combined.signal?.reason).toBe("second reason");
	});

	it("is aborted at once when a signal already aborted, and attaches no listener after it", () => {
		const aborted = AbortSignal.abort("already");
		const later = new AbortController();
		const addListener = vi.spyOn(later.signal, "addEventListener");
		const combined = combineAbortSignals([aborted, later.signal]);
		expect(combined.signal?.aborted).toBe(true);
		expect(combined.signal?.reason).toBe("already");
		expect(addListener).not.toHaveBeenCalled();
	});

	it("removes its listeners on cleanup", () => {
		const first = new AbortController();
		const second = new AbortController();
		const removeFirst = vi.spyOn(first.signal, "removeEventListener");
		const removeSecond = vi.spyOn(second.signal, "removeEventListener");
		const combined = combineAbortSignals([first.signal, second.signal]);
		combined.cleanup();
		expect(removeFirst).toHaveBeenCalledWith("abort", expect.any(Function));
		expect(removeSecond).toHaveBeenCalledWith("abort", expect.any(Function));
		first.abort();
		expect(combined.signal?.aborted).toBe(false);
	});
});

describe("operationSignal", () => {
	it("keeps a given signal and creates an unaborted one otherwise", () => {
		const given = new AbortController().signal;
		expect(operationSignal(given)).toBe(given);
		expect(operationSignal().aborted).toBe(false);
	});
});

describe("raceWithAbortSignal", () => {
	it("resolves with the operation's value and removes its abort listener", async () => {
		const controller = new AbortController();
		const remove = vi.spyOn(controller.signal, "removeEventListener");
		await expect(raceWithAbortSignal(Promise.resolve(7), controller.signal)).resolves.toBe(7);
		expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
	});

	it("rejects with the operation's error", async () => {
		const controller = new AbortController();
		await expect(raceWithAbortSignal(Promise.reject(new Error("boom")), controller.signal)).rejects.toThrow("boom");
	});

	it("rejects with the abort reason while the operation is pending, and ignores its later rejection", async () => {
		const controller = new AbortController();
		let rejectOperation: (error: Error) => void = () => {};
		const operation = new Promise<number>((_resolve, reject) => {
			rejectOperation = reject;
		});
		const raced = raceWithAbortSignal(operation, controller.signal);
		controller.abort("stop");
		await expect(raced).rejects.toBe("stop");
		rejectOperation(new Error("late"));
		await Promise.resolve();
	});

	it("rejects at once for an aborted signal and observes the abandoned operation's rejection", async () => {
		await expect(
			raceWithAbortSignal(Promise.reject(new Error("unobserved")), AbortSignal.abort("done")),
		).rejects.toBe("done");
		await expect(raceWithAbortSignal(new Promise(() => {}), AbortSignal.abort())).rejects.toMatchObject({
			name: "AbortError",
		});
	});
});

describe("sleep", () => {
	it("resolves after the delay", async () => {
		vi.useFakeTimers();
		const done = vi.fn();
		void sleep(50, new AbortController().signal).then(done);
		await vi.advanceTimersByTimeAsync(49);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toHaveBeenCalledTimes(1);
	});

	it("rejects with the reason on abort and for an aborted signal", async () => {
		const controller = new AbortController();
		const waiting = sleep(60_000, controller.signal);
		controller.abort("cancelled");
		await expect(waiting).rejects.toBe("cancelled");
		await expect(sleep(10, AbortSignal.abort("before"))).rejects.toBe("before");
	});

	// A delay above 2^31 - 1 ms makes setTimeout fire after 1 ms: a huge server-directed wait would not wait at all.
	it("does not end early for a delay beyond the timer limit", async () => {
		vi.useFakeTimers();
		const done = vi.fn();
		void sleep(2 ** 31 + 10, new AbortController().signal).then(done);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(done).not.toHaveBeenCalled();
	});
});
