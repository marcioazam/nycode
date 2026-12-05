// The window of one provider side (design §3, invariant 2; decision "Relay flow control per origin"): at most K of
// this host's own `bound` and `state` messages unacknowledged, with what waits meanwhile (the touched holds' ops in
// their members' pending queues, the rebindings for the next slot, taking turns so neither starves the other), and
// past it only a turn's first bindings and a call's answer, each after the waiting state; the sender of every message
// in flight, so each `ack` reaches the host that sent it.

import type { Context } from "../../context/index.ts";
import type { BoundEntry, OriginMessage, StateEntry } from "../../link/internal.ts";
import { appended, NO_ITEMS } from "../../lists.ts";
import type { HostLink } from "../host-link.ts";
import type { Hold } from "./hold.ts";

/**
 * Who sent a `bound` or `state` message in flight: this host, the upstream link a relay forwarded it from, or for a
 * relayed `bound` that link and the holds it bound (their queued calls go before its `ack` does).
 */
export type Sender =
	| { readonly kind: "local" }
	| { readonly kind: "state"; readonly from: HostLink }
	| { readonly kind: "bound"; readonly from: HostLink; readonly holds: readonly number[] };

/** This host's own message in flight: shared. */
const LOCAL = { kind: "local" } as const;

/**
 * At most this many of this host's own `bound` and `state` messages unacknowledged per origin; past it only a turn's
 * first bindings and a call's answer, each with the one waiting-state message it sends first: at most two messages per
 * `hold` the consumer sent (design §3, invariant 2).
 */
const WINDOW = 2;

/** What an own window belongs to: the provider side of its origin, which sends on its link. */
export type WindowOwner = { readonly link: HostLink; send(message: OriginMessage): void };

/** What an `ack` answered, so the provider side does its part (fences, relayed holds, the upstream `ack`). */
export type Acked =
	| { readonly kind: "none" }
	| { readonly kind: "local" }
	| { readonly kind: "relayed"; readonly from: HostLink; readonly holds: readonly number[] };

/**
 * The window of one provider side. Ids are the origin's. This host's own `bound` and `state` messages go through it:
 * locally served holds wait while it is full; past it go, counted like any other, a hold's first `bound` (the holds
 * that bind for the first time in one turn share one) and a call's answer, each after the waiting state.
 */
export class OwnWindow {
	readonly #owner: WindowOwner;
	/** The sender of each `bound` and `state` message in flight, in order: the consumer acknowledges in order. */
	readonly #sent: Sender[] = [];
	/** This host's own messages in flight. */
	#inFlight = 0;
	/** How many of this host's own `bound` and `state` messages it sent, and how many its consumer acknowledged. */
	#ownSent = 0;
	#ownAcked = 0;
	/** Holds whose ops wait in their pending queues for a slot. */
	readonly #waiting = new Set<Hold>();
	/** Holds waiting for a slot to send a rebinding. */
	readonly #binding = new Set<Hold>();
	/** Holds whose first binding goes in this turn's `bound`, past the window. */
	readonly #answering = new Set<Hold>();
	/** Whether the turn's answers are scheduled: one microtask per turn, however often its set empties meanwhile. */
	#answersScheduled = false;
	/** The end of a turn that bound holds for the first time (`#sendAnswers`): one function, no closure per turn. */
	readonly #answerTurn = (): void => this.#sendAnswers();
	/** The waiting rebindings take the next slot: the last one went to waiting state while they waited. */
	#bindingTurn = false;
	/** When state began waiting for a slot (`performance.now()`), while some waits: `chord.backpressure.wait`. */
	#waitingSince: number | undefined;

	constructor(owner: WindowOwner) {
		this.#owner = owner;
	}

	get link(): HostLink {
		return this.#owner.link;
	}

	/** How many `bound` and `state` messages are in flight (this host's own and relayed): the side settles at none. */
	get inFlightMessages(): number {
		return this.#sent.length;
	}

	/** How many holds have ops waiting for a slot. */
	get waitingCount(): number {
		return this.#waiting.size;
	}

	/** The number the next of this host's own `bound` and `state` messages gets (counted from 1). */
	get nextOwn(): number {
		return this.#ownSent + 1;
	}

	/**
	 * Whether its consumer acknowledged this host's own message number `own`, so applied it: a call it sent after that
	 * arrives after the `ack` (one direction keeps its order).
	 */
	acknowledged(own: number): boolean {
		return this.#ownAcked >= own;
	}

	/** A message relayed from upstream joins the window's senders (its `ack` goes back to its sender). */
	push(sender: Sender): void {
		this.#sent.push(sender);
	}

	/**
	 * An `ack` answers the oldest message in flight: this host's own frees a slot, a relayed one is acknowledged to its
	 * upstream link. An ack crossing nothing in flight is ignored.
	 */
	ack(): Acked {
		const sender = this.#sent.shift();
		if (sender === undefined) return { kind: "none" };
		if (sender.kind === "local") {
			this.#inFlight--;
			this.#ownAcked++;
			this.#slotFreed();
			return { kind: "local" };
		}
		return { kind: "relayed", from: sender.from, holds: sender.kind === "bound" ? sender.holds : NO_ITEMS };
	}

	/**
	 * A hold's object is live for the first time since it was held: its `bound` answers the `hold`, past the window, in
	 * one message with every hold of this origin that binds for the first time in the same turn (a page's holds of
	 * objects live already, a publication waking several): queued now, sent at the end of the turn (a microtask).
	 */
	answer(hold: Hold): void {
		if (!this.#answersScheduled) {
			this.#answersScheduled = true;
			queueMicrotask(this.#answerTurn);
		}
		this.#answering.add(hold);
	}

	/**
	 * A hold's object is live again (after a reload's restart, a failure, an admission's change), or a relay marked its
	 * hold `rebind`: its `bound` goes now when a slot is free and nothing waits, else with the next free slot's
	 * rebindings.
	 */
	rebind(hold: Hold): void {
		if (this.#free) {
			this.sendOwn({ kind: "bound", holds: [hold.boundEntry(this.link.context)] });
		} else {
			this.#binding.add(hold);
		}
	}

	/** A hold stopped waiting for a slot or for its turn's answers: it was forgotten. */
	unbind(hold: Hold): void {
		this.#waiting.delete(hold);
		this.#binding.delete(hold);
		this.#answering.delete(hold);
		// Nothing waits any more: no wait to record.
		if (this.#waiting.size === 0) this.#waitingSince = undefined;
	}

	/** The side closed: the turn's answers running later find nothing of it. */
	clearAnswers(): void {
		this.#answering.clear();
	}

	/**
	 * The end of a batch that touched `holds`: while a slot is free and nothing waits, one `state` message with an
	 * entry per touched hold; otherwise each touched hold's ops join its pending queues until a slot frees.
	 */
	flush(holds: readonly Hold[], context: Context): void {
		// A hold touched in this batch may have left its binding since (a reload unbound it).
		if (this.#free) {
			let entries: readonly StateEntry[] = NO_ITEMS;
			for (const hold of holds) if (hold.bound) entries = appended(entries, hold.entry(context));
			if (entries.length > 0) this.sendOwn({ kind: "state", holds: entries });
			return;
		}
		// A bound hold never waits for its binding.
		for (const hold of holds) {
			if (!hold.bound) continue;
			hold.queue();
			this.#waiting.add(hold);
			this.#waitingSince ??= performance.now();
		}
	}

	/** Whether this host's next message goes out now: a slot is free and nothing waits for one. */
	get #free(): boolean {
		return this.#binding.size === 0 && this.#waiting.size === 0 && this.#inFlight < WINDOW;
	}

	/**
	 * A slot may be free: while there is room, the waiting state goes out as one message and the waiting rebindings as
	 * one `bound`, taking turns when both wait (state first), so neither a hold that keeps changing nor a stream of
	 * rebindings starves the other.
	 */
	#slotFreed(): void {
		const context = this.link.context;
		while (this.#inFlight < WINDOW) {
			if (this.#binding.size > 0 && (this.#waiting.size === 0 || this.#bindingTurn)) {
				const holds = [...this.#binding];
				this.#binding.clear();
				this.#bindingTurn = false;
				// Every snapshot in one synchronous step: the binding shows all of them at one moment.
				this.sendOwn({ kind: "bound", holds: holds.map((hold) => hold.boundEntry(context)) });
			} else if (this.#waiting.size > 0) {
				this.sendWaiting(context);
			} else {
				return;
			}
		}
	}

	/**
	 * The waiting state as one `state` message, taking a slot: a freed one, or one past the window before an answer (a
	 * call's, or a turn's first bindings); none when nothing is left of it. Waiting rebindings take the next slot.
	 */
	sendWaiting(context: Context): void {
		const holds = [...this.#waiting];
		this.#waiting.clear();
		this.#waited();
		this.#bindingTurn = this.#binding.size > 0;
		const entries: StateEntry[] = [];
		for (const hold of holds) {
			const entry = hold.pendingEntry(context);
			// Nothing left for it (ERNDL-1242: an unfollow dropped the only ops it waited with): no entry, no slot.
			if (entry.members.length > 0 || entry.failed.length > 0 || entry.retired.length > 0) entries.push(entry);
		}
		if (entries.length > 0) this.sendOwn({ kind: "state", holds: entries });
	}

	/** The waiting state went out (or its holds left): how long it waited for its slot is recorded. */
	#waited(): void {
		if (this.#waitingSince === undefined) return;
		this.link.host.metrics.histogram("chord.backpressure.wait").record(performance.now() - this.#waitingSince);
		this.#waitingSince = undefined;
	}

	/**
	 * The turn's first bindings as one `bound`, past the window (answers: each hold's first), after the waiting state,
	 * its snapshots taken in one synchronous step; none when every hold left meanwhile (released, unbound) or the side
	 * closed.
	 */
	#sendAnswers(): void {
		this.#answersScheduled = false;
		const holds = this.#answering;
		if (holds.size === 0) return;
		const context = this.link.context;
		// Every change committed before the snapshots reaches the consumer first, as before a call's answer: else a hold
		// bound now would show a commit whose ops for another hold still wait (one commit torn across holds).
		if (this.#waiting.size > 0) this.sendWaiting(context);
		const entries: BoundEntry[] = [];
		for (const hold of holds) entries.push(hold.boundEntry(context));
		holds.clear();
		this.sendOwn({ kind: "bound", holds: entries });
	}

	/** Sends one of this host's own `bound` or `state` messages, taking a slot (past the window for an answer). */
	sendOwn(message: Extract<OriginMessage, { readonly kind: "bound" | "state" }>): void {
		this.#inFlight++;
		this.#ownSent++;
		this.#sent.push(LOCAL);
		if (message.kind === "state") this.link.host.metrics.counter("chord.link.state_messages").add(1);
		this.#owner.send(message);
	}
}
