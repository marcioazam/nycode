// Where a reference's binding stands (§7): waiting for its object, bound to it, waiting in the host's unbound index,
// refused, or released.

import { BACKGROUND_CONTEXT } from "../../../context/index.ts";
import type { Contract } from "../../../contracts/index.ts";
import { NO_GRANTS } from "../../../contracts/internal.ts";
import { ChordError, type FailureCause } from "../../../data/index.ts";
import { sameCause } from "../../../data/internal.ts";
import type { Batch } from "../../../state/internal.ts";
import type { ChordObject } from "../../object/object.ts";
import type { Unserved } from "../../queries/named-query.ts";
import { type Ended, type Failed, LOADING, ReferenceState, type RefState } from "../ref-state.ts";
import type { ReferenceKeys } from "../reference-keys.ts";
import type { ReferenceSource } from "../reference-source.ts";
import type { Target } from "./target.ts";

/**
 * Where a binding stands. `unbound`: waiting for its object's activation to bind it (a `self.get`); `waiting`: in the
 * host's unbound index, `place` checking it again when woken: before the publication (no `failure`: `loading`), or after
 * a check that found no fitting provider (`failed { waiting }`, `not_served` or `version`); `refused`: a broken refusal
 * (a `hostAddress` or `authorize` that threw or refused) until `ref.retry()` places it again; a released binding keeps
 * nothing but its name and its end (`ref.state`'s `ended`). `dependent` is the object whose attempt declared the
 * reference with `self.get`, `undefined` for `host.get`, `host.hold` and `ctx.get`.
 */
export type BindingState =
	| {
			readonly kind: "unbound";
			readonly batch: Batch;
			readonly dependent: ChordObject | undefined;
	  }
	| {
			readonly kind: "bound";
			readonly batch: Batch;
			readonly dependent: ChordObject | undefined;
			readonly target: Target;
	  }
	| {
			readonly kind: "waiting";
			readonly batch: Batch;
			readonly dependent: ChordObject | undefined;
			readonly failure: Failed | undefined;
			readonly place: () => void;
			/** Takes it out of the index (it ended). */
			readonly leave: () => void;
	  }
	| {
			readonly kind: "refused";
			readonly batch: Batch;
			readonly dependent: ChordObject | undefined;
			readonly failure: Failed;
			readonly bind: () => void;
	  }
	| { readonly kind: "released"; readonly state: Ended };

/** Where a binding stands for its member reads (`boundOf`): its bound object, or why none serves. */
export type Bound = { readonly kind: "bound"; readonly target: Target } | Unserved;

/**
 * The bound object unless it failed, by its state: `loading` before the binding (unbound, or waiting with no failure
 * yet), `failed` with the error of its failure or release.
 */
export function boundOf(state: BindingState, refState: () => RefState, name: string): Bound {
	switch (state.kind) {
		case "bound": {
			const current = refState();
			// Its own state, no copy (the binding's state carries its target).
			return current.kind === "failed" ? { kind: "failed", error: current.cause.error } : state;
		}
		case "unbound":
			return { kind: "loading", error: new ChordError({ code: "not_ready", message: `${name}: not live yet` }) };
		case "waiting":
			if (state.failure === undefined) {
				return { kind: "loading", error: new ChordError({ code: "not_ready", message: `${name}: not live yet` }) };
			}
			return { kind: "failed", error: state.failure.cause.error };
		case "refused":
			return { kind: "failed", error: state.failure.cause.error };
		case "released":
			return { kind: "failed", error: state.state.error };
	}
}

/** The reference's state from its binding state and consumer contract. */
export function refStateOf(state: BindingState, contract: Contract | undefined): RefState {
	if (state.kind === "bound") {
		// A bound reference keeps its contract until it is released.
		const { version, fingerprint } = contract!;
		const shown = state.target.stateFor(version, fingerprint);
		// Live once its members have values (ERNDL-1242: a member its version has plain that its object's version
		// has followed has its first outcome): its getters, dependents and `ref.state` wait until then.
		return shown.kind === "live" && !state.target.hydratedFor(version) ? LOADING : shown;
	}
	if (state.kind === "waiting") return state.failure ?? LOADING;
	if (state.kind === "refused") return state.failure;
	return state.kind === "unbound" ? LOADING : state.state;
}

/** The error of the object's last failure while none went live since, or of the check that left it unbound. */
export function lastFailureOf(state: BindingState): ChordError | undefined {
	if (state.kind === "refused") return state.failure.cause.error;
	if (state.kind === "waiting") return state.failure?.cause.error;
	return state.kind === "bound" ? state.target.lastFailure : undefined;
}

/** A remote reference's projected grant (`to`) at its version, keyed by its target's grant set (`from`). */
export type GrantProjection = { readonly from: ReadonlySet<string>; readonly to: ReadonlySet<string> };

/** Creates the watchable `ReferenceState` for `state` (an ended one keeps no batch). */
export function createWatchableState(state: BindingState, read: () => RefState): ReferenceState {
	if (state.kind === "released") {
		const made = new ReferenceState(read, undefined);
		made.released(state.state);
		return made;
	}
	return new ReferenceState(read, state.batch);
}

/** Projects `state`'s bound target's grant set at `version`, reusing `previous` when the target's set did not change. */
export function projectGrant(
	state: BindingState,
	version: number,
	previous: GrantProjection | undefined,
): GrantProjection {
	const target = state.kind === "bound" ? state.target : undefined;
	const granted = target?.granted ?? NO_GRANTS;
	if (previous?.from === granted) return previous;
	const to = target === undefined ? NO_GRANTS : target.grantedFor(version);
	return { from: granted, to };
}

/**
 * Next waiting failure for `cause` (reuses `last` when `cause` is the same failure, so waiting again for the same
 * cause produces no change and no frame).
 */
export function waitedFailure(cause: FailureCause | undefined, last: Failed | undefined): Failed | undefined {
	if (cause !== undefined) void cause.error.stack;
	const same = cause !== undefined && last !== undefined && sameCause(last.cause, cause);
	return cause === undefined || same ? last : { kind: "failed", cause, retryAt: undefined };
}

/** Ends a binding's member sources and held keys, inside `batch` only when something still follows them. */
export function endBindingSources(
	batch: Batch,
	sources: ReadonlyMap<string, ReferenceSource> | undefined,
	keys: ReferenceKeys | undefined,
	error: ChordError,
): void {
	const finish = (): void => {
		for (const source of sources?.values() ?? []) source.end(error);
		keys?.end(error);
	};
	const used = keys !== undefined || [...(sources?.values() ?? [])].some((source) => source.inUse);
	if (used) batch.within(finish, BACKGROUND_CONTEXT);
	else finish();
}
