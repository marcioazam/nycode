import { describe, expect, it, vi } from "vitest";
import { StreamIdleTimeoutError, withStreamIdleTimeout } from "../../../src/utils/stream/stream-idle.ts";

describe("withStreamIdleTimeout", () => {
	it("yields chunks normally when faster than timeout and raises StreamIdleTimeoutError on stall", async () => {
		async function* fastSource() {
			yield "a";
			yield "b";
		}
		const collected: string[] = [];
		for await (const item of withStreamIdleTimeout(fastSource(), { idleTimeoutMs: 100 })) {
			collected.push(item);
		}
		expect(collected).toEqual(["a", "b"]);

		let returned = false;
		async function* stallingSource() {
			try {
				yield "first";
				await new Promise((resolve) => setTimeout(resolve, 200));
				yield "never";
			} finally {
				returned = true;
			}
		}

		const seen: string[] = [];
		let caught: unknown;
		try {
			for await (const chunk of withStreamIdleTimeout(stallingSource(), {
				firstEventTimeoutMs: 100,
				idleTimeoutMs: 20,
			})) {
				seen.push(chunk);
			}
		} catch (err) {
			caught = err;
		}
		expect(seen).toEqual(["first"]);
		expect(caught).toBeInstanceOf(StreamIdleTimeoutError);
		expect((caught as StreamIdleTimeoutError).phase).toBe("idle");
		// return() is requested without waiting; the source closes once its stalled step settles.
		await vi.waitFor(() => expect(returned).toBe(true));
	});

	it("does not hang when the stalled source never settles", async () => {
		async function* neverSettles() {
			yield "first";
			await new Promise(() => {});
		}
		const seen: string[] = [];
		await expect(
			(async () => {
				for await (const chunk of withStreamIdleTimeout(neverSettles(), { idleTimeoutMs: 20 })) seen.push(chunk);
			})(),
		).rejects.toBeInstanceOf(StreamIdleTimeoutError);
		expect(seen).toEqual(["first"]);
	});

	// The watchdog raced only a timer: with a long idle timeout, an abort waited for the whole timeout.
	it.each([
		["a long idle timeout", { idleTimeoutMs: 60_000 }],
		["the idle watchdog off", { idleTimeoutMs: 0, firstEventTimeoutMs: 60_000 }],
	])("rejects with the abort reason while the source is stalled, with %s", async (_name, timeouts) => {
		async function* neverSettles() {
			yield "first";
			await new Promise(() => {});
		}
		const controller = new AbortController();
		const seen: string[] = [];
		const consuming = (async () => {
			for await (const chunk of withStreamIdleTimeout(neverSettles(), { ...timeouts, signal: controller.signal })) {
				seen.push(chunk);
			}
		})();
		await vi.waitFor(() => expect(seen).toEqual(["first"]));
		controller.abort(new Error("caller aborted"));
		await expect(consuming).rejects.toThrow("caller aborted");
	});

	it("rejects with the abort reason on the next read when the abort came between reads", async () => {
		async function* source() {
			yield "a";
			yield "b";
		}
		const controller = new AbortController();
		const iterator = withStreamIdleTimeout(source(), { idleTimeoutMs: 1000, signal: controller.signal });
		expect(await iterator.next()).toEqual({ value: "a", done: false });
		controller.abort(new Error("between reads"));
		await expect(iterator.next()).rejects.toThrow("between reads");
	});

	it("removes its abort listener when the stream ends", async () => {
		async function* source() {
			yield "a";
		}
		const controller = new AbortController();
		const remove = vi.spyOn(controller.signal, "removeEventListener");
		for await (const _chunk of withStreamIdleTimeout(source(), { idleTimeoutMs: 1000, signal: controller.signal })) {
			// drain
		}
		expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
	});

	it("waits for the source to close after a plain abort that did not stall it", async () => {
		let closed = false;
		async function* source() {
			try {
				yield "a";
				yield "b";
			} finally {
				closed = true;
			}
		}
		const controller = new AbortController();
		const iterator = withStreamIdleTimeout(source(), { idleTimeoutMs: 1000, signal: controller.signal });
		await iterator.next();
		controller.abort(new Error("stop"));
		await expect(iterator.next()).rejects.toThrow("stop");
		expect(closed).toBe(true);
	});
});
