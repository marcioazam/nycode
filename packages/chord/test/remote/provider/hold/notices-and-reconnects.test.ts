// Notices of a failed object, holds binding to nothing yet, and reconnecting consumers.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, obj, remote } from "../../../../src/contracts/index.ts";
import type { Host, Self } from "../../../../src/host/index.ts";
import { type Link, memoryLinkPair } from "../../../../src/link/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { forEachCodec, linked, rawLinked, testCodec, transported } from "../../../support/links.ts";
import { fakeTimers } from "../../../support/observation.ts";
import { Flaky, Halves, hold, N, offline, secondPeer, serveFlaky } from "./hold-test-support.ts";

forEachCodec(() => {
	describe("notices of a failed object", () => {
		fakeTimers();

		it("its holds get failed with the rest of its window, loading for each attempt, then bound (race 6)", async () => {
			const { peer } = await rawLinked((h) => serveFlaky(h, { left: 2, broken: false }));
			hold(peer, 0, Flaky);
			expect(await peer.next("failed")).toEqual({
				kind: "failed",
				hold: 0,
				cause: { kind: "transient", error: { kind: "chord", error: offline } },
				retryIn: 1_000,
			});
			await vi.advanceTimersByTimeAsync(600);
			hold(peer, 1, Flaky);
			expect(await peer.next("failed")).toMatchObject({ hold: 1, retryIn: 400 });
			await vi.advanceTimersByTimeAsync(400);
			await transported();
			expect(peer.kinds()).toEqual(["hello", "loading", "loading", "failed", "failed"]);
			expect((await peer.next("failed")).retryIn).toBe(2_000);
			await vi.advanceTimersByTimeAsync(2_000);
			// The attempt that goes live binds both holds in one turn: their first `bound`, one message.
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
			expect(peer.kinds()).toEqual(["hello", "loading", "loading", "failed", "loading", "loading"]);
		});

		it("a retry from one consumer renews a broken object for every holder: loading, then bound (races 12, 13)", async () => {
			const failing = { left: 1, broken: true };
			const { server, peer } = await rawLinked((h) => serveFlaky(h, failing));
			const other = secondPeer(server);
			hold(peer, 0, Flaky);
			hold(other, 0, Flaky);
			const broken = {
				kind: "failed",
				hold: 0,
				cause: { kind: "broken", error: { kind: "chord", error: offline } },
			};
			expect([await peer.next("failed"), await other.next("failed")]).toEqual([broken, broken]);
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			for (const consumer of [peer, other]) {
				expect(await consumer.next("loading")).toEqual({ kind: "loading", hold: 0 });
				expect((await consumer.next("bound")).holds[0]).toMatchObject({ hold: 0 });
			}
		});

		it("a retry skips a transient failure's window for every holder (race 12)", async () => {
			const { server, peer } = await rawLinked((h) => serveFlaky(h, { left: 1, broken: false }));
			const other = secondPeer(server);
			hold(peer, 0, Flaky);
			await peer.next("failed");
			hold(other, 0, Flaky);
			await other.next("failed");
			other.send({ kind: "retry", hold: 0, hops: 16 });
			for (const consumer of [peer, other]) {
				await consumer.next("loading");
				await consumer.next("bound");
			}
		});

		it("a retry of a live or an unknown hold does nothing", async () => {
			const { peer } = await rawLinked((h) => serveFlaky(h, { left: 0, broken: false }));
			hold(peer, 0, Flaky);
			await peer.next("bound");
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			peer.send({ kind: "retry", hold: 9, hops: 16 });
			await transported();
			expect([peer.kinds(), peer.closed]).toEqual([["hello"], false]);
		});
	});

	describe("holds that bind to nothing yet (dependency model §1, §3)", () => {
		const Absent = { name: "app.absent", version: 1, fingerprint: "0123456789abcdef" };

		it("a refused hold waits failed { waiting }, counted; a retry re-runs its start (loading, failed); its link's close drops it", async () => {
			const { server, peer } = await rawLinked(() => {});
			hold(peer, 0, Absent);
			const failed = await peer.next("failed");
			expect(failed).toMatchObject({ hold: 0, cause: { kind: "waiting" } });
			expect(failed.retryIn).toBeUndefined();
			expect(server.activity.value.references).toBe(1);
			expect(server.references(Halves).value).toEqual([]);
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			expect(await peer.next("loading")).toEqual({ kind: "loading", hold: 0 });
			expect(await peer.next("failed")).toMatchObject({ hold: 0, cause: { kind: "waiting" } });
			peer.close();
			await transported();
			expect(server.activity.value.references).toBe(0);
		});

		it("a hold on an object parked on a failed dependency is told each new cause, then loading, then bound", async () => {
			const Core = local("app.core", { version: 1, params: {}, members: { n: int() } });
			let cores = 0;
			const { peer } = await rawLinked((h) => {
				h.serve(Core, () => {
					if (++cores < 3) throw new Error(`bug ${cores}`);
					return { n: constant(cores) };
				});
				h.serve(Halves, (_, _principal, self) => {
					const core = self.get(Core, {});
					const n = self.document(N);
					return {
						n,
						half: self.derive([core.n], ([c]) => c),
						set: async () => null,
						wait: async () => null,
					};
				});
			});
			hold(peer, 0, Halves);
			const waiting = (message: string) => ({
				kind: "failed",
				hold: 0,
				cause: { kind: "waiting", error: { kind: "chord", error: { code: "unavailable", message } } },
			});
			// The core failed at load (its first outcome): the parked object names it at once.
			expect(await peer.next("failed")).toEqual(waiting("waiting for app.core: app.core: bug 1"));
			// A retry passes on through the parked object to its broken dependency (one host's retry operation).
			// (Its new attempt failed within the batch of changes the parked object checks once: no loading between.)
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			expect(await peer.next("failed")).toEqual(waiting("waiting for app.core: app.core: bug 2"));
			peer.send({ kind: "retry", hold: 0, hops: 16 });
			await peer.next("loading");
			expect((await peer.next("bound")).holds[0]).toMatchObject({ hold: 0 });
		});
	});

	describe("a reconnecting consumer", () => {
		const Tally = remote("app.tally", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: obj({ n: int() }) },
			methods: { bump: method() },
		});
		const Fresh = remote("app.fresh", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { n: obj({ n: int() }) },
			methods: { bump: method() },
		});

		/** A server serving `Tally` (lingering a minute) and `Fresh` (not lingering, its native's close waits for `closing`). */
		async function served(closing: Promise<void>) {
			const serve = (self: Self) => {
				const doc = self.document(N);
				return {
					n: doc,
					bump: async (ctx: Context) => {
						await doc.change((draft) => {
							draft.n++;
						}, ctx);
						return null;
					},
				};
			};
			return linked((h) => {
				h.serve(Tally, (_, _principal, self) => serve(self), { linger: 60_000 });
				h.serve(Fresh, (_, _principal, self) => {
					self.open(
						async () => null,
						() => closing,
					);
					return serve(self);
				});
			});
		}

		/** Drops the client's link and connects it again. */
		async function reconnect(server: Host<TestPrincipal>, client: Host<TestPrincipal>, link: Link) {
			link.close();
			await transported();
			const [a, b] = memoryLinkPair();
			server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
			client.connect(b, { principal: { kind: "server" }, codec: testCodec() }, context);
			await transported();
		}

		it("finds a lingering object as it left it: its in-memory documents kept; one without linger is new (race 7)", async () => {
			const closing = Promise.resolve();
			const { server, client, links } = await served(closing);
			const tally = await client.get(Tally, {}, context);
			const fresh = await client.get(Fresh, {}, context);
			await tally.bump(context);
			await fresh.bump(context);
			await reconnect(server, client, links[0]);
			expect([tally.state.value, fresh.state.value]).toEqual([{ kind: "live" }, { kind: "live" }]);
			expect([tally.n.value, fresh.n.value]).toEqual([{ n: 1 }, { n: 0 }]);
		});

		it("re-holds an object whose previous instance still tears down: bound once that ended (race 17)", async () => {
			const closing = Promise.withResolvers<void>();
			const { server, client, links } = await served(closing.promise);
			const fresh = await client.get(Fresh, {}, context);
			await fresh.bump(context);
			await reconnect(server, client, links[0]);
			expect([fresh.state.value, fresh.n.value]).toEqual([{ kind: "loading" }, { n: 1 }]);
			closing.resolve();
			await transported();
			expect([fresh.state.value, fresh.n.value]).toEqual([{ kind: "live" }, { n: 0 }]);
		});
	});
});
