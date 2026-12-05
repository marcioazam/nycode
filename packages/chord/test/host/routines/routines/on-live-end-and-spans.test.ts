// Routines declared with `onLive`, routines at the end, and routine spans.

import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../../src/context/index.ts";
import { int, local, remote } from "../../../../src/contracts/index.ts";
import type { Op } from "../../../../src/delta/index.ts";
import { type Ctx, type RefState, type Self, sleep } from "../../../../src/host/index.ts";
import type { NativeWatchable, Watchable } from "../../../../src/watch.ts";
import { loaded, Server, type TestPrincipal } from "../../../support/hosts.ts";
import { linked } from "../../../support/links.ts";
import { expectCollected, fakeTimers, flushed } from "../../../support/observation.ts";
import {
	bump,
	Doc,
	Item,
	type NativeWatchValueCall,
	recorded,
	reports,
	Store,
	store,
	type WatchValueCall,
	writable,
} from "./routines-test-support.ts";

describe("onLive", () => {
	fakeTimers();

	it("is called once when its object is live; returning ends it", async () => {
		let calls = 0;
		await store((_, self) => {
			self.onLive(async () => {
				calls++;
			});
		});
		await vi.advanceTimersByTimeAsync(10_000);
		expect(calls).toBe(1);
	});

	it("restarts after a throw with the backoff, reset after a run of at least a minute", async () => {
		const starts: number[] = [];
		const { errors } = await store((_, self) => {
			self.onLive(async (ctx) => {
				starts.push(Date.now());
				if (starts.length === 3) await sleep(60_000, ctx);
				throw new Error(`run ${starts.length}`);
			});
		});
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(1_000);
		await vi.advanceTimersByTimeAsync(2_000 + 60_000);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(starts).toEqual([0, 1_000, 3_000, 64_000]);
		expect(reports(errors)).toEqual(["onLive #1: run 1", "onLive #1: run 2", "onLive #1: run 3", "onLive #1: run 4"]);
	});

	it("is aborted by its object's end: no report, no restart", async () => {
		let calls = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.onLive(async (ctx) => {
					calls++;
					await sleep(1_000_000, ctx);
				});
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await vi.advanceTimersByTimeAsync(0);
		item.release();
		await vi.advanceTimersByTimeAsync(10_000);
		expect({ calls, errors, timers: vi.getTimerCount() }).toEqual({ calls: 1, errors: [], timers: 0 });
	});
});

describe("routines and the end", () => {
	it("start in the turn their object went live, next to a method call admitted in that turn", async () => {
		const order = recorded<string>();
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.on(doc, async ({ value }) => void order.push(`on ${value.n}`));
				self.onLive(async () => void order.push("onLive"));
				return {
					n: self.derive([doc], ([d]) => d.n),
					bump: async (ctx) => {
						order.push("bump");
						return bump(doc, ctx);
					},
				};
			}),
		);
		const item = host.hold(Item, { id: 1 }, context);
		const bumped = item.bump(context);
		// The parked call runs as the object goes live, then `onLive` in that turn, the first `on` call after its watch;
		// the call's commit may land while `on 0` runs, and a call after a busy one waits for the settling turn.
		await item.state.watch(context).then((watch) => watch.stop());
		await bumped;
		await order.reached(4);
		expect(order).toEqual(["bump", "onLive", "on 0", "on 1"]);
	});

	it("never start a routine call once the object ended in its first turn: no call, no report, no rejection", async () => {
		const calls: string[] = [];
		let held: { release(): void } | undefined;
		const { host, errors } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.on(doc, async () => void calls.push("on"));
				self.onLive(async () => {
					calls.push("onLive #1");
					held!.release();
				});
				self.onLive(async () => void calls.push("onLive #2"));
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		);
		held = host.hold(Item, { id: 1 }, context);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect({ calls, errors }).toEqual({ calls: ["onLive #1"], errors: [] });
	});

	it("are in the drain before their handler runs: a handler releasing the last reference keeps natives open", async () => {
		const gate = Promise.withResolvers<void>();
		const events: string[] = [];
		let held: { release(): void } | undefined;
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.open(
					async () => null,
					() => void events.push("native closed"),
				);
				self.on(doc, async ({ value }) => {
					if (value.n === 0) return;
					// Ends its own object before its first await.
					held!.release();
					await gate.promise;
					events.push("handler done");
				});
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		held = item;
		await flushed();
		// The call may see its object end: its own routine ends it.
		await item.bump(context).catch(() => {});
		await flushed();
		expect(events).toEqual([]);
		gate.resolve();
		await flushed();
		expect(events).toEqual(["handler done", "native closed"]);
	});

	it("make no call queued behind a busy one once the object ended", async () => {
		const gate = Promise.withResolvers<void>();
		const calls: unknown[] = [];
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.on(doc, async ({ value }) => {
					calls.push(value);
					await gate.promise;
				});
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await flushed();
		await item.bump(context);
		await flushed();
		item.release();
		gate.resolve();
		await flushed();
		expect(calls).toEqual([{ n: 0 }]);
	});

	it("release their calls' ctx.get references when each call settles", async () => {
		const Other = local("app.other", { version: 1, params: { id: int() }, members: { n: int() } });
		const { host } = await loaded((h) => {
			h.serve(Other, (_, self) => ({ n: self.derive([self.document(Doc)], ([d]) => d.n) }));
			h.serve(Store, (_, self) => {
				const doc = self.document(Doc);
				self.onLive(async (ctx) => {
					await ctx.get(Other, { id: 1 });
				});
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			});
		});
		await flushed();
		expect(host.references(Other).value).toEqual([]);
	});

	it("act as a remote object's principal", async () => {
		const Watcher = remote("app.watcher", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: {},
		});
		const seen: unknown[] = [];
		const { client } = await linked(
			(h) =>
				h.serve(Watcher, (_, _principal, self) => {
					self.onLive(async (ctx) => void seen.push(ctx.principal));
					return {};
				}),
			{ child: { kind: "guest", session: "S1" } },
		);
		await client.get(Watcher, {}, context);
		await flushed();
		expect(seen).toEqual([{ kind: "guest", session: "S1" }]);
	});

	it("type their handler by the source's kind: ops and retired for a JSON watchable, the value alone for a native one", () => {
		const declare = (self: Self<TestPrincipal>, doc: Watchable<{ n: number }>, state: NativeWatchable<RefState>) => {
			self.on(doc, async (call, ctx) => {
				expectTypeOf(call).toEqualTypeOf<WatchValueCall<{ n: number }>>();
				expectTypeOf(call.ops).toEqualTypeOf<readonly Op[]>();
				expectTypeOf(call.retired).toEqualTypeOf<boolean>();
				expectTypeOf(ctx).toEqualTypeOf<Ctx<TestPrincipal>>();
			});
			self.on(state, async (call, ctx) => {
				expectTypeOf(call).toEqualTypeOf<NativeWatchValueCall<RefState>>();
				expectTypeOf(ctx).toEqualTypeOf<Ctx<TestPrincipal>>();
			});
		};
		void declare;
	});

	it("are aborted by host.close, which drains their running calls (bounded by closeTimeout)", async () => {
		const ended: string[] = [];
		const { host, errors } = await loaded(
			(h) => {
				h.serve(Store, (_, self) => {
					const doc = self.document(Doc);
					self.onLive(async (ctx) => {
						await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
						await new Promise((resolve) => setTimeout(resolve, 10));
						ended.push("object");
					});
					self.onLive(async () => {
						// Never stops: the drain gives up at closeTimeout.
						await new Promise(() => {});
					});
					return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
				});
			},
			{ closeTimeout: 50 },
		);
		await flushed();
		await host.close(context);
		expect(ended).toEqual(["object"]);
		expect(errors).toEqual([{ kind: "drain_timeout", object: "app.store" }]);
	});

	it("leave nothing of an ended object: its routines' watches and contexts are collected", async () => {
		const { source, watches } = writable(0);
		let refs: WeakRef<object>[] = [];
		const { host } = await loaded((h) =>
			h.serve(Item, (_, self) => {
				const doc = self.document(Doc);
				self.on(source, async (_change, ctx) => void refs.push(new WeakRef(ctx)));
				self.on(doc, async (_change, ctx) => void refs.push(new WeakRef(ctx)));
				return { n: self.derive([doc], ([d]) => d.n), bump: async (ctx) => bump(doc, ctx) };
			}),
		);
		const item = await host.get(Item, { id: 1 }, context);
		await flushed();
		item.release();
		await flushed();
		expect({ watches: watches.size, calls: refs.length }).toEqual({ watches: 0, calls: 2 });
		await expectCollected(...refs);
		refs = [];
	});
});

describe("routine spans (slice 9)", () => {
	it("traces each routine call as a root, its commits events of it, a throw `routine_failed`", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const seen = recorded<number>();
		const { ref } = await store(
			(doc, self) => {
				self.on(doc, async ({ value }) => {
					seen.push(value.n);
					if (value.n === 1) throw new Error("odd");
				});
				self.onLive(async (ctx) => {
					await bump(doc, ctx);
				});
			},
			{ telemetry },
		);
		// The call of 1 threw; its span ends in the turn it threw.
		await seen.reached(2);
		await flushed();
		expect(seen).toContain(1);
		const routines = telemetry.getSpans().filter(({ name }) => name === "chord.routine");
		const live = routines.find(({ attributes }) => attributes.routine === "onLive")!;
		expect([live.parentId, live.attributes]).toEqual([
			null,
			{
				"chord.host": "client",
				type: "app.store",
				object: "app.store",
				routine: "onLive",
				position: 1,
				outcome: "ok",
			},
		]);
		expect(live.events.map(({ name }) => name)).toEqual(["chord.commit"]);
		const ons = routines.filter(({ attributes }) => attributes.routine === "on");
		expect(ons.map(({ attributes, status }) => [attributes.outcome, status.status])).toContainEqual([
			"error",
			"error",
		]);
		const failedCall = ons.find(({ status }) => status.status === "error")!;
		expect(failedCall.status).toEqual({ status: "error", error: { name: "routine_failed", message: "odd" } });
		// Its backoff (review L7), and the commit that changed its source: the `onLive` call's.
		expect(failedCall.events).toEqual([{ name: "chord.retry", attributes: { backoff: 1_000 } }]);
		expect(failedCall.links.map(({ context: carrier }) => carrier)).toEqual([live.context]);
		// The first call (the current value) has no trigger.
		expect(ons[0]!.links).toEqual([]);
		expect(ref).toBeDefined();
	});

	it("links a call to the method span whose commit changed its source (review L7)", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const ran = recorded<null>();
		const { ref } = await store((doc, self) => self.on(doc, async () => void ran.push(null)), { telemetry });
		await flushed();
		await telemetry.startSpan({ name: "request" }, (span) => ref.bump(withTelemetry(span, context)));
		// The second call's span ends in the turn it returned.
		await ran.reached(2);
		await flushed();
		const spans = telemetry.getSpans();
		const bumped = spans.find(({ name, attributes }) => name === "chord.method" && attributes.member === "bump")!;
		const calls = spans.filter(({ name }) => name === "chord.routine");
		expect(calls.map(({ links }) => links.map(({ context: carrier }) => carrier))).toEqual([[], [bumped.context]]);
	});
});
