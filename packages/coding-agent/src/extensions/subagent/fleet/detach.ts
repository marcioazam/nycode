/**
 * Ctrl+B for foreground subagent calls (main session only). A call runs inside an
 * AsyncLocalStorage store so trackers started deep in run.ts find their call and can be
 * flipped to background when the user detaches it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { sharedSlot } from "../../_shared/seams/shared-slot.ts";

export interface ForegroundCall {
	readonly isDetached: boolean;
	readonly detached: Promise<void>;
	trackers: Set<{ markBackground(): void }>;
}

export type DetachRaceResult<T> = { kind: "done"; done: T } | { kind: "detached"; detached: Promise<T> };

interface CallInternal {
	call: ForegroundCall;
	isDetached: boolean;
	trackers: Set<{ markBackground(): void }>;
	resolveDetached: () => void;
}

// One slot on globalThis: the fleet source is memoised by the first module instance, so after
// /reload a second instance of this file must see the same calls (Ctrl+B).
interface DetachState {
	als: AsyncLocalStorage<ForegroundCall>;
	inFlight: Set<CallInternal>;
	internals: WeakMap<ForegroundCall, CallInternal>;
}
const detachSlot = sharedSlot<DetachState>("fleet.detach");
function state(): DetachState {
	const existing = detachSlot.get();
	if (existing) return existing;
	const created: DetachState = {
		als: new AsyncLocalStorage<ForegroundCall>(),
		inFlight: new Set(),
		internals: new WeakMap(),
	};
	detachSlot.set(created);
	return created;
}

export function runDetachable<T>(work: (call: ForegroundCall) => Promise<T>): {
	call: ForegroundCall;
	result: Promise<T>;
} {
	let isDetached = false;
	let resolveDetached: () => void = () => {};
	const detached = new Promise<void>((resolve) => {
		resolveDetached = resolve;
	});
	const trackers = new Set<{ markBackground(): void }>();
	const call: ForegroundCall = {
		get isDetached() {
			return isDetached;
		},
		detached,
		trackers,
	};
	const internal: CallInternal = {
		call,
		get isDetached() {
			return isDetached;
		},
		set isDetached(value: boolean) {
			isDetached = value;
		},
		trackers,
		resolveDetached,
	};
	const { als, inFlight, internals } = state();
	internals.set(call, internal);
	inFlight.add(internal);
	return { call, result: als.run(call, () => work(call)) };
}

export function currentForegroundCall(): ForegroundCall | undefined {
	return state().als.getStore();
}

export function finishForeground(call: ForegroundCall): void {
	const { inFlight, internals } = state();
	const internal = internals.get(call);
	if (internal) inFlight.delete(internal);
}

/** Finite per-process cap on automatically detached batches; shared with background singles
 * (runBackgroundMode counts both), so the total never passes it. Manual Ctrl+B is not counted. */
export const MAX_AUTO_DETACHED_BATCHES = 8;

interface AutoSlots {
	held: number;
}
const autoSlots = sharedSlot<AutoSlots>("fleet.auto-batch-slots");
function slots(): AutoSlots {
	const existing = autoSlots.get();
	if (existing) return existing;
	const created: AutoSlots = { held: 0 };
	autoSlots.set(created);
	return created;
}

export function activeAutoBatchSlots(): number {
	return slots().held;
}

/** Synchronously takes one slot unless `held + activeBackground` already reached the cap;
 * the returned release is idempotent. */
export function reserveAutoBatchSlot(activeBackground = 0): (() => void) | undefined {
	const s = slots();
	if (s.held + activeBackground >= MAX_AUTO_DETACHED_BATCHES) return undefined;
	s.held++;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		s.held--;
	};
}

export function hasForeground(): boolean {
	return state().inFlight.size > 0;
}

/** Moves one call to the background (the shared step of Ctrl+B and the automatic detach); false when it already was. */
export function detachCall(call: ForegroundCall): boolean {
	const { inFlight, internals } = state();
	const internal = internals.get(call);
	if (!internal || internal.isDetached) return false;
	internal.isDetached = true;
	for (const tracker of internal.trackers) tracker.markBackground();
	internal.resolveDetached();
	inFlight.delete(internal);
	return true;
}

export function detachAll(): number {
	let moved = 0;
	for (const internal of [...state().inFlight]) if (detachCall(internal.call)) moved++;
	return moved;
}

/**
 * Runs `work` as a detachable call tied to the turn's signal. Before a detach the turn's abort
 * reaches the work and takes the call out of the detachable set at once, so a Ctrl+B pressed while
 * the abort settles cannot revive it; after a detach the turn's abort no longer reaches it.
 */
export async function raceDetach<T>(
	outer: AbortSignal | undefined,
	work: (signal: AbortSignal, call: ForegroundCall) => Promise<T>,
	autoDetach = false,
): Promise<DetachRaceResult<T>> {
	const ctl = new AbortController();
	if (outer?.aborted) ctl.abort();
	const { call, result } = runDetachable((c) => work(ctl.signal, c));
	const onAbort = (): void => {
		if (call.isDetached) return;
		finishForeground(call);
		ctl.abort();
	};
	if (outer?.aborted) onAbort();
	else {
		outer?.addEventListener("abort", onAbort, { once: true });
		// Only this call moves (never its siblings); a turn already aborted stays aborted.
		if (autoDetach) detachCall(call);
	}
	const winner: Promise<DetachRaceResult<T>> = result.then((done) => ({ kind: "done", done }));
	winner.catch(() => {});
	try {
		return (
			(await Promise.race([winner, call.detached.then(() => undefined)])) ?? {
				kind: "detached",
				detached: result,
			}
		);
	} finally {
		finishForeground(call);
		outer?.removeEventListener("abort", onAbort);
	}
}
