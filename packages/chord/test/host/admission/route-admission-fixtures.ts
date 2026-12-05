// Shared declarations of the `route-admission` tests (split for the 800-line limit).

import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { local, map, method, obj, str } from "../../../src/contracts/index.ts";
import type { ChordError } from "../../../src/data/index.ts";
import { defineDocument } from "../../../src/documents/index.ts";
import { allow, deny, type FacetHost, type Host, type RouteOptions } from "../../../src/host/index.ts";
import { memoryLinkPair } from "../../../src/link/index.ts";
import { jsonPart, type Message } from "../../../src/link/internal.ts";
import type { Session, TestPrincipal } from "../../support/hosts.ts";
import { EDITOR, PlacedNotes, RawPeer, relayed, testCodec } from "../../support/links.ts";

export const Modes = defineDocument("gate.modes", {
	schema: obj({ modes: map(str()) }),
	version: 1,
	initial: () => ({ modes: {} as Record<string, string> }),
});

/** Who may reach which session, by principal kind and session: the store the route's admission reads. */
export const Gate = local("test.gate", {
	version: 1,
	params: {},
	members: { modes: map(str()), set: method(obj({ who: str(), mode: str() })) },
});

/** Serves `Gate` on the server. */
export function serveGate(facet: FacetHost<TestPrincipal>): void {
	facet.serve(Gate, (_, self) => {
		const state = self.document(Modes);
		return {
			modes: self.derive([state], ([s]) => s.modes),
			set: async ({ who, mode }, ctx) => {
				await state.change((draft) => {
					draft.modes[who] = mode;
				}, ctx);
				return null;
			},
		};
	});
}

/** The route's admission: `yes` in the gate for the principal's kind allows; `throw` makes the decision throw. */
export const admit: NonNullable<RouteOptions<TestPrincipal, typeof Session>["admit"]> = (principal, _address, self) =>
	self.derive([self.get(Gate, {}).modes], ([modes]) => {
		const mode = modes[principal.kind];
		if (mode === "throw") throw new Error("the gate threw");
		return mode === "yes" ? allow(null) : deny("no access");
	});

/** A relay whose route asks `admit`, and how the test sets a principal kind's mode. */
export async function gated(options: Parameters<typeof relayed>[0] = {}) {
	const relay = await relayed({ admit, server: serveGate, ...options });
	const gate = await relay.server.get(Gate, {}, context);
	const set = (mode: string, who = "owner") => gate.set({ who, mode }, context);
	return { ...relay, set };
}

/** `error`'s code, reason and message. */
export function told(error: unknown) {
	const { code, reason, message } = error as ChordError;
	return reason === undefined ? { code, message } : { code, reason, message };
}

/** A raw tab on a new link the server accepts as `principal`. */
export function rawTab(server: Host<TestPrincipal>, principal: TestPrincipal): RawPeer {
	const [a, b] = memoryLinkPair();
	server.accept(a, { principal, codec: testCodec() }, context);
	return new RawPeer(b);
}

/** Sends a hold of `PlacedNotes` for S1 with id `hold`. */
export function holdPlaced(peer: RawPeer, hold: number): void {
	peer.send({
		kind: "hold",
		hold,
		type: PlacedNotes.name,
		version: PlacedNotes.version,
		fingerprint: PlacedNotes.fingerprint,
		params: jsonPart({ session: "S1" }),
		address: { kind: "session", params: { id: "S1" } },
	});
}

/** A hold as a raw worker received it. */
export type Held = Extract<Message, { readonly kind: "hold" }>;

/** `held`'s binding on the raw worker: an editor's grant with `count`. */
export function bound(held: Held, count: number): Message {
	const members = [
		{ member: EDITOR.state.notes!, value: "[]" },
		{ member: EDITOR.state.count!, value: jsonPart(count) },
	];
	return {
		kind: "bound",
		origin: held.origin,
		holds: [{ hold: held.hold, granted: EDITOR.granted, members, failed: [] }],
	};
}

/** A `state` of `count` for `held` on the raw worker. */
export function state(held: Held, count: number): Message {
	const members = [{ member: EDITOR.state.count!, ops: jsonPart([["r", count]]) }];
	return {
		kind: "state",
		origin: held.origin,
		holds: [{ hold: held.hold, members, failed: [], retired: [], fresh: [] }],
	};
}
