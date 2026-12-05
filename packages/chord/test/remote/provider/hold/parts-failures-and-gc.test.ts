// The parts of a hold, failed members, transient failures and GC at the provider.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, remote } from "../../../../src/contracts/index.ts";
import type * as Delta from "../../../../src/delta/index.ts";
import { decoder } from "../../../../src/delta/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { jsonPart } from "../../../../src/link/internal.ts";
import { constant } from "../../../../src/state/index.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { forEachCodec, linked, RawPeer, rawLinked, testCodec, transported } from "../../../support/links.ts";
import { changesOf, expectCollected, fakeTimers } from "../../../support/observation.ts";
import { HALVES, Halves, halves, hold, holds, N, Pending, providerObject, servePending } from "./hold-test-support.ts";

/** Every Delta encoder made while this file runs, weakly: the holds' member encoders among them. */
const encoders = vi.hoisted(() => [] as WeakRef<object>[]);

vi.mock("../../../../src/delta/index.ts", async (importOriginal) => {
	const original = await importOriginal<typeof Delta>();
	return {
		...original,
		encoder: () => {
			const made = original.encoder();
			encoders.push(new WeakRef(made));
			return made;
		},
	};
});

forEachCodec(() => {
	describe("the parts of a hold", () => {
		it("are its members, each with its own encoder: the snapshot by member, then the changed members' ops", async () => {
			const { peer, set } = await halves();
			hold(peer, 0, Halves);
			expect(HALVES.named((await peer.next("bound")).holds[0]!.members)).toEqual({ n: { n: 0 }, half: 0 });
			await set(1);
			const first = HALVES.named((await peer.next("state")).holds[0]!.members);
			expect(first).toEqual({ n: [["s", ["n"], 1]], half: [["r", 0.5]] });
			await set(4);
			// The member's encoder interns a path on its second use.
			const n = decoder();
			n.decode(first.n as unknown[]);
			const second = HALVES.named((await peer.next("state")).holds[0]!.members);
			expect(n.decode(second.n as unknown[])).toEqual([["s", ["n"], 4]]);
		});
	});

	describe("failed members", () => {
		it("are listed in the header of the state that carries the failure, never in its part; they recover in the same hold", async () => {
			const { peer, set } = await halves();
			hold(peer, 0, Halves);
			hold(peer, 1, Halves);
			// Both bind when the object goes live, in one turn: one `bound` answers both.
			expect((await peer.next("bound")).holds.map(({ hold }) => hold)).toEqual([0, 1]);
			await set(2);
			const state = await peer.next("state");
			const failed = [
				{ member: HALVES.state.half!, error: { kind: "plugin", code: "internal", message: "half threw" } },
			];
			// Race 12: each hold's entry carries its healthy members' ops and the failure.
			expect(state.holds.map(({ hold, failed }) => ({ hold, failed }))).toEqual([
				{ hold: 0, failed },
				{ hold: 1, failed },
			]);
			for (const entry of state.holds) expect(HALVES.named(entry.members)).toEqual({ n: [["s", ["n"], 2]] });
			await set(3);
			const next = await peer.next("state");
			expect(next.holds.map(({ hold, failed }) => ({ hold, failed }))).toEqual([
				{ hold: 0, failed: [] },
				{ hold: 1, failed: [] },
			]);
			// The derive healed: its next value replaces the root.
			expect(HALVES.named(next.holds[0]!.members).half).toEqual([["r", 1.5]]);
		});

		it("reach a client's watch over the link as one failure call, then the healed value: the watch stays open", async () => {
			const { server, client } = await linked((h) =>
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
						wait: async () => null,
					};
				}),
			);
			const halves = await client.get(Halves, {}, context);
			const calls = changesOf(await halves.half.watch(context));
			await halves.set(2, context);
			await transported();
			expect(calls).toEqual([{ kind: "failed", error: expect.objectContaining({ message: "half threw" }) }]);
			await halves.set(6, context);
			await transported();
			expect(halves.half.value).toBe(3);
			expect(calls.at(-1)).toEqual({ kind: "value", value: 3, ops: [["r", 3]], retired: false });
			await client.close(context);
			await server.close(context);
		});

		it("are listed in bound for a hold made after the failure", async () => {
			const { peer, set } = await halves();
			hold(peer, 0, Halves);
			await peer.next("bound");
			await set(2);
			await peer.next("state");
			hold(peer, 1, Halves);
			const [bound] = (await peer.next("bound")).holds;
			expect(bound!.failed).toEqual([
				{ member: HALVES.state.half!, error: { kind: "plugin", code: "internal", message: "half threw" } },
			]);
			expect(HALVES.named(bound!.members)).toEqual({ n: { n: 2 } });
			// Followed though it failed at the snapshot: it recovers in this hold.
			await set(4);
			const next = await peer.next("state");
			expect(HALVES.named(next.holds.find(({ hold }) => hold === 1)!.members).half).toEqual([["r", 2]]);
		});
	});

	describe("transient failures", () => {
		// Timers stand still: the failed object's backoff window does not end while the test runs.
		fakeTimers();

		it("a new hold of an object failed transiently is sent the failure at once", async () => {
			const Flaky = remote("app.flaky", {
				version: 1,
				params: {},
				hostAddress: () => Server(),
				state: { n: int() },
			});
			const { peer } = await rawLinked((h) =>
				h.serve(Flaky, (_, _principal, self) => {
					self.open(
						async () => {
							throw new Error("offline");
						},
						() => {},
					);
					return { n: constant(1) };
				}),
			);
			hold(peer, 0, Flaky);
			const cause = {
				kind: "transient",
				error: { kind: "chord", error: { code: "unavailable", message: "app.flaky: offline" } },
			};
			expect(await peer.next("failed")).toMatchObject({ hold: 0, cause });
			hold(peer, 1, Flaky);
			// The object stays failed for its backoff window (1 s); the new hold does not wait for the next attempt.
			expect(await peer.next("failed")).toMatchObject({ hold: 1, cause });
		});
	});

	// A hold whose object ends sends `gone` and nothing for its pending calls (race 4): through revocation, the path
	// that ends a held object (`host/revocation.test.ts`, "aborts running calls").

	describe("GC", () => {
		it("a closed link retained by the test keeps no hold, encoder or object", async () => {
			const { server, refs, link } = await (async () => {
				const { server } = await halves();
				const [a, b] = memoryLinkPair();
				server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
				const peer = new RawPeer(b);
				const [held, made] = [holds.length, encoders.length];
				hold(peer, 0, Halves);
				await peer.next("bound");
				// A member's encoder is made by its first change: none at the binding.
				expect(encoders.length - made).toBe(0);
				peer.send({ kind: "call", call: 0, hold: 0, method: HALVES.methods.set!, args: jsonPart(4) });
				await peer.next("state");
				const refs: WeakRef<object>[] = [new WeakRef(providerObject(server)), ...holds.slice(held)];
				refs.push(...encoders.slice(made));
				expect(refs).toHaveLength(4);
				peer.close();
				await transported();
				return { server, refs, link: a };
			})();
			await expectCollected(...refs);
			expect([server, link]).toBeDefined();
		});

		it("a released pending hold is kept neither by its object, still activating for another hold, nor by its waits", async () => {
			const { server, peer, refs } = await (async () => {
				const { server, peer } = await rawLinked((h) => servePending(h));
				hold(peer, 0, Pending);
				await transported();
				const held = holds.length;
				hold(peer, 1, Pending);
				await transported();
				const refs = holds.slice(held);
				expect(refs).toHaveLength(1);
				peer.send({ kind: "release", hold: 1 });
				await transported();
				return { server, peer, refs };
			})();
			await expectCollected(...refs);
			expect([server, peer]).toBeDefined();
		});

		it("a pending activation on a closed link keeps no hold", async () => {
			const { server, link, refs } = await (async () => {
				const { server } = await rawLinked((h) => servePending(h));
				const [a, b] = memoryLinkPair();
				server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
				const peer = new RawPeer(b);
				const held = holds.length;
				hold(peer, 0, Pending);
				await transported();
				const refs = holds.slice(held);
				peer.close();
				await transported();
				return { server, link: a, refs };
			})();
			await expectCollected(...refs);
			expect([server, link]).toBeDefined();
		});

		it("a hold released while waiting for load is not kept by the wait", async () => {
			const Slow = local("app.slow", { version: 1, params: {}, members: { n: int() } });
			const { server, refs } = await (async () => {
				const server = createHost<TestPrincipal>({
					address: Server(),
					principal: { kind: "server" },
					readyTimeout: 2_000,
					onError: () => {},
				});
				const facet = defineFacet<TestPrincipal>((h) => {
					servePending(h);
					// A host-lifetime object whose open never resolves: `load` waits for it (until its readyTimeout).
					h.serve(Slow, (_, self) => {
						self.open(
							() => new Promise(() => {}),
							() => {},
						);
						return { n: constant(1) };
					});
				});
				void server.load([{ name: "@test/app", facet }], context);
				const [a, b] = memoryLinkPair();
				server.accept(a, { principal: { kind: "owner" }, codec: testCodec() }, context);
				const peer = new RawPeer(b);
				const held = holds.length;
				hold(peer, 0, Pending);
				await transported();
				peer.send({ kind: "release", hold: 0 });
				await transported();
				return { server, refs: holds.slice(held) };
			})();
			expect(refs).toHaveLength(1);
			await expectCollected(...refs);
			expect(server).toBeDefined();
		});
	});
});
