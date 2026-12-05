// A reference's waits for its state (§7): getters and member watches before the first binding resolve once its state
// is what they need, checked at every change, and reject with the reference's end.

import type { Context } from "../../../context/index.ts";
import type { ChordError } from "../../../data/index.ts";
import type { RefState } from "../ref-state.ts";

/** What a wait for a state decides at each change. */
export type Decision =
	| { readonly kind: "wait" }
	| { readonly kind: "done" }
	| { readonly kind: "failed"; readonly error: unknown };

export const WAIT: Decision = { kind: "wait" };

export const DONE: Decision = { kind: "done" };

/** A wait for a state: checked at every change, rejected with the reference's end. */
type Waiter = { readonly check: () => void; readonly end: (error: ChordError) => void };

/** The waits of one reference, each settled once: by its decision, the reference's end or its context's abort. */
export class StateWaits {
	#waiters: Set<Waiter> | undefined;

	/**
	 * Settles once `decide` does for `state()`, checked now and at every `check`; rejects at `end` (with its error) or
	 * when `context` aborts.
	 */
	until(decide: (state: RefState) => Decision, state: () => RefState, context: Context): Promise<void> {
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const signal = context.abortSignal;
		const settle = (done: () => void): void => {
			this.#forget(waiter);
			signal?.removeEventListener("abort", abort);
			done();
		};
		const waiter: Waiter = {
			check: () => {
				const decision = decide(state());
				if (decision.kind === "done") settle(resolve);
				else if (decision.kind === "failed") settle(() => reject(decision.error));
			},
			end: (error) => settle(() => reject(error)),
		};
		const abort = (): void => settle(() => reject(signal?.reason));
		this.#waiters ??= new Set();
		this.#waiters.add(waiter);
		signal?.addEventListener("abort", abort, { once: true });
		if (signal?.aborted) abort();
		else waiter.check();
		return promise;
	}

	/**
	 * Calls `moved` at every change of the reference's state from now on, until the returned release or `end`.
	 * Not called now: its caller does that once it kept the release, which that first telling may need.
	 */
	follow(moved: () => void): () => void {
		const end = (): void => this.#forget(waiter);
		const waiter: Waiter = { check: moved, end };
		this.#waiters ??= new Set();
		this.#waiters.add(waiter);
		return end;
	}

	/** The state may have changed: every wait decides again. */
	check(): void {
		if (this.#waiters !== undefined) for (const waiter of [...this.#waiters]) waiter.check();
	}

	/** The reference ended: every wait rejects with `error`. */
	end(error: ChordError): void {
		// Each removes itself; promise reactions run later.
		if (this.#waiters !== undefined) for (const waiter of this.#waiters) waiter.end(error);
	}

	/** `waiter` waits no more; the set goes with its last one (a getter's wait is over once its reference is live). */
	#forget(waiter: Waiter): void {
		const waiters = this.#waiters;
		if (waiters === undefined) return;
		waiters.delete(waiter);
		if (waiters.size === 0) this.#waiters = undefined;
	}
}
