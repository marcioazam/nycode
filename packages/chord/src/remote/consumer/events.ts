// Events arriving at a remote object over a link (decision "Events: fire-and-forget members"): which node of its live
// binding one goes to (dropped unopened when nothing taps it), and its delivery stamped with its counter value, dropped
// past the link's limits (counted; the hold stays bound).

import { isChordError } from "../../data/index.ts";
import type { EventNode, RefState } from "../../host/internal.ts";
import type { HostEvents } from "../../host/members/events.ts";
import type { JsonValue } from "../../json.ts";
import { type Part, parsePart } from "../../link/internal.ts";
import type { HostLink } from "../host-link.ts";
import type { Bound } from "./bound.ts";

/**
 * Where an event of member `member` (an index into the bound version's event members) goes: the live binding's node
 * for it, when something taps it; `undefined` when the value is to be dropped unopened (not live, no listener). Throws
 * on an index outside the bound version (a protocol error).
 */
export function eventNode(
	bound: Bound | undefined,
	state: RefState,
	member: number,
	label: string,
): EventNode | undefined {
	if (state.kind !== "live" || bound === undefined) return undefined;
	const name = bound.names.events[member];
	if (name === undefined) throw new Error(`${label}: no event member ${member}`);
	// A name of the binding's event members has its node.
	const node = bound.eventNode(name)!;
	return node.tapped ? node : undefined;
}

/**
 * The value of an event stamped `at` at `node`: opened within the link's limits (past them it is dropped, counted) and
 * pushed at the counter. Fresh JSON from the link: event values are never validated (as state, §30).
 */
export function deliver(node: EventNode, value: Part, at: number, link: HostLink, events: HostEvents): void {
	let json: string | Uint8Array;
	try {
		json = link.openPart(value, link.limits, link.context);
	} catch (error) {
		if (!isChordError(error, "too_large")) throw error;
		events.metrics.counter("chord.events.dropped").add(1, { reason: "too_large" });
		return;
	}
	events.push(node, parsePart(json) as JsonValue, at);
}
