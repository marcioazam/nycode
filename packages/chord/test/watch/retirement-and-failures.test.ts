// Watch retirement, failure calls, and the end after delivery.

import { describe, expect, it } from "vitest";
import { createContextKey, withContextValue } from "../../src/context/index.ts";
import { MAX_PENDING_OPS } from "../../src/delta/pending.ts";
import type { JsonValue } from "../../src/json.ts";
import type { WatchCall } from "../../src/watch.ts";
import {
	advanceDistinct,
	collectingWatch,
	context,
	deferred,
	endOf,
	flush,
	frame,
	onValue,
	recordedWatch,
	retirement,
} from "./watch-test-support.ts";

describe("Watch retirement", () => {
	it("reports a retirement in the next call with the value the source gives, and goes on", async () => {
		const { watch, frames, recorded } = collectingWatch<JsonValue>(1);
		const settled = endOf(watch);
		watch.advance(frame(2, [["r", 2]]), context);
		await flush();
		watch.advance(retirement(2), context);
		await flush();
		watch.advance(frame(3, [["r", 3]]), context);
		await flush();
		expect(frames).toEqual([
			{ value: 2, ops: [["r", 2]] },
			{ value: 2, ops: [], retired: true },
			{ value: 3, ops: [["r", 3]] },
		]);
		expect(watch.value).toBe(3);
		expect(settled.end).toBeUndefined();
		expect(recorded.detached).toBe(0);
		await watch.stop();
	});

	it("folds a retirement and the frames around it into one call that reports it", async () => {
		const { watch } = recordedWatch<JsonValue>({ n: 0 });
		watch.advance(frame({ n: 1 }, [["s", ["n"], 1]]), context);
		watch.advance(retirement({ n: 1 }), context);
		watch.advance(frame({ m: 1 }, [["r", { m: 1 }]]), context);
		const changes: WatchCall<JsonValue>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await flush();
		expect(changes).toEqual([{ kind: "value", value: { m: 1 }, ops: [["r", { m: 1 }]], retired: true }]);
		watch.advance(frame({ m: 2 }, [["s", ["m"], 2]]), context);
		await flush();
		expect(changes[1]).toEqual({ kind: "value", value: { m: 2 }, ops: [["s", ["m"], 2]], retired: false });
		await watch.stop();
	});

	it("keeps reporting the retirement past an overflow", async () => {
		const { watch } = recordedWatch<JsonValue>({ k: [] });
		watch.advance(retirement({ k: [] }), context);
		const newest = advanceDistinct(watch, MAX_PENDING_OPS + 1);
		const changes: WatchCall<JsonValue>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await flush();
		expect(changes).toEqual([{ kind: "value", value: newest, ops: [["r", newest]], retired: true }]);
		await watch.stop();
	});

	it("treats a null value as a value, never as a retirement", async () => {
		const { watch, frames } = collectingWatch<JsonValue>(1);
		const settled = endOf(watch);
		watch.advance(frame(null, [["r", null]]), context);
		await flush();
		watch.advance(frame(2, [["r", 2]]), context);
		await flush();
		expect(frames).toEqual([
			{ value: null, ops: [["r", null]] },
			{ value: 2, ops: [["r", 2]] },
		]);
		expect(settled.end).toBeUndefined();
		expect(await watch.stop()).toEqual({ kind: "stopped" });
	});

	it("discards a retirement still pending when the source ends", async () => {
		const { watch } = recordedWatch<JsonValue>(1);
		watch.advance(retirement(1), context);
		watch.end({ kind: "ended" });
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(watch.value).toBe(1);
	});
});

describe("Watch failure calls", () => {
	/** A started watch recording every call, failures included. */
	function recordingWatch<T>(value: T) {
		const { watch, recorded } = recordedWatch(value);
		const calls: WatchCall<T>[] = [];
		watch.start(async (call) => {
			calls.push(call);
		});
		return { watch, recorded, calls };
	}

	it("delivers a failure as a call, stays open, keeps the last value, and replaces the root on recovery", async () => {
		const { watch, recorded, calls } = recordingWatch<JsonValue>({ n: 0 });
		const settled = endOf(watch);
		watch.advance(frame({ n: 1 }, [["s", ["n"], 1]]), context);
		await flush();
		const error = new Error("cannot compute");
		watch.fail(error, context);
		await flush();
		expect(calls[1]).toEqual({ kind: "failed", error });
		expect(watch.value).toEqual({ n: 1 });
		expect(settled.end).toBeUndefined();
		expect(recorded.detached).toBe(0);
		watch.advance(frame({ n: 2 }, [["s", ["n"], 2]]), context);
		await flush();
		expect(calls[2]).toEqual({ kind: "value", value: { n: 2 }, ops: [["r", { n: 2 }]], retired: false });
		// Recovered: frames pass on as the source made them again.
		const next = frame({ n: 3 }, [["s", ["n"], 3]]);
		watch.advance(next, context);
		await flush();
		expect(calls[3]).toBe(next);
		expect(watch.value).toEqual({ n: 3 });
		await watch.stop();
	});

	it("takes a failure through `advance()` as through `fail()`", async () => {
		const { watch, calls } = recordingWatch<JsonValue>(0);
		const failure: WatchCall<JsonValue> = { kind: "failed", error: "down" };
		watch.advance(failure, context);
		await flush();
		expect(calls).toEqual([failure]);
		expect(calls[0]).toBe(failure);
		await watch.stop();
	});

	it("folds pending values followed by a failure into the failure", async () => {
		const { watch } = recordedWatch<JsonValue>({ n: 0 });
		watch.advance(frame({ n: 1 }, [["s", ["n"], 1]]), context);
		watch.advance(frame({ n: 2 }, [["s", ["n"], 2]]), context);
		const first = new Error("first");
		const second = new Error("second");
		watch.fail(first, context);
		watch.fail(second, context);
		const calls: WatchCall<JsonValue>[] = [];
		watch.start(async (call) => {
			calls.push(call);
		});
		await flush();
		expect(calls).toEqual([{ kind: "failed", error: second }]);
		expect(watch.value).toEqual({ n: 0 });
		await watch.stop();
	});

	it("folds a pending failure followed by values into one root replacement with the newest value", async () => {
		const { watch } = recordedWatch<JsonValue>({ n: 0 });
		const key = createContextKey<string>("frame");
		watch.fail(new Error("down"), withContextValue(key, "failure", context));
		watch.advance(frame({ n: 1 }, [["s", ["n"], 1]]), context);
		watch.advance(retirement({ n: 1 }), context);
		watch.advance(frame({ m: 2 }, [["r", { m: 2 }]]), withContextValue(key, "newest", context));
		const calls: Array<{ call: WatchCall<JsonValue>; frame: string | undefined }> = [];
		watch.start(async (call, deliveryContext) => {
			calls.push({ call, frame: deliveryContext.value(key) });
		});
		await flush();
		expect(calls).toEqual([
			{ call: { kind: "value", value: { m: 2 }, ops: [["r", { m: 2 }]], retired: true }, frame: "newest" },
		]);
		await watch.stop();
	});

	it("delivers a failure that arrives during a call after it, then the recovery", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		const gate = deferred();
		const calls: WatchCall<JsonValue>[] = [];
		watch.start(async (call) => {
			calls.push(call);
			if (calls.length === 1) await gate.promise;
		});
		watch.advance(frame(1, [["r", 1]]), context);
		await flush();
		watch.advance(frame(2, [["r", 2]]), context);
		watch.fail("down", context);
		gate.resolve();
		await flush();
		watch.advance(frame(3, [["r", 3]]), context);
		await flush();
		expect(calls.map((call) => (call.kind === "value" ? call.value : call.error))).toEqual([1, "down", 3]);
		expect(watch.value).toBe(3);
		await watch.stop();
	});

	it("drops a pending failure when the source ends, and ignores one after", async () => {
		const { watch, calls } = recordingWatch<JsonValue>(0);
		watch.fail("down", context);
		watch.end({ kind: "ended" });
		watch.fail("later", context);
		await flush();
		expect(calls).toEqual([]);
		expect(await watch.closed).toEqual({ kind: "ended" });
	});

	it("passes every lone value call on by identity, so a value call costs the watch no allocation", async () => {
		const { watch, calls } = recordingWatch<JsonValue>(0);
		const sent: WatchCall<JsonValue>[] = [];
		for (let n = 1; n <= 1_000; n++) {
			const call = frame(n, [["r", n]]);
			sent.push(call);
			watch.advance(call, context);
			await Promise.resolve();
			await Promise.resolve();
		}
		await flush();
		expect(calls).toHaveLength(sent.length);
		for (const [index, call] of calls.entries()) expect(call).toBe(sent[index]);
		await watch.stop();
	});
});

describe("Watch end after delivery", () => {
	it("takes no more frames, delivers what is pending, then ends `ended` and only then detaches", async () => {
		const { watch, frames, recorded } = collectingWatch<JsonValue>(1);
		const settled = endOf(watch);
		watch.advance(retirement(1), context);
		watch.endAfterDelivery();
		expect(recorded.detached).toBe(0);
		// The source sends nothing more: a later frame is not taken.
		watch.advance(frame(2, [["r", 2]]), context);
		await flush();
		expect(frames).toEqual([{ value: 1, ops: [], retired: true }]);
		expect(settled.end).toEqual({ kind: "ended" });
		expect(recorded.detached).toBe(1);
	});

	it("waits for start to deliver, and ends at once with nothing pending", async () => {
		const { watch, recorded } = recordedWatch<JsonValue>(1);
		watch.advance(frame(2, [["r", 2]]), context);
		watch.endAfterDelivery();
		await flush();
		const settled = endOf(watch);
		await flush();
		expect(settled.end).toBeUndefined();
		expect(recorded.detached).toBe(0);
		const values: JsonValue[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
			}),
		);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(values).toEqual([2]);
		expect(recorded.detached).toBe(1);

		const idle = collectingWatch<JsonValue>(1);
		idle.watch.endAfterDelivery();
		expect(await idle.watch.closed).toEqual({ kind: "ended" });
		expect(idle.frames).toEqual([]);
		expect(idle.recorded.detached).toBe(1);
	});

	it("ends a never-started watch at its source's end, dropping what is pending", async () => {
		const { watch, recorded } = recordedWatch<JsonValue>(1);
		watch.advance(retirement(1), context);
		watch.endAfterDelivery();
		const failure = new Error("source failed");
		watch.end({ kind: "failed", error: failure });
		expect(await watch.closed).toEqual({ kind: "failed", error: failure });
		expect(recorded.detached).toBe(1);
		expect(() => watch.start(async () => {})).toThrow("Watch is stopped");
	});

	/** A started watch whose listener is in a call held by `gate`, with nothing pending, then `endAfterDelivery()`. */
	async function endingWhileRunning(settle: () => Promise<void>) {
		const { watch, recorded } = recordedWatch<JsonValue>(0);
		const gate = deferred();
		const values: JsonValue[] = [];
		let returned = false;
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
				await gate.promise;
				await settle();
				returned = true;
			}),
		);
		watch.advance(retirement(1, [["r", 1]]), context);
		await flush();
		expect(values).toEqual([1]);
		watch.endAfterDelivery();
		const settled = endOf(watch);
		await flush();
		return { watch, recorded, values, settled, release: gate.resolve, returned: () => returned };
	}

	it("ends `ended` only after the running call returns when nothing is pending, detached then", async () => {
		const ending = await endingWhileRunning(async () => {});
		expect(ending.settled.end).toBeUndefined();
		expect(ending.recorded.detached).toBe(0);
		ending.release();
		expect(await ending.watch.closed).toEqual({ kind: "ended" });
		expect(ending.returned()).toBe(true);
		expect(ending.values).toEqual([1]);
		expect(ending.recorded.detached).toBe(1);
	});

	it("ends `listener_error` and reports it when the running call throws after `endAfterDelivery()`", async () => {
		const failure = new Error("listener failed");
		const ending = await endingWhileRunning(async () => {
			throw failure;
		});
		expect(ending.settled.end).toBeUndefined();
		ending.release();
		expect(await ending.watch.closed).toEqual({ kind: "listener_error", error: failure });
		expect(ending.recorded.reported).toEqual([failure]);
		expect(ending.recorded.detached).toBe(1);
	});

	it("ends `stopped` when stopped while ending, without awaiting the running call", async () => {
		const ending = await endingWhileRunning(async () => {});
		expect(await ending.watch.stop()).toEqual({ kind: "stopped" });
		expect(ending.recorded.detached).toBe(1);
		expect(ending.returned()).toBe(false);
		ending.release();
		await flush();
		expect(await ending.watch.closed).toEqual({ kind: "stopped" });
	});
});
