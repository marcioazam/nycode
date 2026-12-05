// What a grantable-model run follows: its references, consumers and failures, the settle bounds, and the provider
// objects and unbound waits the invariants count (split from `runner.ts` for the 800-line limit).

import type { BACKGROUND_CONTEXT as ctx } from "../../../src/context/index.ts";
import type { Contract } from "../../../src/contracts/index.ts";
import type { Host, RefState } from "../../../src/host/index.ts";
import { ChordObject } from "../../../src/host/object/object.ts";
import type { PluginFacet } from "../../../src/host/reload/staging.ts";
import { UnboundClock } from "../../../src/host/routing/unbound-clock.ts";
import type { JsonValue } from "../../../src/json.ts";
import type { NativeWatchHandle, WatchHandle } from "../../../src/watch.ts";
import type { TestPrincipal } from "../../support/hosts.ts";
import { instancesOf } from "../../support/observation.ts";
import type { Case } from "./case.ts";
import type { Consumer, Emitted, Memory, Received, View, World } from "./model.ts";
import type { Shared } from "./plugins.ts";

/** A reference of a dynamic contract version. */
export type DynRef = {
	readonly granted: ReadonlySet<string>;
	readonly state: { readonly value: RefState; watch(context: typeof ctx): Promise<NativeWatchHandle<RefState>> };
	retry(): void;
	release(): void;
	readonly [member: string]: unknown;
};

/**
 * What the runner follows of a reference's state, whatever its contract: its state watch's last value and this step's
 * frames, the state object last read (its identity), and the violations its watch found.
 */
export type Followed = {
	readonly label: string;
	readonly ref: DynRef;
	watched: RefState | undefined;
	frames: string[];
	read: { readonly state: RefState; readonly key: string } | undefined;
	readonly violations: string[];
};

/** A consumer of the grantable contract as the runner follows it. */
export type Held = Consumer &
	Followed & {
		memory: Memory;
		view: View;
		/** Every member object seen, by name: a member keeps its identity across bindings. */
		readonly handles: Map<string, unknown>;
		/** The event members subscribed to, by name. */
		readonly subscribed: Set<string>;
		readonly received: Received[];
		/** The grant it showed when last seen live (by its state watch or a check); empty after a denial. */
		lastGranted: readonly string[];
	};

/** A consumer of the keyed contract: its last bound values (watches keep them) and its key watches. */
export type KeyedHeld = Followed & {
	readonly id: number;
	readonly version: number;
	memory: ReadonlyMap<string, JsonValue> | undefined;
	bound: boolean;
	/** Its watches, by `member/key`, made once it was live. */
	readonly watches: Map<string, WatchHandle<JsonValue>>;
};

/** A failure: the step it happened at, its category (what shrinking keeps), and what was seen. */
export type Failure = { readonly step: number; readonly category: string; readonly message: string };

export const SETTLE_MIN = 12;
export const SETTLE_MAX = 600;

/** The provider's objects, to see a restart's open old attempt and to fail one live (test support's wrapping). */
export const objects = instancesOf(ChordObject, "hold");

/**
 * Every request waiting unbound on a host's clock, reported or not: Chord keeps no count, so the clock's `start` and
 * `stop` are wrapped (as `instancesOf` wraps methods). Cleared at each run: a closed host's clock stops nothing.
 */
export const unboundWaits = new Set<object>();
{
	const clock = UnboundClock.prototype;
	const { start, stop } = clock;
	clock.start = function (this: UnboundClock, request, waitingFor, error) {
		unboundWaits.add(request);
		start.call(this, request, waitingFor, error);
	};
	clock.stop = function (this: UnboundClock, request) {
		unboundWaits.delete(request);
		stop.call(this, request);
	};
}

/** Everything a run follows. */
export type Run = {
	readonly spec: Case;
	readonly world: World;
	readonly shared: Shared;
	readonly server: Host<TestPrincipal>;
	readonly client: Host<TestPrincipal>;
	readonly contracts: readonly Contract[];
	readonly keyedContracts: readonly Contract[];
	readonly consumers: Map<number, Held>;
	readonly keyedConsumers: Map<number, KeyedHeld>;
	/** The `Pinned` reader, when the keyed contract's v1 has a keyed member. */
	readonly pinned: { readonly ref: DynRef; memory: string | undefined } | undefined;
	readonly plugins: {
		world: PluginFacet<TestPrincipal>;
		provider?: PluginFacet<TestPrincipal>;
		keyed?: PluginFacet<TestPrincipal>;
	};
	link: { close(): void };
	emitted: Emitted;
	emits: number;
	readonly errors: string[];
};

/** Every reference the run follows. */
export function everyFollowed(state: Run): Followed[] {
	return [...state.consumers.values(), ...state.keyedConsumers.values()];
}

export function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
