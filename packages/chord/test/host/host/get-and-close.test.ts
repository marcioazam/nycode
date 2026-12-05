// A Host's get, its deadlines, close and its order, getters, and the registry at close.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withCancel } from "../../../src/context/index.ts";
import { int, local, str } from "../../../src/contracts/index.ts";
import { broken } from "../../../src/data/index.ts";
import { createHost, defineFacet, type Self } from "../../../src/host/index.ts";
import { defineRegistry } from "../../../src/registries/index.ts";
import { constant } from "../../../src/state/index.ts";
import { loaded } from "../../support/hosts.ts";
import { fakeTimers, flushed, rejection } from "../../support/observation.ts";
import { Core, Counter, Info, noErrors, Page, Svc, serveGated } from "./host-test-support.ts";

describe("get", () => {
	it("waits for an unserved type and a contract mismatch until its readyTimeout, then rejects with the cause", async () => {
		const { host } = await loaded((h) => h.serve(Info, () => ({ title: constant("t") })));
		const quick = { readyTimeout: 5 };
		expect(await rejection(host.get(Page, { id: 1 }, context, quick))).toEqual({
			code: "unavailable",
			message: "app.page is not served here",
		});
		const InfoV2 = local("app.info", { version: 2, params: {}, members: { title: str() } });
		const Changed = local("app.info", { version: 1, params: {}, members: { title: int() } });
		expect(await rejection(host.get(InfoV2, {}, context, quick))).toMatchObject({ code: "contract_mismatch" });
		expect(await rejection(host.get(Changed, {}, context, quick))).toMatchObject({ code: "contract_mismatch" });
		const Same = local("app.info", { version: 1, params: {}, members: { title: str() } });
		expect((await host.get(Same, {}, context)).title.value).toBe("t");
	});

	it("checks params with L1 (invalid/params)", async () => {
		const { host } = await loaded((h) => h.serve(Page, ({ id }) => ({ id: constant(id) })));
		// @ts-expect-error: a string is not an int
		expect(await rejection(host.get(Page, { id: "x" }, context))).toMatchObject({
			code: "invalid",
			reason: "params",
		});
	});
});

describe("deadlines of gets", () => {
	fakeTimers();

	it("reject with unavailable while no attempt has failed (the last failure: see object/attempt/failures-and-ending.test.ts)", async () => {
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => serveGated(h, gate.promise, []));
		const waiting = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 500 }));
		await vi.advanceTimersByTimeAsync(500);
		expect(await waiting).toEqual({ code: "unavailable", message: "app.svc(1): did not become live within 500 ms" });
	});

	it("are per getter: the first to pass releases only its own reference, the attempt goes on for the other", async () => {
		const gate = Promise.withResolvers<void>();
		const closes: string[] = [];
		const { host } = await loaded((h) => serveGated(h, gate.promise, closes), { readyTimeout: 10_000 });
		const early = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 100 }));
		const late = host.get(Svc, { id: 1 }, context, { readyTimeout: 1000 });
		await vi.advanceTimersByTimeAsync(100);
		expect(await early).toMatchObject({ code: "unavailable" });
		gate.resolve();
		expect((await late).n.value).toBe(1);
		expect(closes).toEqual([]);
	});
});

describe("close", () => {
	it("ends every object, the last to go live first, and rejects new calls", async () => {
		const Outer = local("app.outer", { version: 1, params: {}, members: { title: str() } });
		const { host } = await loaded((h) => {
			h.serve(Info, () => ({ title: constant("info") }));
			h.serve(Outer, (_, self) => ({ title: self.get(Info, {}).title }));
		});
		const ends: string[] = [];
		const outer = await host.get(Outer, {}, context);
		const info = await host.get(Info, {}, context);
		void (await outer.title.watch(context)).closed.then(() => ends.push("outer"));
		void (await info.title.watch(context)).closed.then(() => ends.push("info"));
		await host.close(context);
		expect(ends).toEqual(["outer", "info"]);
		expect(await rejection(host.get(Info, {}, context))).toEqual({
			code: "released",
			reason: "closed",
			message: "the host is closed",
		});
		expect(() => info.title.value).toThrow("app.info: ended");
	});

	it("ends every object at once: calls fail released before any close ran", async () => {
		const closing = Promise.withResolvers<void>();
		const { host } = await loaded((h) =>
			h.serve(Counter, (_, self) => {
				self.open(
					async () => null,
					() => closing.promise,
				);
				return { count: constant(1), bump: async () => null };
			}),
		);
		const counter = await host.get(Counter, {}, context);
		const closed = host.close(context);
		expect(await rejection(counter.bump(context))).toEqual({
			code: "released",
			reason: "ended",
			message: "app.counter: ended",
		});
		closing.resolve();
		await closed;
	});

	it("aborts a pending open and does not wait for it; its late value is closed with close", async () => {
		const gate = Promise.withResolvers<void>();
		const closes: string[] = [];
		const { host } = await loaded((h) => serveGated(h, gate.promise, closes));
		const got = rejection(host.get(Svc, { id: 1 }, context));
		await flushed();
		await host.close(context);
		expect(await got).toEqual({ code: "released", reason: "ended", message: "app.svc(1): ended" });
		gate.resolve();
		await flushed();
		expect(closes).toEqual(["svc 1 close"]);
	});

	it("joins an ending running in the background", async () => {
		const closing = Promise.withResolvers<void>();
		const { host } = await loaded((h) =>
			h.serve(Svc, ({ id }, self) => {
				self.open(
					async () => null,
					() => closing.promise,
				);
				return { n: constant(id) };
			}),
		);
		(await host.get(Svc, { id: 1 }, context)).release();
		let closed = false;
		const close = host.close(context).then(() => {
			closed = true;
		});
		await flushed();
		expect(closed).toBe(false);
		closing.resolve();
		await close;
	});

	it("closes object by object, a dependent before its dependencies", async () => {
		const View = local("app.view", { version: 1, params: { id: int() }, members: { n: int() } });
		const events: string[] = [];
		/** A native whose close records when it starts and, a turn later, when it ends. */
		const open = (self: Self, name: string): void => {
			self.open(
				async () => null,
				async () => {
					events.push(`${name} closing`);
					await flushed();
					events.push(`${name} closed`);
				},
			);
		};
		const { host } = await loaded((h) => {
			h.serve(Svc, ({ id }, self) => {
				open(self, `svc ${id}`);
				return { n: constant(id) };
			});
			h.serve(View, ({ id }, self) => {
				open(self, `view ${id}`);
				return { n: self.get(Svc, { id }).n };
			});
		});
		await host.get(View, { id: 1 }, context);
		await host.get(View, { id: 2 }, context);
		await host.close(context);
		expect(events).toEqual([
			"view 2 closing",
			"view 2 closed",
			"svc 2 closing",
			"svc 2 closed",
			"view 1 closing",
			"view 1 closed",
			"svc 1 closing",
			"svc 1 closed",
		]);
	});
});

describe("close, its order and its races", () => {
	it("returns one closing to every caller: a second close waits for the first", async () => {
		const closing = Promise.withResolvers<void>();
		const { host } = await loaded((h) =>
			h.serve(Counter, (_, self) => {
				self.open(
					async () => null,
					() => closing.promise,
				);
				return { count: constant(1), bump: async () => null };
			}),
		);
		const first = host.close(context);
		let second = false;
		void host.close(context).then(() => {
			second = true;
		});
		await flushed();
		expect(second).toBe(false);
		closing.resolve();
		await first;
		await flushed();
		expect(second).toBe(true);
	});

	it("tears down what a failed dependent holds with close, and waits for it", async () => {
		const Pair = local("app.pair", { version: 1, params: { id: int() }, members: { n: int() } });
		const closing = Promise.withResolvers<void>();
		const closes: string[] = [];
		const { host } = await loaded((h) => {
			h.serve(Svc, ({ id }, self) => {
				self.open(
					async () => null,
					async (_value, reason) => {
						closes.push(`svc ${reason.kind}`);
						await closing.promise;
					},
				);
				return { n: constant(id) };
			});
			h.serve(Core, (_, self) => {
				self.open(
					async () => {
						throw new Error("offline");
					},
					() => {},
				);
				return { n: constant(0) };
			});
			h.serve(Pair, ({ id }, self) => ({
				n: self.derive([self.get(Svc, { id }).n, self.get(Core, {}).n], ([n]) => n),
			}));
		});
		// The pair fails on the core (R18) and keeps its references: svc(1), live before the pair, held by it alone.
		const svc = await host.get(Svc, { id: 1 }, context);
		void host.get(Pair, { id: 1 }, context).catch(() => {});
		await flushed();
		svc.release();
		let closed = false;
		const close = host.close(context).then(() => {
			closed = true;
		});
		await flushed();
		expect([closes, closed]).toEqual([["svc close"], false]);
		closing.resolve();
		await close;
	});

	it("goes on when onError throws: failures are still classified, teardowns still finish", async () => {
		const host = createHost({
			onError: () => {
				throw new Error("onError threw");
			},
		});
		const facet = defineFacet((h) =>
			h.serve(Svc, ({ id }, self) => {
				self.open(
					async () => {
						if (id === 2) throw broken(new Error("no config"));
						return null;
					},
					() => {
						throw new Error("close threw");
					},
				);
				return { n: constant(id) };
			}),
		);
		await host.load([{ name: "a", facet }], context);
		// The background end reports its throwing close; the next instance waits for that teardown.
		(await host.get(Svc, { id: 1 }, context)).release();
		expect((await host.get(Svc, { id: 1 }, context)).n.value).toBe(1);
		expect(await rejection(host.get(Svc, { id: 2 }, context))).toEqual({
			code: "unavailable",
			message: "app.svc(2): no config",
		});
	});

	describe("with a backoff window running", () => {
		fakeTimers();

		it("ends an object waiting for its window and clears every timer", async () => {
			const { host } = await loaded((h) =>
				h.serve(Svc, (_, self) => {
					self.open(
						async () => {
							throw new Error("offline");
						},
						() => {},
					);
					return { n: constant(0) };
				}),
			);
			const first = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 100 }));
			await vi.advanceTimersByTimeAsync(100);
			await first;
			const waiting = rejection(host.get(Svc, { id: 1 }, context));
			await flushed();
			await host.close(context);
			expect(await waiting).toEqual({ code: "released", reason: "ended", message: "app.svc(1): ended" });
			expect(vi.getTimerCount()).toBe(0);
		});
	});
});

describe("getters", () => {
	it("one cancelled while another waits for the same object: the other gets it, the object lives", async () => {
		const { context: cancellable, cancel } = withCancel(context);
		const factory = vi.fn((_: { id: number }) => {
			cancel(new Error("cancelled"));
			return { id: constant(1) };
		});
		const { host } = await loaded((h) => h.serve(Page, factory));
		const [cancelled, kept] = await Promise.allSettled([
			host.get(Page, { id: 1 }, cancellable),
			host.get(Page, { id: 1 }, context),
		]);
		expect(cancelled).toMatchObject({ status: "rejected", reason: new Error("cancelled") });
		expect(kept.status === "fulfilled" && kept.value.id.value).toBe(1);
		await host.get(Page, { id: 1 }, context);
		expect(factory).toHaveBeenCalledTimes(1);
	});
});

describe("host.registry and the host's close (fix round 1)", () => {
	const Absent = defineRegistry<number, number>("app.absent", { version: 1 });

	it("ends a waiting host.registry at the close with released/closed, its deadline timer with it (Sol 5, Astra 5)", async () => {
		const host = createHost(noErrors);
		await host.load([], context);
		let outcome: unknown;
		void rejection(host.registry(Absent, context, { readyTimeout: 60_000 })).then((error) => {
			outcome = error;
		});
		await flushed();
		await host.close(context);
		await flushed();
		expect(outcome).toMatchObject({ code: "released", reason: "closed" });
	});
});
