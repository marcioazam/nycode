// Counters, garbage collection, watch frames, fake timers, rejections and waits shared by chord's tests.

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { BACKGROUND_CONTEXT, type Context, withTelemetry } from "../../src/context/index.ts";
import { isChordError } from "../../src/data/index.ts";
import type { Op } from "../../src/delta/index.ts";
import type { HostError } from "../../src/host/index.ts";
import type { JsonValue } from "../../src/json.ts";
import type { Watchable, WatchCall, WatchHandle } from "../../src/watch.ts";

/** Counts of the `chord.data.*` counters. */
export type Counts = { walks: number; validations: number; compilations: number };

/** Runs `work` with a counting context and returns the counters it added. */
export async function counted(work: (context: Context) => void): Promise<Counts> {
	const telemetry = new InMemoryTelemetryContext();
	await telemetry.startSpan({ name: "test" }, (span) => work(withTelemetry(span, BACKGROUND_CONTEXT)));
	const counts: Counts = { walks: 0, validations: 0, compilations: 0 };
	for (const { name, value } of telemetry.getMetrics()) {
		const counter = name.replace("chord.data.", "") as keyof Counts;
		counts[counter] += value;
	}
	return counts;
}

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/**
 * Expects every referent to be collected once nothing else holds it: within 10 rounds of an immediate and a full
 * collection. A miss fails; before it fails, collecting goes on (200 rounds more, a few seconds) only to say which
 * failure it is: collected later (pending work the case did not wait for) or still retained (a real retainer).
 */
export async function expectCollected(...refs: WeakRef<object>[]): Promise<void> {
	const collected = await collectedWithin(refs, 10);
	if (collected.every(Boolean)) return;
	const later = await collectedWithin(refs, 200);
	const which = later.every(Boolean)
		? "collected later: pending async work the case did not wait for"
		: "still retained: a real retainer";
	// A failure with the reason; the verdict never turns a miss into a pass.
	expect(collected, `not collected within 10 rounds, ${which} (collected later: ${JSON.stringify(later)})`).toEqual(
		refs.map(() => true),
	);
}

/** Which of `refs` are collected after up to `rounds` rounds of an immediate and a full collection. */
async function collectedWithin(refs: readonly WeakRef<object>[], rounds: number): Promise<boolean[]> {
	for (let round = 0; round < rounds && refs.some((ref) => ref.deref() !== undefined); round++) {
		await new Promise((resolve) => setImmediate(resolve));
		gc();
	}
	return refs.map((ref) => ref.deref() === undefined);
}

/** The heap in use once pending work ran and garbage was collected, repeatedly. */
export async function settledHeap(): Promise<number> {
	for (let round = 0; round < 5; round++) {
		await new Promise((resolve) => setImmediate(resolve));
		gc();
	}
	return process.memoryUsage().heapUsed;
}

/** `true` when `A` and `B` are the same type; for type-level tests where `expectTypeOf` cannot compare (bytes). */
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** A telemetry adapter, a context counting through it, and the counters recorded so far, by name. */
export async function metered(): Promise<{
	readonly telemetry: InMemoryTelemetryContext;
	readonly context: Context;
	counts(): Record<string, number>;
}> {
	const telemetry = new InMemoryTelemetryContext();
	// A settled span still records through its adapter's metrics.
	const span = await telemetry.startSpan({ name: "test" }, (span) => span);
	const counts = (): Record<string, number> => {
		const result: Record<string, number> = {};
		for (const { name, value } of telemetry.getMetrics()) result[name] = (result[name] ?? 0) + value;
		return result;
	};
	return { telemetry, context: withTelemetry(span, BACKGROUND_CONTEXT), counts };
}

/** Waits until queued watch frames have been delivered. */
export function delivered(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Starts `watch` and collects its frames as `[value, ops]`. */
export function framesOf<T>(watch: WatchHandle<T>): [T, readonly Op[]][] {
	const frames: [T, readonly Op[]][] = [];
	watch.start(async (call) => {
		if (call.kind === "value") frames.push([call.value, call.ops]);
	});
	return frames;
}

/** Starts `watch` and collects every call it gets: values (the `retired` flag included) and failures. */
export function changesOf<T>(watch: WatchHandle<T>): WatchCall<T>[] {
	const calls: WatchCall<T>[] = [];
	watch.start(async (call) => {
		calls.push(call);
	});
	return calls;
}

/** The values of `calls` (a failure as `{ failed: message }`), for short expectations. */
export function valuesOf<T>(calls: readonly WatchCall<T>[]): (T | { readonly failed: string })[] {
	return calls.map((call) => (call.kind === "value" ? call.value : { failed: (call.error as Error).message }));
}

/** The error `promise` rejects with, as ChordError JSON when it is one. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return isChordError(error) ? error.toJSON() : error;
	}
	throw new Error("expected a rejection");
}

/** Fakes `setTimeout` and `Date` (from 0) in the calling `describe`; `setImmediate` stays real for `flushed()`. */
export function fakeTimers(): void {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 0 });
	});
	afterEach(() => {
		vi.useRealTimers();
	});
}

/** Waits until every pending promise callback has run. */
export function flushed(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

/** The kinds and objects of the reported `activation_failed` errors, with their causes' kinds. */
export function failures(errors: readonly HostError[]): string[] {
	return errors.flatMap((error) =>
		error.kind === "activation_failed" ? [`${error.object}: ${error.failure.kind}`] : [],
	);
}

/** Waits (a few turns at most) until `check` holds. */
export async function until(check: () => boolean): Promise<void> {
	for (let tries = 0; tries < 50 && !check(); tries++) await flushed();
	expect(check()).toBe(true);
}

/**
 * Records weakly every instance of a class that calls `method` from now on, for GC tests of objects a test cannot
 * reach (holds, remote objects). Patches the prototype for the rest of the test file.
 */
export function instancesOf<T extends object>(
	Class: { readonly prototype: T },
	method: keyof T & string,
): WeakRef<T>[] {
	const instances: WeakRef<T>[] = [];
	const prototype = Class.prototype as Record<string, (...args: unknown[]) => unknown>;
	const original = prototype[method]!;
	prototype[method] = function (this: T, ...args: unknown[]) {
		instances.push(new WeakRef(this));
		return original.apply(this, args);
	};
	return instances;
}

/** Counts the bytes every `DecompressionStream` puts out while installed; `restore` puts the real one back. */
export function countInflated(): { readonly bytes: number; restore(): void } {
	const Real = globalThis.DecompressionStream;
	const counter = { bytes: 0, restore: () => vi.unstubAllGlobals() };
	class Counted {
		readonly writable: WritableStream<BufferSource>;
		readonly readable: ReadableStream<Uint8Array>;
		constructor(format: CompressionFormat) {
			const real = new Real(format);
			this.writable = real.writable;
			this.readable = real.readable.pipeThrough(
				new TransformStream<Uint8Array, Uint8Array>({
					transform(chunk, controller) {
						counter.bytes += chunk.byteLength;
						controller.enqueue(chunk);
					},
				}),
			);
		}
	}
	vi.stubGlobal("DecompressionStream", Counted);
	return counter;
}

/**
 * `ref` with its followed state member `member` followed until its host closes (ERNDL-1242: a `listOf` member has a
 * value, and its list runs, only while something follows it).
 */
export async function following<M extends string, R extends { readonly [K in M]: Watchable<JsonValue> }>(
	ref: R,
	member: M,
): Promise<R> {
	// A listener that takes every frame, as a screen's: a watch not started would keep its frames pending.
	(await ref[member].watch(BACKGROUND_CONTEXT)).start(async () => {});
	return ref;
}
