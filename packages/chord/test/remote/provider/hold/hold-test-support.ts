// Documents, contracts, wire helpers and servers shared by the provider hold tests of this directory.

import { expect } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { evolve, int, method, obj, remote, str } from "../../../../src/contracts/index.ts";
import { broken } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { defineFacet, type FacetHost, type Host } from "../../../../src/host/index.ts";
import type { ChordHost } from "../../../../src/host/internal.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart } from "../../../../src/link/internal.ts";
import { Hold } from "../../../../src/remote/provider/hold.ts";
import { constant } from "../../../../src/state/index.ts";
import { SERVER_ADDRESS, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { RawPeer, rawLinked, testCodec, wireNames } from "../../../support/links.ts";
import { instancesOf } from "../../../support/observation.ts";

/** Every hold started while this file runs, weakly. */
export const holds = instancesOf(Hold, "start");

export const N = defineDocument("n", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

/** `half` throws once `n` is 2: a member failing after the object is live (W1). */
export const Halves = remote("app.halves", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { n: obj({ n: int() }), half: int() },
	methods: { set: method(int()), wait: method() },
});

/** The wire's indexes of `Halves`. */
export const HALVES = wireNames(Halves);

/** A server serving `Halves` and a raw peer; `set` writes `n` through hold 0, the object of the link's principal. */
export async function halves() {
	const linked = await rawLinked((h) =>
		h.serve(Halves, (_, _principal, self) => {
			const n = self.document(N);
			return {
				n,
				half: self.derive([n], ([{ n }]) => {
					if (n === 2) throw new Error("half threw");
					return n / 2;
				}),
				set: async (value, ctx) => {
					await n.change((draft) => {
						draft.n = value;
					}, ctx);
					return null;
				},
				wait: (ctx) => new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", () => resolve(null))),
			};
		}),
	);
	let calls = 0;
	const set = async (value: number) => {
		const call = calls++;
		linked.peer.send({ kind: "call", call, hold: 0, method: HALVES.methods.set!, args: jsonPart(value) });
		expect((await linked.peer.next("result")).call).toBe(call);
	};
	return { ...linked, set };
}

export function hold(peer: RawPeer, id: number, Type: { name: string; version: number; fingerprint: string }) {
	const { name: type, version, fingerprint } = Type;
	peer.send({ kind: "hold", hold: id, type, version, fingerprint, params: "{}", address: SERVER_ADDRESS });
}

/** The provider object behind a hold, reached through the host's own lookup (to end it by hand). */
export function providerObject(server: unknown) {
	const host = server as ChordHost<TestPrincipal>;
	const { name: type, version, fingerprint } = Halves;
	const request = { type, version, fingerprint, params: "{}", address: SERVER_ADDRESS };
	const served = host.serving(request, {}, { kind: "owner" }, context);
	if (served.kind !== "object") throw new Error("Halves is served here");
	return served.object;
}

/** A remote type whose activation never completes: its open waits for its abort. */
export const Pending = remote("app.pending", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { n: int() },
});

export function servePending(h: Parameters<Parameters<typeof rawLinked>[0]>[0]) {
	h.serve(Pending, (_, _principal, self) => {
		self.open(
			(ctx) => new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve)),
			() => {},
		);
		return { n: constant(1) };
	});
}

/** A remote type whose open throws `offline` (broken when `failing.broken`) while `failing.left` is above 0. */
export const Flaky = remote("app.flaky", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { n: int() },
});

export function serveFlaky(
	h: Parameters<Parameters<typeof rawLinked>[0]>[0],
	failing: { left: number; broken: boolean },
) {
	h.serve(Flaky, (_, _principal, self) => {
		self.open(
			async () => {
				if (failing.left-- <= 0) return;
				throw failing.broken ? broken(new Error("offline")) : new Error("offline");
			},
			() => {},
		);
		return { n: constant(1) };
	});
}

/** A second raw peer on `server`, stamped with the same principal as `rawLinked`'s: it holds the same objects. */
export function secondPeer(server: Host<TestPrincipal>): RawPeer {
	const [a, b] = memoryLinkPair();
	server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
	return new RawPeer(b);
}

export const offline = { code: "unavailable", message: "app.flaky: offline" };

/** A remote object on the server: a label, a counter and `bump`. */
export const Shown = remote("app.shown", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { label: str(), n: int() },
	methods: { bump: method(undefined, int()) },
});

/** `Shown` v2: its label became an object; v1 consumers map back through `accepts`. */
export const ShownV2 = evolve(Shown, (e) => e.state("label", obj({ text: str() })));

/** Serves `Shown` labelled `label` (with a native when `native`); `bump` adds 1 to its in-memory counter. */
export function serveShown(h: FacetHost<TestPrincipal>, label: string, native = false): void {
	h.serve(Shown, (_, _principal, self) => {
		const doc = self.document(N);
		if (native)
			self.open(
				async () => label,
				() => {},
			);
		return {
			label: constant(label),
			n: self.derive([doc], ([d]) => d.n),
			bump: async (ctx) => {
				await doc.change((draft) => {
					draft.n += 1;
				}, ctx);
				return doc.value.n;
			},
		};
	});
}

/** Serves `ShownV2` labelled `text`; with `accepts`, v1 consumers see `label` as its text. */
export function serveShownV2(h: FacetHost<TestPrincipal>, text: string, accept: boolean): void {
	h.serve(
		ShownV2,
		(_, _principal, self) => {
			const doc = self.document(N);
			return {
				label: constant({ text }),
				n: self.derive([doc], ([d]) => d.n),
				bump: async (ctx) => {
					await doc.change((draft) => {
						draft.n += 1;
					}, ctx);
					return doc.value.n;
				},
			};
		},
		accept ? { accepts: { 1: { state: { label: (current) => current.text } } } } : {},
	);
}

/** Reloads the server's plugin `@test/app` (as `linked` names it) with `setup`. */
export function reloadServer(server: Host<TestPrincipal>, setup: (host: FacetHost<TestPrincipal>) => void) {
	return server.reload([{ name: "@test/app", facet: defineFacet<TestPrincipal>(setup) }], context);
}
