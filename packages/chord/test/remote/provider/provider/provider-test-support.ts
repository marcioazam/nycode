// Wire helpers, servers and test contracts shared by the provider tests of this directory.

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { type Contract, int, map, method, obj, remote } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet, type FacetHost } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart, type Message } from "../../../../src/link/internal.ts";
import { constant } from "../../../../src/state/index.ts";
import { SERVER_ADDRESS, Server, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	Notes,
	type NotesProbe,
	RawPeer,
	rawLinked,
	serveNotes,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { metered } from "../../../support/observation.ts";

/** Sends a hold of `Type` (its own version and fingerprint unless overridden), of `origin` when given. */
export function hold(
	peer: RawPeer,
	id: number,
	Type: Contract,
	params: unknown,
	override: Partial<Contract> = {},
	origin?: number,
) {
	const { name: type, version, fingerprint } = { ...Type, ...override };
	const from = origin === undefined ? {} : { origin };
	peer.send({
		kind: "hold",
		...from,
		hold: id,
		type,
		version,
		fingerprint,
		params: jsonPart(params),
		address: SERVER_ADDRESS,
	});
}

/** Sends a call of the method at index `method` of the binding's grant, with `args` (none when left out). */
export function call(peer: RawPeer, id: number, holdId: number, method: number, args?: unknown, origin?: number) {
	const from = origin === undefined ? {} : { origin };
	const payload = args === undefined ? {} : { args: jsonPart(args) };
	peer.send({ kind: "call", ...from, call: id, hold: holdId, method, ...payload });
}

/** A remote type kept per id. */
export const Kept = remote("app.kept", {
	version: 1,
	params: { id: int() },
	hostAddress: () => Server(),
	state: { n: int() },
});

/** The wire's indexes of `Notes`' reader grant. */
export const READER = wireNames(Notes);

export const { add, fail, wait } = EDITOR.methods as { add: number; fail: number; wait: number };

/**
 * A server serving `Notes` and a raw consumer peer stamped `child`, with the server's `callWindow` and the link trusted
 * when given.
 */
export async function notesServer(
	child: TestPrincipal = { kind: "owner" },
	role: "child" | "parent" = "child",
	options: { readonly callWindow?: number; readonly trusted?: boolean } = {},
) {
	let probe: NotesProbe | undefined;
	const linked = await rawLinked(
		(h) => {
			probe = serveNotes(h);
		},
		{ child, role, ...options },
	);
	return { ...linked, probe: probe! };
}

/** A store whose `fill` sets `cells[0..n)` to a value in one commit: `n` leaf ops on distinct paths. */
export const Grid = remote("app.grid", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { grid: obj({ cells: map(int()) }), one: int() },
	methods: { fill: method(obj({ n: int(), value: int() })) },
});

const GridDoc = defineDocument("grid", {
	schema: obj({ cells: map(int()) }),
	version: 1,
	initial: () => ({ cells: {} }),
});

/** Serves `Grid` on `h`. */
export function serveGrid(h: FacetHost<TestPrincipal>): void {
	h.serve(Grid, (_, _principal, self) => {
		const grid = self.document(GridDoc);
		return {
			grid,
			one: constant(1),
			fill: async ({ n, value }, ctx) => {
				await grid.change((draft) => {
					for (let cell = 0; cell < n; cell++) draft.cells[`c${cell}`] = value;
				}, ctx);
				return null;
			},
		};
	});
}

/** A server serving `Notes` and `Grid` to a raw peer that acks only when told, the link's context counting. */
export async function slowConsumer(role: "child" | "parent" = "child") {
	const counting = await metered();
	const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
	await server.load(
		[
			{
				name: "@test/app",
				facet: defineFacet<TestPrincipal>((h) => {
					serveNotes(h);
					serveGrid(h);
				}),
			},
		],
		context,
	);
	const [a, b] = memoryLinkPair();
	const options = { principal: { kind: "owner" }, codec: testCodec() } as const;
	if (role === "parent") server.connect(a, options, counting.context);
	else server.accept(a, options, counting.context);
	const peer = new RawPeer(b, { ack: false });
	await transported();
	return { server, peer, counts: counting.counts };
}

/** The `state` messages received and not taken. */
export function statesOf(peer: RawPeer): Extract<Message, { kind: "state" }>[] {
	return peer.received.filter((message) => message.kind === "state");
}

/** The `bound` and `state` messages received and not taken, by kind. */
export function windowed(peer: RawPeer): string[] {
	return peer.kinds().filter((kind) => kind === "bound" || kind === "state");
}

export const GRID = wireNames(Grid);

/** Every served hold of this file, weakly. */

/** `Halves`: a constant, and a member that fails once `set(2)`. */
export const Halves = remote("app.halves", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { one: int(), half: int() },
	methods: { set: method(int()) },
});

export const HALVES = wireNames(Halves);

export function notesHold(id: number): Extract<Message, { kind: "hold" }> {
	const { name: type, version, fingerprint } = Notes;
	return {
		kind: "hold",
		hold: id,
		type,
		version,
		fingerprint,
		params: jsonPart({ session: "S1" }),
		address: SERVER_ADDRESS,
	};
}
