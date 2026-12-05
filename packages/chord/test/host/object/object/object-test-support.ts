// Fixtures and helpers shared by the ChordObject tests of this directory.

import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, int, local, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineFacet, type FacetHost, type FacetSelf, type Host, type Self } from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { jsonPart, type Message } from "../../../../src/link/internal.ts";
import { constant } from "../../../../src/state/index.ts";
import { SERVER_ADDRESS, Server, Session } from "../../../support/hosts.ts";
import { type RawPeer, rawWorkers, relayed, transported } from "../../../support/links.ts";
import { instancesOf } from "../../../support/observation.ts";

export const List = defineDocument("list", {
	schema: obj({ items: arr(str()) }),
	version: 1,
	initial: () => ({ items: [] }),
});
export const COUNTER = { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) } as const;
export const Store = local("app.store", {
	version: 1,
	params: {},
	members: { count: int(), add: method(obj({ text: str() })), clear: method() },
});
export const Page = local("app.page", { version: 1, params: { id: int() }, members: { label: str(), slow: method() } });

/** The store: a list document, its count, and methods to add and clear. */
export function serveStore(self: Self) {
	const list = self.document(List);
	return {
		count: self.derive([list], ([l]) => l.items.length),
		add: async ({ text }: { text: string }, ctx: Context) => {
			await list.change((draft) => draft.items.push(text), ctx);
			return null;
		},
		clear: async (ctx: Context) => {
			await list.retire(ctx);
			return null;
		},
	};
}

export const Svc = local("app.svc", { version: 1, params: { id: int() }, members: { n: int() } });
export const Core = local("app.core", { version: 1, params: {}, members: { n: int() } });

/**
 * A factory with one native whose open throws "offline" on the attempts `fails` picks (counted from 1), and the times
 * (fake, from 0) of its attempts. `gate`, when given, holds every open that does not fail until it resolves.
 */
export function flaky(fails: (attempt: number) => boolean, gate?: Promise<void>) {
	const times: number[] = [];
	const factory = (_: unknown, self: Self) => {
		times.push(Date.now());
		const attempt = times.length;
		self.open(
			async () => {
				if (fails(attempt)) throw new Error("offline");
				await gate;
				return null;
			},
			() => {},
		);
		return { n: constant(attempt) };
	};
	return { times, factory };
}

/** Every object attempted in the importing test file, weakly: the objects of the cycles among them. */
export const attempted = instancesOf(ChordObject, "attempt");

/** On the server: its activation holds `Far` on the session's worker. */
export const Near = remote("app.near", {
	version: 1,
	params: { session: str() },
	hostAddress: () => Server(),
	state: { n: int() },
});

/** On the session's worker: its activation holds `Near` back on the server, or, with `local`, `Middle`. */
export const Far = remote("app.far", {
	version: 1,
	params: { session: str() },
	hostAddress: ({ session }) => Session({ id: session }),
	state: { n: int() },
});

/** On the server, held by `Far`: its activation holds `Hub` on its own host (a cycle closed on one host). */
export const Middle = remote("app.middle", {
	version: 1,
	params: { session: str() },
	hostAddress: () => Server(),
	state: { n: int() },
});

/** On the server, a local type (no principal in its identity): its activation holds `Far` as the host. */
export const Hub = local("app.hub", { version: 1, params: { session: str() }, members: { n: int() } });

/**
 * A server serving `Near` (its activation holds `Far`) and a raw worker for S1 over a trusted route link, made by a
 * first hold of `Far` and with that hold taken.
 */
export async function nearBehindRawWorker() {
	const workers: RawPeer[] = [];
	const relay = await relayed({
		resolve: rawWorkers(workers, { trusted: true }),
		server: (h) => h.serve(Near, ({ session }, _principal, self) => ({ n: self.get(Far, { session }).n })),
	});
	relay.tab.hold(Far, { session: "S1" }, context);
	const worker = await (async () => {
		for (let tries = 0; workers[0] === undefined && tries < 10; tries++) await transported();
		return workers[0]!;
	})();
	await worker.next("hold");
	return { relay, worker };
}

/** A hold of `Far` for S1, as a tab sends it. */
export function farHold(hold: number): Extract<Message, { kind: "hold" }> {
	const { name: type, version, fingerprint } = Far;
	const address = { kind: "session", params: { id: "S1" } };
	return { kind: "hold", hold, type, version, fingerprint, params: jsonPart({ session: "S1" }), address };
}

/** A hold of `Near` for S1, as a worker sends it to the server. */
export function nearHold(hold: number): Extract<Message, { kind: "hold" }> {
	const { name: type, version, fingerprint } = Near;
	return {
		kind: "hold",
		hold,
		type,
		version,
		fingerprint,
		params: jsonPart({ session: "S1" }),
		address: SERVER_ADDRESS,
	};
}

/** Reloads `host`'s plugin `@test/app` (as `loaded` names it) with a facet whose setup is `setup`. */
export function reloadApp(host: Host, setup: (host: FacetHost, self: FacetSelf) => void) {
	return host.reload([{ name: "@test/app", facet: defineFacet(setup) }], context);
}

/** A local object with empty params: a counter document, `bump` (which waits for `gate` when given) and `label`. */
export const Pure = local("app.pure", {
	version: 1,
	params: {},
	members: { n: int(), label: str(), bump: method(undefined, int()) },
});

/** Serves `Pure` labelled `label`; `bump` adds `by`, first awaiting `gates.shift()` when one is queued. */
export function servePure(h: FacetHost, label: string, by: number, gates: Promise<void>[] = []): void {
	h.serve(Pure, (_, self) => {
		const doc = self.document(defineDocument("pure", COUNTER));
		return {
			n: self.derive([doc], ([d]) => d.n),
			label: constant(label),
			bump: async (ctx: Context) => {
				await gates.shift();
				await doc.change((draft) => {
					draft.n += by;
				}, ctx);
				return doc.value.n;
			},
		};
	});
}
/** The dependent of the old-work shapes: it holds the provider; `ping` may call it back. */
export const Dependent = local("app.dependent", {
	version: 1,
	params: {},
	members: { ping: method(undefined, str()), slow: method(undefined, str()) },
});
