// The event window of one origin on a link (decision "Events: fire-and-forget members"): the flush's admitted entries,
// this host's `event` messages in flight (at most the host's `eventWindow`) and a FIFO of tickets naming each message's sender.

import type { EventEntry, EventFlush, EventSender } from "../../host/internal.ts";
import { jsonPart, type OriginMessage, type WireEvent } from "../../link/internal.ts";
import { appended, NO_ITEMS } from "../../lists.ts";
import type { HostLink } from "../host-link.ts";

/** Who sent an `event` message in flight (its ticket): this host, or the upstream link a relay forwarded it from. */
type EventTicket = { readonly kind: "local" } | { readonly kind: "relayed"; readonly from: HostLink };

/** This host's own message in flight. */
const LOCAL = { kind: "local" } as const;

/** What an event window belongs to: the provider side of its origin, which flushes it and sends on its link. */
export type EventOwner = EventSender & { readonly link: HostLink; send(message: OriginMessage): void };

/** The event window of one provider side. */
export class EventWindow {
	readonly #owner: EventOwner;
	/** The flush's entries for this origin's holds served here, until `send`. */
	#events: readonly WireEvent[] = NO_ITEMS;
	readonly #tickets: EventTicket[] = [];
	/** This host's own `event` messages in flight. */
	#inFlight = 0;

	constructor(owner: EventOwner) {
		this.#owner = owner;
	}

	/**
	 * An event flush's entry for served hold `hold`'s event member `member` (an index into its binding's). While
	 * this host's event window is full for this origin it is dropped as visited (counted), before anything is encoded:
	 * nothing waits for a slow consumer, and no value is encoded only to be dropped (the window cannot change during a
	 * flush: acks arrive in other turns, and this side sends one message per flush). Otherwise it is queued for this
	 * flush's message of this origin, its value encoded once for every hold and link of the host (`part`).
	 */
	queue(hold: number, member: number, entry: EventEntry, flush: EventFlush): void {
		const { link } = this.#owner;
		const { metrics, eventWindow } = link.host;
		if (this.#inFlight >= eventWindow) {
			metrics.counter("chord.events.dropped").add(1, { reason: "window" });
			return;
		}
		if (this.#events.length === 0) flush.sending(this.#owner);
		if (entry.part === undefined) {
			entry.part = link.part(jsonPart(entry.value), link.context);
			metrics.counter("chord.events.encodes").add(1);
		}
		this.#events = appended(this.#events, { hold, member, at: entry.at, value: entry.part });
	}

	/** The event flush visited every entry: the admitted entries go as one `event` message of the origin, taking a slot. */
	send(): void {
		const events = this.#events;
		this.#events = NO_ITEMS;
		// The side closed during the flush.
		if (events.length === 0) return;
		this.#inFlight++;
		this.#tickets.push(LOCAL);
		this.#owner.link.host.metrics.counter("chord.events.sent").add(events.length);
		// A list of its own (`Message` types it mutable): `appended` made it from the shared empty one, never written
		// again once handed off here.
		this.#owner.send({ kind: "event", events: events as WireEvent[] });
	}

	/** A relay forwarded an `event` message of upstream link `from`. */
	relayed(from: HostLink): void {
		this.#tickets.push({ kind: "relayed", from });
	}

	/**
	 * Its consumer consumed `count` more `event` messages, the first tickets: this host's own free slots of the window,
	 * a relayed one is returned to its link, summed per link (`undefined` when none was relayed).
	 */
	ack(count: number): Map<HostLink, number> | undefined {
		let returned: Map<HostLink, number> | undefined;
		for (let consumed = 0; consumed < count; consumed++) {
			const ticket = this.#tickets.shift();
			if (ticket === undefined) break;
			if (ticket.kind === "local") {
				this.#inFlight--;
				continue;
			}
			returned ??= new Map();
			returned.set(ticket.from, (returned.get(ticket.from) ?? 0) + 1);
		}
		return returned;
	}

	/** Whether no `event` message is in flight. */
	get drained(): boolean {
		return this.#tickets.length === 0;
	}

	/** The side closed: what the flush admitted and did not send yet is forgotten. */
	clear(): void {
		this.#events = NO_ITEMS;
	}
}
