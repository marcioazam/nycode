// Loaded hosts, restartable objects, test principals and host kinds shared by chord's tests.

import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import { BACKGROUND_CONTEXT, type Context } from "../../src/context/index.ts";
import { hostKind, int, local, method, type ParamsOf, str } from "../../src/contracts/index.ts";
import { ChordError } from "../../src/data/index.ts";
import {
	createHost,
	defineFacet,
	type FacetHost,
	type FacetSelf,
	type Host,
	type HostError,
	type PluginFailure,
	type Self,
	type StoreSelf,
} from "../../src/host/index.ts";
import type { Attempt } from "../../src/host/object/attempt.ts";
import type { ChordObject } from "../../src/host/object/object.ts";
import type { Store } from "../../src/store/store.ts";

/**
 * Fails the live attempt `self` as a runtime failure of its owner does (slice 6a §1.4); `objects` is the test file's
 * `instancesOf(ChordObject, "attempt")`, whose objects other than `self`'s ignore it.
 */
export function failLive(objects: readonly WeakRef<ChordObject>[], self: Self, error: ChordError): void {
	// The factory's `self` is its attempt.
	for (const object of objects) object.deref()?.failLive(self as unknown as Attempt, { kind: "broken", error });
}

/** A local type whose objects' attempts a test ends by hand (`restartable`); it ends with its last reference. */
export const Restartable = local("app.restartable", {
	version: 1,
	params: { id: int() },
	members: { touch: method() },
});

/** A local type with empty params whose attempts a test ends by hand (`storeRestartable`): it may persist (P3). */
export const StoreRestartable = local("app.store", { version: 1, params: {}, members: { touch: method() } });

/**
 * Serves `Restartable` with `factory` per attempt (its number from 1) and gets object 1 live. `fail()` fails the live
 * attempt as a runtime failure of its owner does (slice 6a §1.4); `retry()` asks for the next attempt and resolves
 * once it is live; `restart()` does both. `objects` is the test file's `instancesOf(ChordObject, "attempt")`; `serve` serves other
 * types on the same host.
 */
export function restartable(
	objects: readonly WeakRef<ChordObject>[],
	factory: (attempt: number, self: Self) => void,
	options: Parameters<typeof loaded>[1] & { readonly serve?: (host: FacetHost) => void } = {},
) {
	return restartableOf(Restartable, { id: 1 }, objects, factory, options);
}

/** As `restartable`, for `StoreRestartable`: its factories may declare tables and persisted documents. */
export function storeRestartable(
	objects: readonly WeakRef<ChordObject>[],
	factory: (attempt: number, self: StoreSelf) => void,
	options: Parameters<typeof loaded>[1] & { readonly serve?: (host: FacetHost) => void } = {},
) {
	return restartableOf(StoreRestartable, {}, objects, factory as (attempt: number, self: Self) => void, options);
}

async function restartableOf<C extends typeof Restartable | typeof StoreRestartable>(
	Type: C,
	params: ParamsOf<C>,
	objects: readonly WeakRef<ChordObject>[],
	factory: (attempt: number, self: Self) => void,
	options: Parameters<typeof loaded>[1] & { readonly serve?: (host: FacetHost) => void },
) {
	const attempts: Self[] = [];
	let started = 0;
	const { host, errors } = await loaded((h) => {
		options.serve?.(h);
		// Both types have the one method `touch`; the factory's `self` is the attempt either way.
		h.serve(Type as typeof Restartable, (_, self) => {
			factory(++started, self);
			attempts.push(self);
			return { touch: async () => null };
		});
	}, options);
	const get = () => host.get(Type as typeof Restartable, params as ParamsOf<typeof Restartable>, BACKGROUND_CONTEXT);
	const reference = await get();
	const fail = (): void => {
		failLive(objects, attempts.at(-1)!, new ChordError({ code: "unavailable", message: "boom" }));
	};
	const retry = async (): Promise<void> => {
		reference.retry();
		(await get()).release();
	};
	const restart = async (): Promise<void> => {
		fail();
		await retry();
	};
	return { host, errors, reference, attempts, fail, retry, restart };
}

/** A host with background errors collected, loaded with one facet (`@test/app`) whose setup is `setup`. */
export async function loaded(
	setup: (host: FacetHost, self: FacetSelf) => void,
	options: {
		readonly telemetry?: InMemoryTelemetryContext;
		readonly context?: Context;
		readonly closeTimeout?: number;
		readonly readyTimeout?: number;
		readonly reloadDrainTimeout?: number;
		readonly store?: Store;
	} = {},
): Promise<{ readonly host: Host; readonly errors: HostError[]; readonly failed: readonly PluginFailure[] }> {
	const errors: HostError[] = [];
	const { telemetry, closeTimeout, readyTimeout, reloadDrainTimeout, store } = options;
	const onError = (error: HostError) => errors.push(error);
	const host = createHost({
		...(telemetry === undefined ? {} : { telemetry }),
		...(closeTimeout === undefined ? {} : { closeTimeout }),
		...(readyTimeout === undefined ? {} : { readyTimeout }),
		...(reloadDrainTimeout === undefined ? {} : { reloadDrainTimeout }),
		...(store === undefined ? {} : { store }),
		onError,
	});
	const facets = [{ name: "@test/app", facet: defineFacet(setup) }];
	const { failed } = await host.load(facets, options.context ?? BACKGROUND_CONTEXT);
	return { host, errors, failed };
}

/**
 * A host with background errors collected, loaded with one facet per plugin, in the order given (`setups` by plugin
 * name).
 */
export async function loadedPlugins(
	setups: Readonly<Record<string, (host: FacetHost, self: FacetSelf) => void>>,
	options: { readonly telemetry?: InMemoryTelemetryContext; readonly readyTimeout?: number } = {},
): Promise<{ readonly host: Host; readonly errors: HostError[]; readonly failed: readonly PluginFailure[] }> {
	const errors: HostError[] = [];
	const host = createHost({ ...options, onError: (error) => errors.push(error) });
	const facets = Object.entries(setups).map(([name, setup]) => ({ name, facet: defineFacet(setup) }));
	const { failed } = await host.load(facets, BACKGROUND_CONTEXT);
	return { host, errors, failed };
}

/** The principals of the remote tests. */
export type TestPrincipal =
	| { kind: "owner" }
	| { kind: "guest"; session: string }
	| { kind: "server" }
	| { kind: "worker"; session: string };

/** The host kind of the test servers, where every test type but `PlacedNotes` lives. */
export const Server = hostKind("server");

/** `Server()` as a hold names it on the wire: the address of every test type served on the server. */
export const SERVER_ADDRESS = { kind: "server", params: {} };

/** The kind of the relay tests' workers: one per session. */
export const Session = hostKind("session", { id: str() });
