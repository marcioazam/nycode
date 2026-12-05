import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { LIVE, LOADING, type RefState } from "../../../../src/host/reference/ref-state.ts";
import { DONE, StateWaits, WAIT } from "../../../../src/host/reference/reference/waits.ts";

describe("a reference's waits for its state", () => {
	it("resolve once the decision is done at a check, and are decided no more", async () => {
		const waits = new StateWaits();
		let state: RefState = LOADING;
		const decide = vi.fn((seen: RefState) => (seen.kind === "live" ? DONE : WAIT));
		const waiting = waits.until(decide, () => state, context);
		expect(decide).toHaveBeenCalledTimes(1);
		state = LIVE;
		waits.check();
		await waiting;
		waits.check();
		expect(decide).toHaveBeenCalledTimes(2);
	});

	it("reject with the error of a failed decision", async () => {
		const waits = new StateWaits();
		const error = new Error("never heals");
		const waiting = waits.until(
			() => ({ kind: "failed", error }),
			() => LOADING,
			context,
		);
		await expect(waiting).rejects.toBe(error);
	});

	it("reject at the reference's end with its error, whatever they decided", async () => {
		const waits = new StateWaits();
		const ended = new ChordError({ code: "released", message: "app.x: released" });
		const waiting = waits.until(
			() => WAIT,
			() => LOADING,
			context,
		);
		waits.end(ended);
		await expect(waiting).rejects.toBe(ended);
	});

	it("reject with their context's reason at its abort, and leave no listener on its signal", async () => {
		const waits = new StateWaits();
		const { context: cancellable, cancel } = withCancel(context);
		const waiting = waits.until(
			() => WAIT,
			() => LOADING,
			cancellable,
		);
		const signal = cancellable.abortSignal!;
		expect(getEventListeners(signal, "abort")).toHaveLength(1);
		cancel(new Error("stop"));
		await expect(waiting).rejects.toEqual(new Error("stop"));
		expect(getEventListeners(signal, "abort")).toHaveLength(0);
	});

	it("reject at once under a context aborted already, deciding nothing", async () => {
		const waits = new StateWaits();
		const { context: cancellable, cancel } = withCancel(context);
		cancel(new Error("gone"));
		const decide = vi.fn(() => WAIT);
		await expect(waits.until(decide, () => LOADING, cancellable)).rejects.toEqual(new Error("gone"));
		expect(decide).not.toHaveBeenCalled();
	});
});
