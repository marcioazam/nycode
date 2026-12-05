import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { operationSignal, raceWithAbortSignal } from "../../src/async/abort.ts";

describe("operationSignal", () => {
	it("returns the given signal and a live one when none is given", () => {
		const controller = new AbortController();
		expect(operationSignal(controller.signal)).toBe(controller.signal);
		expect(operationSignal().aborted).toBe(false);
	});
});

describe("raceWithAbortSignal", () => {
	it("returns the operation itself without a signal", async () => {
		const operation = Promise.resolve(1);
		expect(raceWithAbortSignal(operation, undefined)).toBe(operation);
	});

	it("resolves and rejects with the operation and drops its abort listener", async () => {
		const controller = new AbortController();
		await expect(raceWithAbortSignal(Promise.resolve("v"), controller.signal)).resolves.toBe("v");
		await expect(raceWithAbortSignal(Promise.reject(new Error("boom")), controller.signal)).rejects.toThrow("boom");
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	it("rejects with the abort reason while the operation is pending", async () => {
		const controller = new AbortController();
		const pending = new Promise<never>(() => {});
		const race = raceWithAbortSignal(pending, controller.signal);
		const reason = new Error("stop");
		controller.abort(reason);
		await expect(race).rejects.toBe(reason);
	});

	it("rejects at once for an aborted signal and observes the abandoned operation", async () => {
		const controller = new AbortController();
		controller.abort();
		const failing = Promise.reject(new Error("late failure"));
		await expect(raceWithAbortSignal(failing, controller.signal)).rejects.toBe(controller.signal.reason);
	});
});
