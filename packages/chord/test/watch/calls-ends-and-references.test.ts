// Watch call objects, ends, and references.

import { describe, expect, it } from "vitest";
import { createContextKey, withAbortSignal, withContextValue } from "../../src/context/index.ts";
import { type Op, track } from "../../src/delta/index.ts";
import type { JsonValue } from "../../src/json.ts";
import { NativeWatch, type NativeWatchCall, Watch, type WatchCall } from "../../src/watch.ts";
import {
	collect,
	collectingWatch,
	context,
	deferred,
	flush,
	frame,
	onValue,
	recordedWatch,
	retirement,
} from "./watch-test-support.ts";

describe("Watch call objects", () => {
	/** A frame context carrying `payload` and an abort signal, as a producer's is. */
	function producerContext(payload: object) {
		const controller = new AbortController();
		return withAbortSignal(
			controller.signal,
			withContextValue(createContextKey<object>("payload"), payload, context),
		);
	}

	it("hands a listener plain data only: `{ kind, value, ops, retired }`, cloneable and serializable", async () => {
		const { watch } = recordedWatch<JsonValue>({ n: 0 });
		const changes: WatchCall<JsonValue>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		watch.advance(frame({ n: 1 }, [["s", ["n"], 1]]), producerContext({}));
		await flush();
		// Folded: the watch builds the change.
		watch.advance(frame({ n: 2 }, [["s", ["n"], 2]]), producerContext({}));
		watch.advance(retirement({ n: 2 }), producerContext({}));
		await flush();
		expect(changes).toHaveLength(2);
		for (const change of changes) {
			expect(Object.keys(change)).toEqual(["kind", "value", "ops", "retired"]);
			expect(structuredClone(change)).toEqual(change);
			expect(JSON.parse(JSON.stringify(change))).toEqual(change);
		}
		expect(changes[1]).toEqual({ kind: "value", value: { n: 2 }, ops: [["s", ["n"], 2]], retired: true });
		await watch.stop();
	});

	it("passes a frame delivered alone on as the source made it", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		const changes: WatchCall<JsonValue>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		const alone = frame(1, [["r", 1]]);
		watch.advance(alone, context);
		await flush();
		expect(changes[0]).toBe(alone);
		await watch.stop();
	});

	it("keeps no frame context alive through a call a listener keeps", async () => {
		const kept: Array<WatchCall<JsonValue> | NativeWatchCall<number>> = [];
		/** Deliver one frame whose context alone references `payload`, keep the change, and stop the watch. */
		const deliver = async (native: boolean): Promise<WeakRef<object>> => {
			const payload = { big: "x".repeat(1000) };
			if (native) {
				const watch = new NativeWatch<number>(
					0,
					() => {},
					() => {},
				);
				watch.start(async (change) => {
					kept.push(change);
				});
				watch.advance(1, producerContext(payload));
				await flush();
				expect(Object.keys(kept.at(-1)!)).toEqual(["kind", "value"]);
				expect(structuredClone(kept.at(-1))).toEqual({ kind: "value", value: 1 });
				await watch.stop();
			} else {
				const { watch } = recordedWatch<JsonValue>(0);
				watch.start(async (change) => {
					kept.push(change);
				});
				watch.advance(frame(1, [["r", 1]]), producerContext(payload));
				await flush();
				await watch.stop();
			}
			return new WeakRef(payload);
		};
		for (const native of [false, true]) {
			const payload = await deliver(native);
			await collect();
			expect(kept).toHaveLength(native ? 2 : 1);
			expect(payload.deref()).toBeUndefined();
		}
	});
});

describe("Watch ends", () => {
	it("stops idempotently and rejects a repeated or late start", async () => {
		const { watch, recorded } = recordedWatch<JsonValue>(0);
		watch.start(async () => {});
		expect(() => watch.start(async () => {})).toThrow("Watch is already started");
		expect(await watch.stop()).toEqual({ kind: "stopped" });
		expect(await watch.stop()).toEqual({ kind: "stopped" });
		expect(recorded.detached).toBe(1);

		const late = recordedWatch<JsonValue>(0).watch;
		await late.stop();
		expect(() => late.start(async () => {})).toThrow("Watch is stopped");
	});

	it("ends `ended` or `failed` from its source, dropping pending frames", async () => {
		const { watch, frames } = collectingWatch<JsonValue>(0);
		watch.advance(frame(1, [["r", 1]]), context);
		watch.end({ kind: "ended" });
		await flush();
		expect(frames).toEqual([]);
		expect(await watch.closed).toEqual({ kind: "ended" });

		const failure = new Error("source failed");
		const failed = recordedWatch<JsonValue>(0).watch;
		failed.end({ kind: "failed", error: failure });
		failed.end({ kind: "ended" });
		expect(await failed.closed).toEqual({ kind: "failed", error: failure });
	});

	it("stops future delivery without aborting or awaiting an in-flight callback", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		const gate = deferred();
		const calls: string[] = [];
		watch.start(
			onValue(async ({ value }) => {
				calls.push(`start ${value}`);
				await gate.promise;
				calls.push(`end ${value}`);
			}),
		);
		watch.advance(frame(1, [["r", 1]]), context);
		await flush();
		watch.advance(frame(2, [["r", 2]]), context);
		expect(await watch.stop()).toEqual({ kind: "stopped" });
		gate.resolve();
		await flush();
		expect(calls).toEqual(["start 1", "end 1"]);
	});

	it("ends `aborted` when its acquisition signal aborts, also when already aborted", async () => {
		const controller = new AbortController();
		const { watch, recorded } = recordedWatch<JsonValue>(0);
		watch.observeAbort(controller.signal);
		expect(() => watch.observeAbort(controller.signal)).toThrow("Watch abort is already installed");
		controller.abort();
		expect(await watch.closed).toEqual({ kind: "aborted" });
		expect(recorded.detached).toBe(1);

		const aborted = recordedWatch<JsonValue>(0).watch;
		aborted.observeAbort(AbortSignal.abort());
		expect(await aborted.closed).toEqual({ kind: "aborted" });

		const direct = recordedWatch<JsonValue>(0).watch;
		direct.abort();
		expect(await direct.closed).toEqual({ kind: "aborted" });
	});

	it("ends `listener_error` on a throw, reports it, and delivers nothing more", async () => {
		const { watch, recorded } = recordedWatch<JsonValue>(0);
		const failure = new Error("listener failed");
		const gate = deferred();
		const values: JsonValue[] = [];
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
				await gate.promise;
				throw failure;
			}),
		);
		watch.advance(frame(1, [["r", 1]]), context);
		await flush();
		watch.advance(frame(2, [["r", 2]]), context);
		gate.resolve();
		expect(await watch.closed).toEqual({ kind: "listener_error", error: failure });
		expect(values).toEqual([1]);
		expect(recorded.reported).toEqual([failure]);
		expect(recorded.detached).toBe(1);
	});

	it("wraps a thrown non-Error in an Error", async () => {
		const { watch } = recordedWatch<JsonValue>(0);
		watch.start(() => Promise.reject("plain"));
		watch.advance(frame(1, [["r", 1]]), context);
		const end = await watch.closed;
		expect(end.kind).toBe("listener_error");
		expect(end.kind === "listener_error" && end.error.message).toBe("plain");
	});
});

describe("Watch references", () => {
	it("retains neither its source, its listener, nor its signal once ended, while still referenced", async () => {
		/** A watch over a source only its closures reference; `end` ends it before returning. */
		const acquire = async (end: (watch: Watch<JsonValue>) => void) => {
			const source = { value: 1 as JsonValue };
			const controller = new AbortController();
			const watch = new Watch<JsonValue>(
				0,
				() => void source,
				() => void source,
			);
			const listener = async (): Promise<void> => {};
			watch.observeAbort(controller.signal);
			watch.start(listener);
			watch.advance(frame(1, [["r", 1]]), context);
			await flush();
			end(watch);
			return {
				watch,
				source: new WeakRef(source),
				listener: new WeakRef(listener),
				signal: new WeakRef(controller.signal),
			};
		};

		// Control: an open watch keeps its source, so the collections below are real.
		const open = await acquire(() => {});
		await collect();
		expect(open.source.deref()).toBeDefined();
		expect(open.listener.deref()).toBeDefined();
		expect(open.signal.deref()).toBeDefined();
		await open.watch.stop();

		for (const end of [
			(watch: Watch<JsonValue>) => void watch.stop(),
			(watch: Watch<JsonValue>) => watch.abort(),
			(watch: Watch<JsonValue>) => watch.end({ kind: "ended" }),
			(watch: Watch<JsonValue>) => watch.endAfterDelivery(),
		]) {
			const ended = await acquire(end);
			await flush();
			await collect();
			expect(ended.source.deref()).toBeUndefined();
			expect(ended.listener.deref()).toBeUndefined();
			expect(ended.signal.deref()).toBeUndefined();
		}
	});

	it("keeps no ops a fold or an overflow dropped, while it waits", async () => {
		/** Feed an unstarted watch four tracker batches of 4,000 sets each: the third overflows, the fourth is ignored. */
		const overflow = () => {
			const initial: Record<string, number> = {};
			for (let i = 0; i < 16_000; i++) initial[`k${i}`] = 0;
			const tracker = track<Record<string, number>>(initial);
			const watch = new Watch<JsonValue>(
				initial,
				() => {},
				() => {},
			);
			const batches: Array<WeakRef<readonly Op[]>> = [];
			for (let round = 0; round < 4; round++) {
				const change = tracker.beginChange();
				for (let i = round * 4_000; i < (round + 1) * 4_000; i++) change.state[`k${i}`] = 1;
				const prepared = change.prepare();
				tracker.adopt(prepared);
				batches.push(new WeakRef(prepared.ops));
				watch.advance(frame(tracker.value, prepared.ops), context);
			}
			return { watch, batches, newest: tracker.value };
		};
		const { watch, batches, newest } = overflow();
		await collect();
		expect(batches.map((batch) => batch.deref() === undefined)).toEqual([true, true, true, true]);
		const changes: WatchCall<JsonValue>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await flush();
		expect(changes).toEqual([{ kind: "value", value: newest, ops: [["r", newest]], retired: false }]);
		await watch.stop();
	});

	it("delivers a native backlog that never drains in order", async () => {
		const watch = new NativeWatch<number>(
			0,
			() => {},
			() => {},
		);
		const values: number[] = [];
		let next = 50;
		// Each call queues one more value behind a backlog of 50, so the queue never empties for 1,000 values.
		watch.start(
			onValue(async ({ value }) => {
				values.push(value);
				if (next < 1_000) watch.advance(next++, context);
			}),
		);
		for (let n = 0; n < 50; n++) watch.advance(n, context);
		await flush();
		expect(values).toEqual(Array.from({ length: 1_000 }, (_, n) => n));
		await watch.stop();
	});

	it("releases its pending queue and leaf index once delivered or ended", async () => {
		/** Two pending frames, folded, whose ops alone reference `payload`; `settle` delivers or ends them. */
		const pending = async (settle: (watch: Watch<JsonValue>, gate: () => void) => Promise<void>) => {
			const payload = { big: "x".repeat(1000) };
			const watch = new Watch<JsonValue>(
				0,
				() => {},
				() => {},
			);
			const gate = deferred();
			let calls = 0;
			watch.start(async () => {
				if (++calls === 1) await gate.promise;
			});
			watch.advance(frame(1, [["s", ["n"], 1]]), context);
			await flush();
			watch.advance(frame(2, [["s", ["o"], payload]]), context);
			watch.advance(frame(3, [["s", ["n"], 3]]), context);
			await settle(watch, gate.resolve);
			return { watch, payload: new WeakRef(payload) };
		};

		const delivered = await pending(async (_watch, gate) => {
			gate();
			await flush();
		});
		await collect();
		expect(delivered.payload.deref()).toBeUndefined();
		expect(delivered.watch.value).toBe(3);

		const stopped = await pending(async (watch) => {
			await watch.stop();
		});
		await collect();
		expect(stopped.payload.deref()).toBeUndefined();
	});
});
