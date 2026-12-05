// Tests for Chord's watch handles: the shared lifecycle through `Watch`, and what `NativeWatch` does differently.
//
// Documents and listeners shared by the Watch tests of this directory.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { BACKGROUND_CONTEXT, type Context } from "../../src/context/index.ts";
import type { Op } from "../../src/delta/index.ts";
import type { JsonValue } from "../../src/json.ts";
import { Watch, type WatchCall, type WatchEnd } from "../../src/watch.ts";

export const context = BACKGROUND_CONTEXT;

export function flush(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

export function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
	const { promise, resolve } = Promise.withResolvers<void>();
	return { promise, resolve: () => resolve() };
}

/** A source's frame that is not a retirement. */
export function frame<T>(value: T, ops: readonly Op[]): WatchValue<T> {
	return { kind: "value", value, ops, retired: false };
}

/** A source's retirement frame. */
export function retirement<T>(value: T, ops: readonly Op[] = []): WatchValue<T> {
	return { kind: "value", value, ops, retired: true };
}

type WatchValue<T> = Extract<WatchCall<T>, { kind: "value" }>;

/** A listener for value calls only: a `failed` call throws. */
export function onValue<C extends { readonly kind: string }>(
	listener: (call: Extract<C, { kind: "value" }>, context: Context) => Promise<void>,
): (call: C, context: Context) => Promise<void> {
	return (call, deliveryContext) => {
		if (call.kind !== "value") throw new Error(`Unexpected ${call.kind} call`);
		return listener(call as Extract<C, { kind: "value" }>, deliveryContext);
	};
}

/** A watch whose detach and reports are recorded. */
export function recordedWatch<T>(value: T) {
	const recorded = { detached: 0, reported: [] as unknown[] };
	const watch = new Watch<T>(
		value,
		() => recorded.detached++,
		(error) => recorded.reported.push(error),
	);
	return { watch, recorded };
}

/** A started watch collecting its calls. */
export function collectingWatch<T>(value: T) {
	const { watch, recorded } = recordedWatch(value);
	const frames: Array<{ value: T; ops: readonly Op[]; retired?: true }> = [];
	watch.start(
		onValue(async ({ value: delivered, ops, retired }) => {
			frames.push(retired ? { value: delivered, ops, retired } : { value: delivered, ops });
		}),
	);
	return { watch, recorded, frames };
}

/** The end of `closed`, or undefined while the watch is open. */
export function endOf(watch: { readonly closed: Promise<WatchEnd> }): { readonly end: WatchEnd | undefined } {
	const settled: { end: WatchEnd | undefined } = { end: undefined };
	void watch.closed.then((end) => {
		settled.end = end;
	});
	return settled;
}

export const collect = (() => {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc") as () => void;
	return async (): Promise<void> => {
		for (let round = 0; round < 5; round++) {
			await flush();
			gc();
		}
	};
})();

/** Advance `watch` by one frame per element of `{ k: [0, ..., count - 1] }`, each setting its own path. */
export function advanceDistinct(watch: Watch<JsonValue>, count: number): JsonValue {
	const values: number[] = [];
	for (let index = 0; index < count; index++) {
		values.push(index);
		watch.advance(frame({ k: [...values] }, [["s", ["k", index], index]]), context);
	}
	return { k: values };
}
