// Documents, contracts and wire helpers shared by the RemoteObject tests of this directory.

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import { PluginError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet, type HostError, type Reference } from "../../../../src/host/index.ts";
import { jsonPart, wireError } from "../../../../src/link/internal.ts";
import type { Watchable } from "../../../../src/watch.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { type RawPeer, rawParent, wireNames } from "../../../support/links.ts";

/** A counter document of the remote types defined in tests. */
export const Counter = defineDocument("counter", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

/** A remote type with `y` for everyone; `x` and a method one tick gives (`A`), `z` another (`B`). */
export const Shifting = remote("app.shifting", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { x: int(), y: int(), z: int() },
	methods: { m: method() },
	ticks: { a: { gives: ["x", "m"] }, b: { gives: ["z"] } },
});

/** A client whose `View` derives `x`+`y` of a `Shifting` reference, connected to a raw provider; `View` is bound. */
export async function shifting() {
	const View = local("app.view", { version: 1, params: {}, members: { sum: int(), label: str() } });
	const errors: HostError[] = [];
	const client = createHost<TestPrincipal>({ onError: (error) => errors.push(error) });
	const peer = await rawParent(client);
	let held: Reference<typeof Shifting> | undefined;
	const facet = defineFacet<TestPrincipal>((h) =>
		h.serve(View, (_, self) => {
			const ref = self.get(Shifting, {});
			held = ref;
			// Before it binds, every member of the reference is there (slice 15 §1.4).
			const { x, y } = ref;
			return {
				sum: self.derive([x!, y], ([x, y]) => x + y),
				// Reads what the reference was granted when `y` changes.
				label: self.derive([y], ([y]) => `${[...ref.granted].join(",")}:${y}`),
			};
		}),
	);
	const loading = client.load([{ name: "@test/view", facet }], context);
	const A = wireNames(Shifting, ["a"]);
	const { hold } = await peer.next("hold");
	const members = [
		{ member: A.state.x!, value: "1" },
		{ member: A.state.y!, value: "2" },
	];
	peer.send({ kind: "bound", holds: [{ hold, granted: A.granted, members, failed: [] }] });
	await loading;
	const view = await client.get(View, {}, context);
	return { client, peer, view, ref: held!, errors };
}

/** The kinds of the messages a raw provider received of `kind`, taken: how many holds or releases it saw. */
export function taken(peer: RawPeer, kind: "hold" | "release" | "call" | "abort" | "retry"): number {
	const count = peer.received.filter((message) => message.kind === kind).length;
	peer.received.splice(0, peer.received.length, ...peer.received.filter((message) => message.kind !== kind));
	return count;
}

/** A remote panel: `x` for everyone; `y` and `poke` given by the tick `wide`, granted to a wide panel only. */
export const Panel = remote("app.panel", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { x: int(), y: int() },
	methods: { poke: method(str(), int()) },
	ticks: { wide: { gives: ["y", "poke"] } },
});

export const WIDE = wireNames(Panel, ["wide"]);

export const NARROW = wireNames(Panel);

/** Binds `hold` of `Panel` granted `grant` with `values` (absent members failed with `failure`). */
export function bindPanel(
	peer: RawPeer,
	hold: number,
	grant: "wide" | "narrow",
	values: { readonly x?: number; readonly y?: number },
	failure = "member threw",
): void {
	const names = grant === "wide" ? WIDE : NARROW;
	const members: { member: number; value: ReturnType<typeof jsonPart> }[] = [];
	const failed: { member: number; error: ReturnType<typeof wireError> }[] = [];
	for (const [member, index] of Object.entries(names.state)) {
		const value = values[member as "x" | "y"];
		if (value === undefined) failed.push({ member: index, error: wireError(new PluginError("derive", failure)) });
		else members.push({ member: index, value: jsonPart(value) });
	}
	peer.send({ kind: "bound", holds: [{ hold, granted: names.granted, members, failed }] });
}

/** Sends a `state` message setting `x` of `Panel`'s hold (bound `wide` or `narrow`), or failing it. */
export function setX(peer: RawPeer, hold: number, x: number | undefined, grant: "wide" | "narrow" = "wide"): void {
	const member = (grant === "wide" ? WIDE : NARROW).state.x!;
	if (x === undefined) {
		const failed = [{ member, error: wireError(new PluginError("derive", "x threw")) }];
		peer.send({ kind: "state", holds: [{ hold, members: [], failed, retired: [], fresh: [] }] });
		return;
	}
	peer.send({
		kind: "state",
		holds: [{ hold, members: [{ member, ops: jsonPart([["r", x]]) }], failed: [], retired: [], fresh: [] }],
	});
}

/** What a watch opened now on `member` gives: its value (the last good one when failed), or the rejection. */
export async function opened(member: Watchable<unknown>): Promise<{ opened?: unknown; rejected?: string }> {
	try {
		const watch = await member.watch(context);
		const value = watch.value;
		await watch.stop();
		return { opened: value };
	} catch (error) {
		return { rejected: (error as Error).message };
	}
}
