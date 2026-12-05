// NativeWatch.

import { describe, expect, it } from "vitest";
import { createContextKey, withContextValue } from "../../src/context/index.ts";
import { NativeWatch, type NativeWatchCall } from "../../src/watch.ts";
import { collect, context, flush, onValue } from "./watch-test-support.ts";

describe("NativeWatch", () => {
	it("delivers values by identity in order with a context, never inline", async () => {
		const first = { run: () => 1 };
		const second = { run: () => 2 };
		const watch = new NativeWatch<{ run: () => number }>(
			{ run: () => 0 },
			() => {},
			() => {},
		);
		const key = createContextKey<string>("frame");
		const delivered: Array<{ value: { run: () => number }; frame: string | undefined }> = [];
		watch.start(
			onValue(async ({ value }, deliveryContext) => {
				delivered.push({ value, frame: deliveryContext.value(key) });
			}),
		);
		watch.advance(first, withContextValue(key, "first", context));
		watch.advance(second, withContextValue(key, "second", context));
		expect(delivered).toEqual([]);
		await flush();
		expect(delivered).toHaveLength(2);
		expect(delivered[0].value).toBe(first);
		expect(delivered[1].value).toBe(second);
		expect(delivered.map((entry) => entry.frame)).toEqual(["first", "second"]);
		expect(watch.value).toBe(second);
	});

	it("collapses 101 pending values to the newest", async () => {
		const watch = new NativeWatch<number>(
			0,
			() => {},
			() => {},
		);
		for (let n = 1; n <= 101; n++) watch.advance(n, context);
		const values: number[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
			}),
		);
		await flush();
		expect(values).toEqual([101]);
	});

	it("collapses 101 pending values to the value of `replace`", async () => {
		const watch = new NativeWatch<string>(
			"",
			() => {},
			() => {},
			() => "replacement",
		);
		for (let n = 1; n <= 101; n++) watch.advance(`value ${n}`, context);
		const values: string[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
			}),
		);
		await flush();
		expect(values).toEqual(["replacement"]);
	});

	it("ends with every reason of its lifecycle", async () => {
		const create = () =>
			new NativeWatch<number>(
				0,
				() => {},
				() => {},
			);
		const stopped = create();
		expect(await stopped.stop()).toEqual({ kind: "stopped" });

		const aborted = create();
		aborted.observeAbort(AbortSignal.abort());
		expect(await aborted.closed).toEqual({ kind: "aborted" });

		const ended = create();
		ended.end({ kind: "ended" });
		expect(await ended.closed).toEqual({ kind: "ended" });

		const finishing = create();
		const finished: number[] = [];
		finishing.advance(1, context);
		finishing.advance(2, context);
		finishing.endAfterDelivery();
		finishing.advance(3, context);
		finishing.start(
			onValue(async ({ value }) => {
				finished.push(value);
			}),
		);
		expect(await finishing.closed).toEqual({ kind: "ended" });
		expect(finished).toEqual([1, 2]);

		const error = new Error("source failed");
		const failed = create();
		failed.end({ kind: "failed", error });
		expect(await failed.closed).toEqual({ kind: "failed", error });

		const reported: unknown[] = [];
		const throwing = new NativeWatch<number>(
			0,
			() => {},
			(thrown) => reported.push(thrown),
		);
		const failure = new Error("listener failed");
		throwing.start(() => Promise.reject(failure));
		throwing.advance(1, context);
		expect(await throwing.closed).toEqual({ kind: "listener_error", error: failure });
		expect(reported).toEqual([failure]);
	});

	it("delivers a failure as a call, stays open, and folds it with the values around it", async () => {
		const reported: unknown[] = [];
		const watch = new NativeWatch<number>(
			0,
			() => {},
			(error) => reported.push(error),
		);
		const calls: NativeWatchCall<number>[] = [];
		watch.start(async (call) => {
			calls.push(call);
		});
		watch.advance(1, context);
		await flush();
		// Values followed by a failure: the failure; a failure followed by values: the values, in order.
		watch.advance(2, context);
		watch.advance(3, context);
		watch.fail("down", context);
		await flush();
		expect(watch.value).toBe(1);
		watch.fail("again", context);
		watch.advance(4, context);
		watch.advance(5, context);
		await flush();
		expect(calls).toEqual([
			{ kind: "value", value: 1 },
			{ kind: "failed", error: "down" },
			{ kind: "value", value: 4 },
			{ kind: "value", value: 5 },
		]);
		expect(watch.value).toBe(5);
		expect(reported).toEqual([]);
		await watch.stop();
	});

	it("retains neither its source nor its listener once stopped, while still referenced", async () => {
		const acquire = async (stop: boolean) => {
			const source = { value: 1 };
			const watch = new NativeWatch<number>(
				0,
				() => void source,
				() => void source,
			);
			const listener = async (): Promise<void> => {};
			watch.start(listener);
			watch.advance(source.value, context);
			await flush();
			if (stop) await watch.stop();
			return { watch, source: new WeakRef(source), listener: new WeakRef(listener) };
		};

		const open = await acquire(false);
		await collect();
		expect(open.source.deref()).toBeDefined();
		await open.watch.stop();

		const stopped = await acquire(true);
		await collect();
		expect(stopped.source.deref()).toBeUndefined();
		expect(stopped.listener.deref()).toBeUndefined();
		expect(stopped.watch.value).toBe(1);
	});
});
