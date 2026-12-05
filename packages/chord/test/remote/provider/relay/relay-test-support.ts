// Helpers, contracts and link wrappers shared by the relay tests of this directory.

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, remote, str, whileFollowed } from "../../../../src/contracts/index.ts";
import { type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart, type Message } from "../../../../src/link/internal.ts";
import { RelayedHold } from "../../../../src/remote/provider/relay.ts";
import { SERVER_ADDRESS, Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	EDITOR,
	Notes,
	PlacedNotes,
	RawPeer,
	rawWorkers,
	relayed,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import { instancesOf } from "../../../support/observation.ts";

/** Every relayed hold started in this file, weakly. */
export const relayedHolds = instancesOf(RelayedHold, "start");

export const READER = wireNames(PlacedNotes);

export const { wait, add } = EDITOR.methods as { wait: number; add: number };

/** A server routing to raw workers, and a raw tab on a link it accepted as `principal`. */
export async function rawRelay(options: { readonly principal?: TestPrincipal; readonly calls?: number } = {}) {
	const workers: RawPeer[] = [];
	const relay = await relayed({ resolve: rawWorkers(workers, { calls: options.calls }) });
	const tab = rawTab(relay.server, options.principal);
	return { ...relay, workers, raw: tab };
}

/**
 * A raw tab on a new link the server accepts as `principal` (owner by default), trusted when `trusted`; it acknowledges
 * `bound` and `state` by itself unless `ack` is false.
 */
export function rawTab(
	server: Awaited<ReturnType<typeof relayed>>["server"],
	principal?: TestPrincipal,
	trusted = false,
	ack = true,
): RawPeer {
	const [a, b] = memoryLinkPair();
	server.accept(a, { principal: principal ?? { kind: "owner" }, codec: testCodec(), trusted }, context);
	return new RawPeer(b, { ack });
}

/** The ids of the calls a raw peer received, in order. */
export function callsOf(peer: RawPeer): number[] {
	return peer.received.flatMap((message) => (message.kind === "call" ? [message.call] : []));
}

/** The ids of the calls a raw tab got an answer for (`result` or `error`), with the error's message, in order. */
export function answersOf(peer: RawPeer): (readonly [number, string])[] {
	return peer.received.flatMap((message) => {
		if (message.kind === "result") return [[message.call, "ok"] as const];
		if (message.kind !== "error") return [];
		const { error } = message.error as { readonly error: { readonly message: string } };
		return [[message.call, error.message] as const];
	});
}

/** A chord error on the wire. */
export function wireChord(code: string, message: string) {
	return { kind: "chord" as const, error: { code, message } };
}

/** Sends a hold of `PlacedNotes` for `session` with id `hold`, naming its address. */
export function holdPlaced(peer: RawPeer, hold: number, session = "S1"): void {
	peer.send({
		kind: "hold",
		hold,
		type: PlacedNotes.name,
		version: PlacedNotes.version,
		fingerprint: PlacedNotes.fingerprint,
		params: jsonPart({ session }),
		address: { kind: "session", params: { id: session } },
	});
}

/** A remote feed on a session's worker: one followed member, its id. */
export const PlacedFeed = remote("app.placed-feed", {
	version: 1,
	params: { session: str(), id: int() },
	hostAddress: ({ session }) => Session({ id: session }),
	state: { items: whileFollowed(int()) },
});

/** Sends a hold of `PlacedFeed` `id` on session S1 with id `hold`, naming its address and following its `items`. */
export function holdFeed(peer: RawPeer, hold: number, id: number): void {
	peer.send({
		kind: "hold",
		hold,
		type: PlacedFeed.name,
		version: PlacedFeed.version,
		fingerprint: PlacedFeed.fingerprint,
		params: jsonPart({ session: "S1", id }),
		address: { kind: "session", params: { id: "S1" } },
		follows: { members: [0], n: 1 },
	});
}

/** Sends a hold of `Notes` (served by the server) for `session` with id `hold`. */
export function holdNotes(peer: RawPeer, hold: number, session: string): void {
	peer.send({
		kind: "hold",
		hold,
		type: Notes.name,
		version: Notes.version,
		fingerprint: Notes.fingerprint,
		params: jsonPart({ session }),
		address: SERVER_ADDRESS,
	});
}

/** The raw worker at `index` once it exists (a resolve runs a turn after the hold arrived). */
export async function workerAt(workers: RawPeer[], index = 0): Promise<RawPeer> {
	for (let tries = 0; workers[index] === undefined && tries < 10; tries++) await transported();
	return workers[index]!;
}

/** A hold as a raw worker received it: its id and its origin, which every answer names. */
export type Held = { readonly hold: number; readonly origin?: number };

/** The origin field of an answer to `held`. */
export function originOf({ origin }: Held): { origin?: number } {
	return origin === undefined ? {} : { origin };
}

/** Binds `held` on a raw worker with `PlacedNotes` granted as an owner's (or a guest's) and `count`. */
export function bindPlaced(peer: RawPeer, held: Held, count = 0, grant = EDITOR): void {
	const members = [
		{ member: grant.state.notes!, value: "[]" },
		{ member: grant.state.count!, value: jsonPart(count) },
	];
	peer.send({
		kind: "bound",
		...originOf(held),
		holds: [{ hold: held.hold, granted: grant.granted, members, failed: [] }],
	});
}

/** A `state` of `count` for `holds` (of one origin) on a raw worker. */
export function countState(holds: readonly Held[], count: number): Extract<Message, { kind: "state" }> {
	const ops = jsonPart([["r", count]]);
	return {
		kind: "state",
		...originOf(holds[0]!),
		holds: holds.map(({ hold }) => ({
			hold,
			members: [{ member: EDITOR.state.count!, ops }],
			failed: [],
			retired: [],
			fresh: [],
		})),
	};
}

/**
 * A link end whose incoming messages can be held back (a slow tab): paused, they wait; resumed, they arrive in order.
 * `kinds` lists what arrived, decoded with the test codec.
 */
export function pausable(link: Link): { readonly link: Link; readonly kinds: string[]; pause(): void; resume(): void } {
	let paused = false;
	const held: Uint8Array[] = [];
	const kinds: string[] = [];
	let listener: (message: Uint8Array) => void = () => {};
	link.onMessage((message) => {
		kinds.push(testCodec().decode(message).kind);
		if (paused) held.push(message);
		else listener(message);
	});
	return {
		kinds,
		link: {
			send: (message) => link.send(message),
			close: () => link.close(),
			onClose: (close) => link.onClose(close),
			onMessage: (next) => {
				listener = next;
			},
		},
		pause: () => {
			paused = true;
		},
		resume: () => {
			paused = false;
			for (const message of held.splice(0)) listener(message);
		},
	};
}
