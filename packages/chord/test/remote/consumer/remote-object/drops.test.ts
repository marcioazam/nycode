// Re-holds, gets, activating dependents and GC across link drops.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { int, local, method, remote, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type Host, type HostError } from "../../../../src/host/index.ts";
import { type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import {
	bindHold,
	bindNext,
	EDITOR,
	forEachCodec,
	linked,
	Notes,
	partValue,
	RawPeer,
	rawParent,
	rawProvider,
	serveNotes,
	testCodec,
	transported,
	wireNames,
} from "../../../support/links.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	failures,
	fakeTimers,
	framesOf,
	rejection,
} from "../../../support/observation.ts";
import { Shifting, shifting } from "./remote-object-test-support.ts";

forEachCodec(() => {
	describe("re-holds after a drop", () => {
		it("hold every reference not released again on the next link, with that link's fresh ids, in order", async () => {
			const { client, peer } = await rawProvider();
			const refs = ["S1", "S2", "S3"].map((session) => client.hold(Notes, { session }, context));
			for (let i = 0; i < 3; i++) await bindNext(peer);
			refs[1]!.release();
			peer.close();
			await transported();
			const next = await rawParent(client);
			const holds = [await next.next("hold"), await next.next("hold")];
			expect(holds.map(({ hold, params }) => [hold, partValue(params)])).toEqual([
				[0, { session: "S1" }],
				[1, { session: "S3" }],
			]);
		});

		it("apply bound in one batch: each member gets one frame (a diff from its last value) and a fresh decoder", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer, [{ text: "a" }]);
			await transported();
			const frames = framesOf(await notes.notes.watch(context));
			const counts = framesOf(await notes.count.watch(context));
			peer.close();
			await transported();
			const next = await rawParent(client);
			const hold = await bindNext(next, [{ text: "a" }, { text: "b" }]);
			await delivered();
			const list = [{ text: "a" }, { text: "b" }];
			// One frame each, a diff from the last value the reference kept while its hold re-bound.
			expect(frames).toEqual([[list, [["p", [], 1, 0, [{ text: "b" }]]]]]);
			expect(counts).toEqual([[2, [["r", 2]]]]);
			// The fresh decoder: the provider's new encoder starts over, interning paths anew.
			next.send({
				kind: "state",
				holds: [
					{
						hold,
						members: [{ member: EDITOR.state.count!, ops: '[["r",3]]' }],
						failed: [],
						retired: [],
						fresh: [],
					},
				],
			});
			await delivered();
			expect(counts.at(-1)).toEqual([3, [["r", 3]]]);
		});

		it("a derive over two members of a re-held reference sees the snapshot whole: one batch", async () => {
			const { client, peer, view } = await shifting();
			const sums = framesOf(await view.sum.watch(context));
			peer.close();
			await transported();
			const next = await rawParent(client);
			const { hold } = await next.next("hold");
			const A = wireNames(Shifting, ["a"]);
			const members = [
				{ member: A.state.x!, value: "10" },
				{ member: A.state.y!, value: "20" },
			];
			next.send({ kind: "bound", holds: [{ hold, granted: A.granted, members, failed: [] }] });
			await transported();
			expect(sums.map(([sum]) => sum)).toEqual([30]);
		});

		it("another grant: vanished members fail (watches stay open), derives over them fail, new members get values, parked calls are checked (race 14)", async () => {
			const { client, peer, view, ref } = await shifting();
			expect(view.sum.value).toBe(3);
			// Taken before the rebind: a reference that was live has a grantable member only while granted.
			const a = { x: ref.x!, y: ref.y, m: ref.m! };
			const x = changesOf(await a.x.watch(context));
			const y = framesOf(await a.y.watch(context));
			const sum = changesOf(await view.sum.watch(context));
			const labels = framesOf(await view.label.watch(context));
			peer.close();
			await transported();
			const parked = rejection(a.m(context));
			const next = await rawParent(client);
			const { hold } = await next.next("hold");
			const B = wireNames(Shifting, ["b"]);
			const members = [
				{ member: B.state.y!, value: "20" },
				{ member: B.state.z!, value: "30" },
			];
			next.send({ kind: "bound", holds: [{ hold, granted: B.granted, members, failed: [] }] });
			await transported();
			expect([...ref.granted]).toEqual(["b", "z"]);
			expect([ref.x, ref.m]).toEqual([undefined, undefined]);
			const vanished = { kind: "failed", error: expect.objectContaining({ code: "forbidden" }) };
			expect(x).toEqual([vanished]);
			expect(sum).toEqual([vanished]);
			expect(y).toEqual([[20, [["r", 20]]]]);
			// The grant changed in the same batch: the derive recomputed with the new one.
			expect(labels.map(([label]) => label)).toEqual(["b,z:20"]);
			expect(ref.z?.value).toBe(30);
			expect(() => a.x.value).toThrow('app.shifting has not granted "x"');
			expect(await parked).toEqual({ code: "forbidden", message: 'app.shifting has not granted "m"' });
			// A later binding granted `x` brings it back in the same watches; the derive heals.
			next.close();
			await transported();
			const third = await rawParent(client);
			const again = (await third.next("hold")).hold;
			const A = wireNames(Shifting, ["a"]);
			const back = [
				{ member: A.state.x!, value: "5" },
				{ member: A.state.y!, value: "6" },
			];
			third.send({ kind: "bound", holds: [{ hold: again, granted: A.granted, members: back, failed: [] }] });
			await transported();
			expect(x.at(-1)).toEqual({ kind: "value", value: 5, ops: [["r", 5]], retired: false });
			expect(view.sum.value).toBe(11);
			expect(sum.at(-1)).toEqual({ kind: "value", value: 11, ops: [["r", 11]], retired: false });
		});

		it("calls sent before a drop fail unavailable, never resent; an old link's leftovers never reach the next (race 1)", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const { context: cancellable, cancel } = withCancel(context);
			const sent = notes.wait(cancellable);
			await peer.next("call");
			peer.close();
			expect(await rejection(sent)).toEqual({ code: "unavailable", message: "the link closed" });
			const next = await rawParent(client);
			const hold = await bindNext(next);
			await transported();
			cancel(new Error("late"));
			notes.release();
			await transported();
			expect(next.received).toEqual([{ kind: "ack" }, { kind: "release", hold }]);
		});

		it("a drop before bound, or during the next link's handshake, leaves it loading; the next connect holds again (race 5)", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			await peer.next("hold");
			peer.close();
			await transported();
			const [a, b] = memoryLinkPair();
			client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
			// The peer never answers the handshake; the hold waits in the channel, then the link drops.
			b.close();
			await transported();
			expect(notes.state.value).toEqual({ kind: "loading" });
			await bindNext(await rawParent(client));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
		});

		it("a re-hold refused after a provider upgrade stays failed; the next connect holds it again", async () => {
			const NotesV2 = remote("app.notes", {
				version: 2,
				params: { session: str() },
				hostAddress: () => Server(),
				state: { count: int() },
			});
			const { server, client, links } = await linked((h) => void serveNotes(h));
			const upgraded = createHost<TestPrincipal>({
				address: Server(),
				principal: { kind: "server" },
				onError: () => {},
			});
			const facet = defineFacet<TestPrincipal>((h) => h.serve(NotesV2, () => ({ count: constant(0) })));
			await upgraded.load([{ name: "@test/app", facet }], context);
			const notes = await client.get(Notes, { session: "S1" }, context);
			/** Drops the client's link and connects it to `to`. */
			const relink = async (to: Host<TestPrincipal>, from: Link) => {
				from.close();
				await transported();
				const [a, b] = memoryLinkPair();
				to.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
				client.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
				await transported();
				return a;
			};
			const toUpgraded = await relink(upgraded, links[0]);
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { code: "contract_mismatch" } },
				retryAt: undefined,
			});
			notes.retry();
			await transported();
			expect(notes.state.value.kind).toBe("failed");
			await relink(server, toUpgraded);
			expect(notes.state.value).toEqual({ kind: "live" });
		});

		it("ref.retry() of a broken failure sends retry on the same hold: no release, no new hold (audit)", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const error = { code: "forbidden", message: "not authorized" } as const;
			peer.send({ kind: "failed", hold, cause: { kind: "broken", error: { kind: "chord", error } } });
			await transported();
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
			notes.retry();
			expect(await peer.next("retry")).toEqual({ kind: "retry", hold, hops: 16 });
			bindHold(peer, hold);
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			expect(peer.received.filter(({ kind }) => kind === "hold" || kind === "release")).toEqual([]);
		});

		it("ref.retry() of an object whose factory threw, held twice: failed, loading, live; a call made then succeeds (audit)", async () => {
			const Flaky = remote("app.flaky", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: {},
				methods: { ping: method() },
			});
			let factories = 0;
			const { client } = await linked((h) =>
				h.serve(Flaky, () => {
					if (++factories === 1) throw new Error("bad factory");
					return { ping: async () => null };
				}),
			);
			const one = client.hold(Flaky, {}, context);
			const two = client.hold(Flaky, {}, context);
			await transported();
			const states: string[] = [];
			const watch = await one.state.watch(context);
			states.push(watch.value.kind);
			watch.start(async (call) => {
				if (call.kind === "value") states.push(call.value.kind);
			});
			one.retry();
			// A call made while it loads again waits for the binding; none sees the old failure.
			let called: Promise<string> | undefined;
			const unwatch = await one.state.watch(context);
			unwatch.start(async (call) => {
				if (call.kind === "value" && call.value.kind === "loading" && called === undefined) {
					called = one.ping(context).then(
						() => "ok",
						(error: Error) => `rejected: ${error.message}`,
					);
				}
			});
			await transported();
			await transported();
			expect(states).toEqual(["failed", "loading", "live"]);
			expect(await called).toBe("ok");
			expect(two.state.value).toEqual({ kind: "live" });
			expect(factories).toBe(2);
		});

		it("a drop while failed: loading, held again on the next link (race 19)", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			const { hold } = await peer.next("hold");
			const error = { code: "unavailable", message: "no configuration" } as const;
			peer.send({ kind: "failed", hold, cause: { kind: "broken", error: { kind: "chord", error } } });
			await transported();
			expect(notes.state.value.kind).toBe("failed");
			peer.close();
			await transported();
			expect(notes.state.value).toEqual({ kind: "loading" });
			await bindNext(await rawParent(client));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
		});

		it("a member watch before the first binding waits for it through a failure, and rejects when released (race 16)", async () => {
			const { client, peer } = await rawProvider();
			const bound = client.hold(Notes, { session: "S1" }, context);
			const failing = client.hold(Notes, { session: "S2" }, context);
			const released = client.hold(Notes, { session: "S3" }, context);
			const watches = [bound.count.watch(context), failing.count.watch(context), released.count.watch(context)];
			await bindNext(peer, [{ text: "a" }]);
			const { hold } = await peer.next("hold");
			const error = { code: "unavailable", message: "offline" } as const;
			peer.send({
				kind: "failed",
				hold,
				cause: { kind: "transient", error: { kind: "chord", error } },
				retryIn: 1_000,
			});
			released.release();
			expect((await watches[0]!).value).toBe(1);
			expect(await rejection(watches[2]!)).toEqual({ code: "released", message: "app.notes: released" });
			// A failure is waited through (Opus G3): the watch rejects only when its reference ends.
			let settled = false;
			const settle = (): void => {
				settled = true;
			};
			void watches[1]!.then(settle, settle);
			await transported();
			expect([failing.state.value.kind, settled]).toEqual(["failed", false]);
			failing.release();
			expect(await rejection(watches[1]!)).toMatchObject({ code: "released" });
		});
	});

	describe("a get across a drop", () => {
		fakeTimers();

		it("keeps waiting within its one deadline, from the moment it was called", async () => {
			const { client, peer } = await rawProvider();
			const got = client.get(Notes, { session: "S1" }, context, { readyTimeout: 1_000 });
			const late = rejection(client.get(Notes, { session: "S2" }, context, { readyTimeout: 1_000 }));
			await peer.next("hold");
			await peer.next("hold");
			await vi.advanceTimersByTimeAsync(400);
			peer.close();
			await transported();
			const next = await rawParent(client);
			await bindNext(next, [{ text: "a" }]);
			expect((await got).count.value).toBe(1);
			await vi.advanceTimersByTimeAsync(600);
			expect(await late).toEqual({
				code: "unavailable",
				message: "app.notes(S2): did not become live within 1000 ms",
			});
		});
	});

	describe("an activating dependent whose remote dependency's link drops (audit; supersedes race 18)", () => {
		fakeTimers();

		const View = local("app.view", { version: 1, params: {}, members: { count: int() } });
		const facet = defineFacet<TestPrincipal>((h) =>
			h.serve(View, (_, self) => ({ count: self.get(Notes, { session: "S1" }).count })),
		);

		it("stays loading through the drop, no failure reported, and goes live when the next link binds it", async () => {
			const errors: HostError[] = [];
			const client = createHost<TestPrincipal>({ onError: (error) => errors.push(error) });
			const peer = await rawParent(client);
			const loading = client.load([{ name: "@test/view", facet }], context);
			await peer.next("hold");
			peer.close();
			await transported();
			const view = client.hold(View, {}, context);
			expect(view.state.value).toEqual({ kind: "loading" });
			const next = await rawParent(client);
			expect(await bindNext(next, [{ text: "a" }])).toBe(0);
			await loading;
			await transported();
			expect(view.state.value).toEqual({ kind: "live" });
			expect(errors).toEqual([]);
		});

		it("dropped and never bound again, stays parked loading: nothing fails, one parked_long (audit A11)", async () => {
			const errors: HostError[] = [];
			const client = createHost<TestPrincipal>({ readyTimeout: 1_000, onError: (error) => errors.push(error) });
			const peer = await rawParent(client);
			const loading = client.load([{ name: "@test/view", facet }], context);
			await peer.next("hold");
			// A remote blocker ends the start barrier's first pass.
			await loading;
			peer.close();
			await transported();
			await vi.advanceTimersByTimeAsync(10_000);
			// A diagnostic whatever the blocker (audit A11): its path without a link too; nothing failed.
			expect(errors).toEqual([
				{ kind: "parked_long", object: "app.view", waitingFor: "app.notes(S1)", state: "loading", since: 0 },
			]);
			expect(client.hold(View, {}, context).state.value).toEqual({ kind: "loading" });
		});

		it("without any link stays loading past its readyTimeout and goes live when the first link binds its one hold", async () => {
			const errors: HostError[] = [];
			const client = createHost<TestPrincipal>({ readyTimeout: 1_000, onError: (error) => errors.push(error) });
			await client.load([{ name: "@test/view", facet }], context);
			await vi.advanceTimersByTimeAsync(500);
			expect(failures(errors)).toEqual([]);
			const next = await rawParent(client);
			expect(await bindNext(next, [{ text: "a" }])).toBe(0);
			expect((await client.get(View, {}, context, { readyTimeout: 1 })).count.value).toBe(1);
			expect(next.kinds().filter((kind) => kind === "hold" || kind === "release")).toEqual([]);
		});
	});

	describe("GC across a drop", () => {
		it("a reference that lived through a drop keeps nothing of the closed link", async () => {
			const { client, peer } = await rawProvider();
			const notes = client.hold(Notes, { session: "S1" }, context);
			await bindNext(peer);
			const closed = await (async () => {
				const [a, b] = memoryLinkPair();
				peer.close();
				await transported();
				client.connect(a, { principal: { kind: "server" }, codec: testCodec() }, context);
				const second = new RawPeer(b);
				await second.next("hello");
				await bindNext(second);
				second.close();
				await transported();
				return [new WeakRef(a), new WeakRef(second)];
			})();
			await bindNext(await rawParent(client));
			await expectCollected(...closed);
			expect(notes.state.value).toEqual({ kind: "live" });
		});
	});
});
