// The guard every synchronous observer of the Session runs behind, and how a Session's close ends what follows it.
import type { Context } from "@nycode/chord/context";
import { Watch, type WatchEnd } from "@nycode/chord/watch";
import type { Observation } from "../../session-types.ts";

/**
 * Run a host callback that must not fail its caller: a throw, or a promise it returns that rejects, goes to `onError`,
 * which is not awaited.
 */
export function contained(callback: () => unknown, onError: (error: unknown) => void): void {
	try {
		const result = callback();
		// Any thenable, also a promise from another realm; `Promise.resolve` adopts it with handlers of its own.
		if (typeof (result as { then?: unknown } | null)?.then === "function") Promise.resolve(result).catch(onError);
	} catch (error) {
		onError(error);
	}
}

/** A synchronous observer as Durable attaches it: `Observer` (`advance` gets a `WatchCall`) or `CommitObserver`. */
type SyncObserver<A> = { advance(call: A, context: Context): void; end(end: WatchEnd): void };

/** A guarded observer (`guardObserver()`) with its observation's detach. */
export type GuardedObserver<A> = SyncObserver<A> & { detach(): void };

/**
 * `observer`, a host's, behind the rule for observers that run at a commit's publication: one that throws, or whose
 * `advance` returns a promise that rejects, is reported through `report`, detached, and ended `listener_error`, so the
 * throw never reaches `adopt`; nothing reaches it after its detach or end, and from then on the guard references
 * neither it nor its source. `detach` is the source's; the returned `detach()` is the observation's.
 */
export function guardObserver<A>(
	observer: SyncObserver<A>,
	detach: () => void,
	report: (error: unknown, context?: Context) => void,
): GuardedObserver<A> {
	type Attached = {
		readonly observer: SyncObserver<A>;
		readonly detach: () => void;
		readonly report: (error: unknown, context?: Context) => void;
	};
	let attached: Attached | undefined = { observer, detach, report };
	/** Detach from the source once, and hand back what it was attached with. */
	const release = (): Attached | undefined => {
		const released = attached;
		attached = undefined;
		released?.detach();
		return released;
	};
	/** Report a throw of `current`'s `advance`, then detach and end it, unless that happened meanwhile. */
	const fault = (current: Attached, error: unknown, context: Context): void => {
		current.report(error, context);
		if (release() !== undefined) {
			const end: WatchEnd = { kind: "listener_error", error: toError(error) };
			contained(() => current.observer.end(end), current.report);
		}
	};
	return {
		advance: (call, context) => {
			const current = attached;
			if (current === undefined) return;
			try {
				const result: unknown = current.observer.advance(call, context);
				// Any thenable, as `contained()` takes it: a rejection is the observer's throw, after the fact.
				if (typeof (result as { then?: unknown } | null)?.then === "function") {
					Promise.resolve(result).catch((error: unknown) => fault(current, error, context));
				}
			} catch (error) {
				fault(current, error, context);
			}
		},
		end: (end) => {
			const ending = release();
			if (ending !== undefined) contained(() => ending.observer.end(end), ending.report);
		},
		detach: () => {
			release();
		},
	};
}

/** A listener's throw as the `Error` a `listener_error` end carries, as Chord's watch makes it. */
function toError(error: unknown): Error {
	if (error instanceof Error) return error;
	try {
		return new Error(String(error));
	} catch {
		return new Error(Object.prototype.toString.call(error));
	}
}

/** The end of an observer whose source closed. */
export const ENDED: WatchEnd = { kind: "ended" };

/**
 * How a Session's close ends what follows it (decision "Slice 8 S1"), made once per close: an app's watch `ended`; a
 * synchronous observer (an adapter following the Session, which may open it again) `failed` with "session closed", so
 * it follows the next Session; `ended` stays for an observed owner that ended (a task document's task). A failed
 * Session ends both `failed` with its error.
 */
export function closeEnds(failure: { readonly error: unknown } | undefined): {
	readonly watch: WatchEnd;
	readonly observer: WatchEnd;
} {
	if (failure !== undefined) {
		const failed: WatchEnd = { kind: "failed", error: failure.error };
		return { watch: failed, observer: failed };
	}
	return { watch: ENDED, observer: { kind: "failed", error: new Error("session closed") } };
}

/** The end `ends` give `follower`: a watch's, or an observer's. */
export function closeEndOf(follower: unknown, ends: ReturnType<typeof closeEnds>): WatchEnd {
	return follower instanceof Watch ? ends.watch : ends.observer;
}

/**
 * The `Observation` of a guarded observer attached at `value`. Built outside the attaching closure, so a detached
 * observation keeps nothing but `value` and the spent guard alive.
 */
export function observation<T>(value: T, guarded: { detach(): void }): Observation<T> {
	return { value, detach: () => guarded.detach() };
}
