// Tests of routines (§14): `on` (the first call with the current value, folding, no overlap, retries after a throw
// with the whole value, retirements, the source ending or failing, native sources, facets), `onLive` (returning,
// retries, the backoff reset after a long run, aborts), the drain and `host.close`, and what routines leave behind.
//
// Documents, contracts and sources shared by the routine tests of this directory.

import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, obj } from "../../../../src/contracts/index.ts";
import { defineDocument, type SingletonHandle } from "../../../../src/documents/index.ts";
import type { HostError, Self } from "../../../../src/host/index.ts";
import {
	NativeWatch,
	type NativeWatchable,
	type NativeWatchCall,
	Watch,
	type Watchable,
	type WatchCall,
} from "../../../../src/watch.ts";
import { loaded } from "../../../support/hosts.ts";

/** What an `on` handler gets: a watch's value call. */
export type WatchValueCall<T> = Extract<WatchCall<T>, { kind: "value" }>;
export type NativeWatchValueCall<T> = Extract<NativeWatchCall<T>, { kind: "value" }>;

export const Doc = defineDocument("doc", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

/** A host-lifetime object with a counter document and `bump`; its factory declares routines with `routines`. */
export const Store = local("app.store", { version: 1, params: {}, members: { n: int(), bump: method() } });

/** The same with params: it lives while referenced. */
export const Item = local("app.item", { version: 1, params: { id: int() }, members: { n: int(), bump: method() } });

/** Loads a host serving `Store`; `declare` declares its routines over its document. */
export async function store(
	declare: (doc: SingletonHandle<{ n: number }>, self: Self) => void,
	options: { readonly closeTimeout?: number; readonly telemetry?: InMemoryTelemetryContext } = {},
) {
	const loadedHost = await loaded(
		(h) =>
			h.serve(Store, (_, self) => {
				const doc = self.document(Doc);
				declare(doc, self);
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		options,
	);
	const ref = await loadedHost.host.get(Store, {}, context);
	return { ...loadedHost, ref };
}

/** Counts one up in one transaction. */
export async function bump(doc: SingletonHandle<{ n: number }>, ctx: Context): Promise<null> {
	await doc.change((d) => {
		d.n++;
	}, ctx);
	return null;
}

/**
 * A routine's calls, kept in a list a test waits on: `reached(count)` resolves once it holds `count` (a call after a
 * busy one comes a macrotask later, `settling`; a fixed wait for it lost the race on a loaded machine, ERNDL-1412).
 */
export function recorded<T>(): T[] & { reached(count: number): Promise<void> } {
	const waiting: { readonly count: number; readonly resolve: () => void }[] = [];
	const list: T[] = [];
	const push = (...items: T[]): number => {
		const length = Array.prototype.push.apply(list, items);
		for (const each of waiting.splice(0)) {
			if (length >= each.count) each.resolve();
			else waiting.push(each);
		}
		return length;
	};
	const reached = (count: number): Promise<void> => {
		if (list.length >= count) return Promise.resolve();
		const { promise, resolve } = Promise.withResolvers<void>();
		waiting.push({ count, resolve });
		return promise;
	};
	// Not enumerable: `toEqual` compares the calls alone.
	Object.defineProperties(list, { push: { value: push }, reached: { value: reached } });
	return list as T[] & { reached(count: number): Promise<void> };
}

/** The routine reports among `errors`, as `kind #position: message`. */
export function reports(errors: readonly HostError[]): string[] {
	return errors.flatMap((error) =>
		error.kind === "routine_failed"
			? [`${error.routine.kind} #${error.routine.position}: ${(error.error as Error).message}`]
			: [],
	);
}

/** A JSON watchable (Chord's shared `Watch`) the test advances by hand, as a Durable document would. */
export function jsonSource(initial: { n: number }) {
	let value = initial;
	const watches = new Set<Watch<{ n: number }>>();
	const source: Watchable<{ n: number }> = {
		get value() {
			return value;
		},
		async watch(ctx) {
			const watch: Watch<{ n: number }> = new Watch(
				value,
				() => watches.delete(watch),
				() => {},
			);
			watches.add(watch);
			if (ctx.abortSignal !== undefined) watch.observeAbort(ctx.abortSignal);
			return watch;
		},
	};
	const advance = (call: WatchCall<{ n: number }>): void => {
		if (call.kind === "value") value = call.value;
		for (const watch of watches) watch.advance(call, context);
	};
	return { source, advance };
}

/** A native watchable the test sets and ends by hand. */
export function writable<T>(initial: T) {
	let value = initial;
	const watches = new Set<NativeWatch<T>>();
	const source: NativeWatchable<T> & { set(next: T): void; end(): void } = {
		get value() {
			return value;
		},
		async watch(ctx) {
			const watch: NativeWatch<T> = new NativeWatch(
				value,
				() => watches.delete(watch),
				() => {},
			);
			watches.add(watch);
			if (ctx.abortSignal !== undefined) watch.observeAbort(ctx.abortSignal);
			return watch;
		},
		set(next) {
			value = next;
			for (const watch of watches) watch.advance(next, context);
		},
		end() {
			for (const watch of watches) watch.end({ kind: "ended" });
		},
	};
	return { source, watches };
}
