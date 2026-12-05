// `RouteHandle.suspend` (R1, Q3) and `RouteHandle.recover`, under each codec; split from `route.test.ts` for the
// 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import type { Reference } from "../../../src/host/index.ts";
import type { Link } from "../../../src/link/index.ts";
import { Session } from "../../support/hosts.ts";
import { forEachCodec, PlacedNotes, relayed, transported } from "../../support/links.ts";
import { telling } from "./route-fixtures.ts";

forEachCodec(() => {
	describe("RouteHandle.suspend (R1, Q3)", () => {
		it("resolves nothing while held: the holders fail waiting suspended once the link is gone; retry lifts it", async () => {
			const { tab, route, resolves, routeLinks } = await relayed();
			const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
			route.suspend(Session({ id: "S1" }));
			expect(notes.state.value).toEqual({ kind: "live" });
			routeLinks[0]!.close();
			await transported();
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: suspended" } },
			});
			const another = tab.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(another.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			expect(resolves).toEqual(["session|S1"]);
			route.retry(Session({ id: "S1" }));
			await transported();
			expect(resolves).toEqual(["session|S1", "session|S1"]);
			expect([notes.state.value, another.state.value]).toEqual([{ kind: "live" }, { kind: "live" }]);
		});

		it("goes with the last holder: a later hold resolves on demand; an unheld address is never suspended", async () => {
			const { tab, route, resolves, routeLinks } = await relayed();
			const notes = await tab.get(PlacedNotes, { session: "S1" }, context);
			route.suspend(Session({ id: "S1" }));
			routeLinks[0]!.close();
			await transported();
			notes.release();
			await transported();
			route.suspend(Session({ id: "S1" }));
			await tab.get(PlacedNotes, { session: "S1" }, context);
			expect(resolves).toEqual(["session|S1", "session|S1"]);
		});

		// ERNDL-1293: a stop asked while the address's worker started (the suspension) was served by the link its start
		// returned until the stop closed it.
		it("refuses the link a resolve returns while its address is still suspended: `refused`, then the close; nothing is served, the holders wait suspended until retry", async () => {
			const gate = Promise.withResolvers<void>();
			const seen: string[] = [];
			const { server, route, resolves, workers } = await relayed({
				resolve: async (_address, made) => {
					if (seen.length > 0) return telling(made(), seen);
					await gate.promise;
					return telling(made(), seen);
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			gate.resolve();
			await transported();
			expect(seen).toEqual(["refused", "closed"]);
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: suspended" } },
			});
			expect(workers.get("session|S1")!.activity.value.references).toBe(0);
			route.retry(Session({ id: "S1" }));
			await transported();
			expect(resolves).toEqual(["session|S1", "session|S1"]);
			expect(notes.state.value).toEqual({ kind: "live" });
			// Never told for a link the route takes.
			expect(seen).toEqual(["refused", "closed"]);
			await server.close(context);
		});

		it("a retry in the refused link's close listener resolves again: the holders wait loading, not suspended, and bind its link", async () => {
			const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
			const seen: string[] = [];
			const retry = () => route.retry(Session({ id: "S1" }));
			const { server, route, resolves } = await relayed({
				resolve: async (_address, made) => {
					const first = resolves.length === 0;
					await gates[first ? 0 : 1]!.promise;
					return first ? telling(made(), seen, retry) : made();
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			gates[0]!.resolve();
			await transported();
			expect(seen).toEqual(["refused", "closed"]);
			expect(notes.state.value).toEqual({ kind: "loading" });
			gates[1]!.resolve();
			await transported();
			expect(resolves).toEqual(["session|S1", "session|S1"]);
			expect(notes.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});

		it("a release and a new hold in the refused link's close listener: the new hold resolves on its own record, untouched by the refusal", async () => {
			const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
			const seen: string[] = [];
			let later: Reference<typeof PlacedNotes> | undefined;
			const { server, route, resolves } = await relayed({
				resolve: async (_address, made) => {
					const first = resolves.length === 0;
					await gates[first ? 0 : 1]!.promise;
					if (!first) return made();
					return telling(made(), seen, () => {
						notes.release();
						later = server.hold(PlacedNotes, { session: "S1" }, context);
					});
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			gates[0]!.resolve();
			await transported();
			expect(seen).toEqual(["refused", "closed"]);
			expect(later?.state.value).toEqual({ kind: "loading" });
			gates[1]!.resolve();
			await transported();
			expect(resolves).toEqual(["session|S1", "session|S1"]);
			expect(later?.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});

		// ERNDL-1293 round 1 (Opus M1, Fable M1): a start that failed while a stop waited was reported `resolve_failed` and
		// recorded as the address's failure.
		it("tells whether it suspended: true for a held address, false for one nobody holds (nothing kept)", async () => {
			const { server, route } = await relayed();
			const notes = await server.get(PlacedNotes, { session: "S1" }, context);
			expect(route.suspend(Session({ id: "S1" }))).toBe(true);
			expect(route.suspend(Session({ id: "S2" }))).toBe(false);
			notes.release();
			await server.close(context);
		});

		// ERNDL-1293 round 2 (Astra M1, D120): a rejection of a resolve stopped while it ran failed the route once the
		// suspension was lifted (a retry, or the last release and a new hold), though the starter had stopped it.
		it("a rejection of a resolve that ran under a suspension lifted since resolves again: by retry, by the last release and a new hold; nothing reported", async () => {
			for (const lift of ["retry", "release"] as const) {
				const gate = Promise.withResolvers<void>();
				let attempts = 0;
				const { server, route, resolves, errors } = await relayed({
					resolve: async (_address, made) => {
						if (attempts++ > 0) return made();
						await gate.promise;
						throw new Error("the worker died before its link");
					},
				});
				let notes = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				route.suspend(Session({ id: "S1" }));
				if (lift === "retry") {
					route.retry(Session({ id: "S1" }));
				} else {
					notes.release();
					notes = server.hold(PlacedNotes, { session: "S1" }, context);
				}
				gate.resolve();
				await transported();
				expect([lift, attempts, resolves, errors.server]).toEqual([lift, 2, ["session|S1"], []]);
				expect(notes.state.value).toEqual({ kind: "live" });
				await server.close(context);
			}
		});

		// ERNDL-1293 round 3 (Opus M1, D131 (a)): the link was taken with nobody holding the address, so the stop that
		// suspended it was undone by the last release alone.
		it("a link of a resolve that ran under a suspension the last release lifted, nobody holding the address now, is refused and the address goes", async () => {
			const gate = Promise.withResolvers<void>();
			const seen: string[] = [];
			const { server, route, resolves } = await relayed({
				resolve: async (_address, made) => {
					await gate.promise;
					return telling(made(), seen);
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			notes.release();
			gate.resolve();
			await transported();
			expect(seen).toEqual(["refused", "closed"]);
			// Nothing kept: a suspension made now has no address to keep; a new hold resolves anew.
			expect(route.suspend(Session({ id: "S1" }))).toBe(false);
			const again = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect([resolves.length, again.state.value]).toEqual([2, { kind: "live" }]);
			await server.close(context);
		});

		// ERNDL-1293 round 4 (Astra): the cleanup of the refused, now unheld record deleted the record a hold made in
		// `refused` or the link's close listener had made for the address, so `suspend` no longer found its holder and
		// another hold started a resolve beside the running one.
		for (const inCallback of ["refused", "close"] as const) {
			it(`a hold made in the refused link's ${inCallback} after the last release keeps its own record: suspended by suspend, joined by later holds`, async () => {
				const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
				let attempts = 0;
				let replacement: Reference<typeof PlacedNotes> | undefined;
				const swap = () => {
					notes.release();
					replacement = server.hold(PlacedNotes, { session: "S1" }, context);
				};
				const { server, route } = await relayed({
					resolve: async (_address, made) => {
						const attempt = attempts++;
						const gate = gates[attempt];
						if (gate !== undefined) await gate.promise;
						const resolved = made();
						if (attempt > 0) return resolved;
						if (inCallback === "refused") return { ...resolved, refused: swap };
						const { link } = resolved;
						const closing: Link = {
							send: (message) => link.send(message),
							onMessage: (listener) => link.onMessage(listener),
							onClose: (listener) => link.onClose(listener),
							close: () => {
								link.close();
								swap();
							},
						};
						return { ...resolved, link: closing };
					},
				});
				const notes = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				expect(route.suspend(Session({ id: "S1" }))).toBe(true);
				gates[0]!.resolve();
				await transported();
				// The replacement's resolve runs on its own record: a later hold joins it, `suspend` finds its holder.
				const joined = server.hold(PlacedNotes, { session: "S1" }, context);
				await transported();
				expect(attempts).toBe(2);
				expect(route.suspend(Session({ id: "S1" }))).toBe(true);
				gates[1]!.resolve();
				await transported();
				for (const ref of [replacement!, joined]) {
					expect(ref.state.value).toMatchObject({ cause: { error: { message: "session|S1: suspended" } } });
				}
				route.retry(Session({ id: "S1" }));
				await transported();
				expect([attempts, replacement!.state.value.kind, joined.state.value.kind]).toEqual([3, "live", "live"]);
				await server.close(context);
			});
		}

		it("a rejection after a lifted suspension with nobody holding the address keeps nothing; the next resolve's own rejection is a failure", async () => {
			const gate = Promise.withResolvers<void>();
			let attempts = 0;
			const { server, route, errors } = await relayed({
				resolve: async () => {
					attempts++;
					if (attempts === 1) await gate.promise;
					throw new Error(`start ${attempts} failed`);
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			notes.release();
			gate.resolve();
			await transported();
			// Nothing kept: a suspension made now has no address to keep.
			expect([attempts, errors.server, route.suspend(Session({ id: "S1" }))]).toEqual([1, [], false]);
			// A new hold starts a new resolve, which ran under no suspension: its rejection is a failure, once.
			const again = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(attempts).toBe(2);
			expect(errors.server).toMatchObject([{ kind: "resolve_failed", address: "session|S1" }]);
			expect(again.state.value).toMatchObject({
				kind: "failed",
				cause: { error: { message: "session|S1: start 2 failed" } },
			});
			await server.close(context);
		});

		it("the resolve made after a lift starts with no suspension of its own: its rejection is a failure, not another resolve", async () => {
			const gate = Promise.withResolvers<void>();
			let attempts = 0;
			const { server, route, errors } = await relayed({
				resolve: async () => {
					attempts++;
					if (attempts === 1) await gate.promise;
					throw new Error(`start ${attempts} failed`);
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			route.retry(Session({ id: "S1" }));
			gate.resolve();
			await transported();
			expect(attempts).toBe(2);
			expect(errors.server).toMatchObject([{ kind: "resolve_failed", address: "session|S1" }]);
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { error: { message: "session|S1: start 2 failed" } },
			});
			await server.close(context);
		});

		it("a rejection that completes while its address is still suspended served nobody: not reported, the holders wait suspended until retry", async () => {
			const gate = Promise.withResolvers<void>();
			let attempts = 0;
			const { server, route, errors } = await relayed({
				resolve: async (_address, made) => {
					if (attempts++ > 0) return made();
					await gate.promise;
					throw new Error("the worker died before its link");
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			gate.resolve();
			await transported();
			expect(errors.server).toEqual([]);
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { code: "unavailable", message: "session|S1: suspended" } },
			});
			route.retry(Session({ id: "S1" }));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});

		it("a suspension lifted while the resolve runs takes its link: a retry, or the last holder's release and a new hold (one resolve, its link serves the new holder)", async () => {
			const gate = Promise.withResolvers<void>();
			const seen: string[] = [];
			const { server, route, resolves } = await relayed({
				resolve: async (_address, made) => {
					await gate.promise;
					return telling(made(), seen);
				},
			});
			const retried = server.hold(PlacedNotes, { session: "S1" }, context);
			const released = server.hold(PlacedNotes, { session: "S2" }, context);
			await transported();
			route.suspend(Session({ id: "S1" }));
			route.suspend(Session({ id: "S2" }));
			route.retry(Session({ id: "S1" }));
			released.release();
			const again = server.hold(PlacedNotes, { session: "S2" }, context);
			gate.resolve();
			await transported();
			expect(resolves.sort()).toEqual(["session|S1", "session|S2"]);
			expect([retried.state.value, again.state.value]).toEqual([{ kind: "live" }, { kind: "live" }]);
			expect(seen).toEqual([]);
			await server.close(context);
		});
	});

	describe("RouteHandle.recover", () => {
		it("clears a failure and resolves a held address now; an unheld address keeps nothing", async () => {
			let fail = true;
			const { server, route, resolves } = await relayed({
				resolve: async (_address, worker) => {
					if (fail) throw new Error("no worker");
					return worker();
				},
			});
			const notes = server.hold(PlacedNotes, { session: "S1" }, context);
			await transported();
			expect(notes.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
			fail = false;
			route.recover(Session({ id: "S1" }));
			route.recover(Session({ id: "S9" }));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			expect(resolves).toEqual(["session|S1"]);
			await server.close(context);
		});

		it("never ends a suspension: a suspended failed address stays suspended, retry lifts it", async () => {
			let fail = false;
			const { server, route, resolves, routeLinks } = await relayed({
				resolve: async (_address, worker) => {
					if (fail) throw new Error("no worker");
					return worker();
				},
			});
			const notes = await server.get(PlacedNotes, { session: "S1" }, context);
			route.suspend(Session({ id: "S1" }));
			routeLinks[0]!.close();
			await transported();
			route.recover(Session({ id: "S1" }));
			await transported();
			expect(notes.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "waiting", error: { message: "session|S1: suspended" } },
			});
			expect(resolves).toEqual(["session|S1"]);
			// A failed address suspended since: recover leaves it as it is, retry lifts both.
			fail = true;
			route.retry(Session({ id: "S1" }));
			await transported();
			route.suspend(Session({ id: "S1" }));
			fail = false;
			route.recover(Session({ id: "S1" }));
			await transported();
			expect(notes.state.value).toMatchObject({ cause: { error: { message: "session|S1: suspended" } } });
			route.retry(Session({ id: "S1" }));
			await transported();
			expect(notes.state.value).toEqual({ kind: "live" });
			await server.close(context);
		});
	});
});
