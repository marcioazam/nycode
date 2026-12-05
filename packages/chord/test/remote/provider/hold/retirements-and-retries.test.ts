// Retired members, failures while the window is full, and retries across links.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { bool, hostKind, int, local, method, obj, remote } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { binaryCodec } from "../../../../src/link/internal.ts";
import { SERVER_ADDRESS, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { forEachCodec, RawPeer, testCodec, transported, wireNames } from "../../../support/links.ts";
import { N } from "./hold-test-support.ts";

/**
 * A remote type whose document can be retired; `big` derives a flag that a retirement of a small value leaves as is,
 * `t` is `n` and throws while it is negative.
 */
const Retiring = remote("app.retiring", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { doc: obj({ n: int() }), big: bool(), t: int() },
	methods: { set: method(int()), retire: method() },
});

const RETIRING = wireNames(Retiring);

/** Every member of `Retiring` retired with its document, sorted. */
const retiredAll = [RETIRING.state.doc!, RETIRING.state.big!, RETIRING.state.t!].sort();

/**
 * A server serving `Retiring` to a raw peer that acks only when told; `call` calls a method of the object hold 0 holds,
 * from the server itself as the hold's principal (an answer over the link would send the waiting state before it).
 */
async function retiring() {
	const server = createHost<TestPrincipal>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
	await server.load(
		[
			{
				name: "@test/app",
				facet: defineFacet<TestPrincipal>((h) =>
					h.serve(Retiring, (_, _principal, self) => {
						const doc = self.document(N);
						return {
							doc,
							big: self.derive([doc], ([{ n }]) => n > 10),
							t: self.derive([doc], ([{ n }]) => {
								if (n < 0) throw new Error(`failed ${n}`);
								return n;
							}),
							set: async (n, ctx) => {
								await doc.change((draft) => {
									draft.n = n;
								}, ctx);
								return null;
							},
							retire: async (ctx) => {
								await doc.retire(ctx);
								return null;
							},
						};
					}),
				),
			},
		],
		context,
	);
	const [a, b] = memoryLinkPair();
	server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
	const peer = new RawPeer(b, { ack: false });
	await transported();
	const call = (method: "set" | "retire", args?: number) =>
		server.root(
			async (ctx) => {
				const object = await ctx.get(Retiring, {});
				await (method === "set" ? object.set(args!, ctx) : object.retire(ctx));
			},
			context,
			{ principal: { kind: "owner" } },
		);
	const { name: type, version, fingerprint } = Retiring;
	peer.send({ kind: "hold", hold: 0, type, version, fingerprint, params: "{}", address: SERVER_ADDRESS });
	await peer.next("bound");
	peer.ack();
	return { peer, call };
}

forEachCodec(() => {
	describe('retired members (decision "One retirement mechanism")', () => {
		it("are listed in the state that carries the retirement, a derive whose value stayed without ops", async () => {
			const { peer, call } = await retiring();
			await call("set", 1);
			const set = await peer.next("state");
			expect(set.holds[0]!.retired).toEqual([]);
			peer.ack();
			await call("retire");
			const retired = (await peer.next("state")).holds[0]!;
			expect(RETIRING.named(retired.members)).toEqual({ doc: [["r", { n: 0 }]], t: [["r", 0]] });
			expect(retired.retired.toSorted()).toEqual(retiredAll);
		});

		it("are kept while the window is full and sent once with the folded ops", async () => {
			const { peer, call } = await retiring();
			await call("set", 1);
			await call("set", 2);
			await peer.next("state");
			await peer.next("state");
			// The window is full: the retirement and the next change wait, folded into one entry.
			await call("retire");
			await call("set", 4);
			await transported();
			expect(peer.kinds().filter((kind) => kind === "state")).toEqual([]);
			peer.ack();
			const pending = (await peer.next("state")).holds[0]!;
			expect(RETIRING.named(pending.members)).toEqual({
				doc: [
					["r", { n: 0 }],
					["s", ["n"], 4],
				],
				t: [["r", 4]],
			});
			expect(pending.retired.toSorted()).toEqual(retiredAll);
			peer.ack();
			peer.ack();
			await call("set", 5);
			expect((await peer.next("state")).holds[0]!.retired).toEqual([]);
		});

		it("of a member failed again before its entry leaves wait for its next value, never with its failure", async () => {
			const { peer, call } = await retiring();
			await call("set", 1);
			await call("set", 2);
			await peer.next("state");
			await peer.next("state");
			// The window is full: `t` fails, heals with the retirement (n is 0 again), and fails again.
			await call("set", -1);
			await call("retire");
			await call("set", -3);
			peer.ack();
			const failed = (await peer.next("state")).holds[0]!;
			expect(failed.failed).toEqual([
				{ member: RETIRING.state.t!, error: { kind: "plugin", code: "internal", message: "failed -3" } },
			]);
			expect(Object.keys(RETIRING.named(failed.members))).toEqual(["doc"]);
			expect(failed.retired.toSorted()).toEqual([RETIRING.state.doc!, RETIRING.state.big!].sort());
			peer.ack();
			peer.ack();
			await call("set", 5);
			const healed = (await peer.next("state")).holds[0]!;
			expect(RETIRING.named(healed.members).t).toEqual([["r", 5]]);
			expect(healed.retired).toEqual([RETIRING.state.t!]);
		});
	});

	describe("failures while the window is full", () => {
		it("fold per member: 1000 failing commits leave one failure entry, the member's ops dropped; bounded", async () => {
			const { peer, call } = await retiring();
			await call("set", 1);
			await call("set", 2);
			await peer.next("state");
			await peer.next("state");
			// An earlier episode, healed: its failure leaves with the heal.
			await call("set", -1);
			await call("set", 3);
			for (let n = 1; n <= 1000; n++) await call("set", -1000 - n);
			peer.ack();
			const pending = (await peer.next("state")).holds[0]!;
			// One failure call per episode: the error of the commit that started it.
			expect(pending.failed).toEqual([
				{ member: RETIRING.state.t!, error: { kind: "plugin", code: "internal", message: "failed -1001" } },
			]);
			expect(Object.keys(RETIRING.named(pending.members))).not.toContain("t");
			expect(peer.codec.encode({ kind: "state", holds: [pending] }).byteLength).toBeLessThan(200);
		});

		it("are replaced by a value that follows them: the value as a root replacement, no failure", async () => {
			const { peer, call } = await retiring();
			await call("set", 1);
			await call("set", 2);
			await peer.next("state");
			await peer.next("state");
			await call("set", -1);
			await call("set", 3);
			peer.ack();
			const pending = (await peer.next("state")).holds[0]!;
			expect(pending.failed).toEqual([]);
			expect(RETIRING.named(pending.members).t).toEqual([["r", 3]]);
		});
	});
});

/** Lets every pending reaction run (a memory link delivers by microtask). */
async function flush(): Promise<void> {
	for (let i = 0; i < 100; i++) await Promise.resolve();
}

/** A local type nobody serves. */
const Missing = local("app.missing", { version: 1, params: {}, members: { n: int() } });

describe("retries across links: the hop budget (audit A5)", () => {
	it.each([
		1, 9, 50,
	])("quiesce after %i concurrent Retries round a waiting ring across hosts: each stops at its budget, no attempt started", async (operations) => {
		type P = { kind: "server" } | { kind: "worker" };
		const Server = hostKind("app.retry-server");
		const Worker = hostKind("app.retry-worker");
		const LocalA = local("app.a", { version: 1, params: {}, members: { n: int() } });
		const LocalB = local("app.b", { version: 1, params: {}, members: { n: int() } });
		const RemoteA = remote("app.remote-a", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: int() },
		});
		const RemoteB = remote("app.remote-b", {
			version: 1,
			params: {},
			hostAddress: () => Worker(),
			state: { n: int() },
		});
		const hops: number[] = [];
		let factories = 0;
		const count = (link: Link): Link => ({
			send: (bytes) => {
				const message = binaryCodec.decode(bytes);
				if (message.kind === "retry") hops.push(message.hops);
				link.send(bytes);
			},
			onMessage: (listener) => link.onMessage(listener),
			onClose: (listener) => link.onClose(listener),
			close: () => link.close(),
		});
		const [down, up] = memoryLinkPair();
		const server = createHost<P>({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const worker = createHost<P>({ address: Worker(), principal: { kind: "worker" }, onError: () => {} });
		server.route(
			Worker,
			{
				authorize: () => true,
				resolve: async () => ({ link: count(down), principal: { kind: "worker" }, trusted: true }),
			},
			context,
		);
		worker.connect(count(up), { principal: { kind: "server" }, trusted: true }, context);
		try {
			const left = server.load(
				[
					{
						name: "@test/a",
						facet: defineFacet<P>((h) => {
							h.serve(LocalA, (_, self) => {
								factories++;
								return { n: self.get(RemoteB, {}).n };
							});
							h.serve(RemoteA, (_, _principal, self) => {
								factories++;
								return { n: self.get(LocalA, {}).n };
							});
						}),
					},
				],
				context,
			);
			const right = worker.load(
				[
					{
						name: "@test/b",
						facet: defineFacet<P>((h) => {
							h.serve(LocalB, (_, self) => {
								factories++;
								self.get(Missing, {});
								return { n: self.get(RemoteA, {}).n };
							});
							h.serve(RemoteB, (_, _principal, self) => {
								factories++;
								return { n: self.get(LocalB, {}).n };
							});
						}),
					},
				],
				context,
			);
			await Promise.all([left, right]);
			await flush();
			const a = server.hold(LocalA, {}, context);
			expect(a.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			const made = factories;
			for (let i = 0; i < operations; i++) a.retry();
			await flush();
			// Each passed round the ring with one hop less per host (16 from the first), never sent at 0.
			const lap = Array.from({ length: 16 }, (_, i) => 16 - i);
			expect(hops.toSorted((x, y) => y - x)).toEqual(lap.flatMap((hop) => Array(operations).fill(hop)));
			await flush();
			expect(hops).toHaveLength(16 * operations);
			// Parked objects only passed it on: no attempt started.
			expect(factories).toBe(made);
		} finally {
			await server.close(context);
			await worker.close(context);
		}
	});
});
