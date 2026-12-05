// Restarts: repeated reloads, detaching references, live failures and held job state.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../../src/context/index.ts";
import { evolve, int, local, method, obj } from "../../../../../src/contracts/index.ts";
import { ChordError } from "../../../../../src/data/index.ts";
import { defineDocument, type SingletonHandle } from "../../../../../src/documents/index.ts";
import { createHost, defineFacet, type StoreSelf } from "../../../../../src/host/index.ts";
import { defineJob } from "../../../../../src/jobs/index.ts";
import { constant } from "../../../../../src/state/index.ts";
import { failLive, loaded } from "../../../../support/hosts.ts";
import { changesOf, delivered, fakeTimers, flushed, valuesOf } from "../../../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../../../support/stores.ts";
import { attempted, Pure, servePure } from "../object-test-support.ts";

describe("reload: a reference detaching from a parked restart's old attempt (Opus G1)", () => {
	it("follows the old instance while its call drains, then keeps its last value with the failure once", async () => {
		const Missing = local("app.missing", { version: 1, params: {}, members: {} });
		const gate = Promise.withResolvers<void>();
		const { host } = await loaded((h) => servePure(h, "v1", 1, [gate.promise]), { closeTimeout: 60_000 });
		const pure = await host.get(Pure, {}, context);
		const calls = changesOf(await pure.n.watch(context));
		const bumping = pure.bump(context);
		await flushed();
		const parked = defineFacet((h) =>
			h.serve(Pure, (_, self) => {
				self.get(Missing, {});
				return { n: constant(9), label: constant("v2"), bump: async () => 0 };
			}),
		);
		const report = await host.reload([{ name: "@test/app", facet: parked }], context);
		expect(report.objects[0]).toMatchObject({ kind: "parked" });
		expect(pure.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		// The old attempt's call still commits: the reference follows it until it ended.
		gate.resolve();
		expect(await bumping).toBe(1);
		await delivered();
		expect([pure.n.value, calls.map((call) => call.kind), valuesOf(calls)[0]]).toEqual([1, ["value", "failed"], 1]);
		await host.close(context);
	});
});

describe("a live failure: an older version's mapping follows the admitted commits (final review)", () => {
	it("stops an older reference after its instance's admitted final commit published (Astra, G1)", async () => {
		const V1 = local("app.admitted", { version: 1, params: {}, members: { n: int() } });
		const V2 = evolve(V1, (e) => e.state("n", obj({ n: int() })));
		const State = defineDocument("state", {
			version: 1,
			schema: obj({ n: int() }),
			initial: () => ({ n: 0 }),
			persist: true,
			checkpointWhen: () => false,
		});
		const store = await memoryStore();
		let own: SingletonHandle<{ n: number }> | undefined;
		let self: StoreSelf | undefined;
		const facet = defineFacet((h) =>
			h.serve(
				V2,
				(_, declared) => {
					self = declared;
					own = declared.document(State);
					return { n: own };
				},
				{ accepts: { 1: { state: { n: (value) => value.n } } } },
			),
		);
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "@app/admitted", facet }], context);
		const old = await host.get(V1, {}, context);
		const current = await host.get(V2, {}, context);
		const calls = changesOf(await old.n.watch(context));
		// A commit admitted before the failure: v1's mapping and v2's member both get it, then the failure.
		const held = holdNextCommit(store);
		const change = own!.change((draft) => {
			draft.n = 5;
		}, context);
		await held.entered;
		failLive(attempted, self!, new ChordError({ code: "unavailable", message: "boom" }));
		held.release();
		await change;
		await delivered();
		expect({ old: old.n.value, current: current.n.value, calls: valuesOf(calls) }).toEqual({
			old: 5,
			current: { n: 5 },
			calls: [5, { failed: "boom" }],
		});
		old.release();
		current.release();
		await host.close(context);
		await store.close(context);
	});
});

describe("a native restart: references take their last values after the admitted commits (final review)", () => {
	it("keeps the value of a commit admitted before the restart's seal while the new instance opens (Sol, G1)", async () => {
		const Type = local("app.restart-admitted", { version: 1, params: {}, members: { x: obj({ n: int() }) } });
		const Doc = defineDocument("doc", {
			version: 1,
			schema: obj({ n: int() }),
			initial: () => ({ n: 0 }),
			persist: true,
			checkpointWhen: () => false,
		});
		const facet = (open: () => Promise<number>) =>
			defineFacet((h) =>
				h.serve(Type, (_, self) => {
					counter = self.document(Doc);
					self.open(open, () => {});
					return { x: counter };
				}),
			);
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		const opening = Promise.withResolvers<number>();
		let counter: SingletonHandle<{ n: number }> | undefined;
		await host.load([{ name: "@app/restart", facet: facet(async () => 0) }], context);
		const ref = await host.get(Type, {}, context);
		// A commit admitted to the store (no running call's promise), then a restart whose new native stays opening.
		const held = holdNextCommit(store);
		const outgoing = counter!;
		const change = outgoing.change((draft) => {
			draft.n = 1;
		}, context);
		await held.entered;
		await host.reload([{ name: "@app/restart", facet: facet(() => opening.promise) }], context);
		await delivered();
		held.release();
		await change;
		await delivered();
		expect([ref.state.value.kind, ref.x.value]).toEqual(["loading", { n: 1 }]);
		opening.resolve(1);
		await host.close(context);
		await store.close(context);
	});
});

describe("held job state (D8)", () => {
	fakeTimers();

	it("leaves no timer behind when its object ends while a flush of held state is storing", async () => {
		const Steps = defineDocument("app.steps", {
			schema: obj({ n: int() }),
			version: 1,
			initial: () => ({ n: 0 }),
			persist: true,
			checkpointWhen: () => false,
		});
		const Work = defineJob("app.work", {
			version: 1,
			args: obj({ within: int() }),
			result: int(),
			state: Steps,
			persist: { resume: "rerun" },
		});
		const Worker = local("app.worker", { version: 1, params: {}, members: { start: method(int()) } });
		const store = await memoryStore();
		const { host } = await loaded(
			(h) =>
				h.serve(Worker, (_, self) => {
					const job = self.job(Work, {
						run: async ({ within }, ctx) => {
							const deferred = { persistence: { kind: "deferred", withinMs: within } } as const;
							await ctx.state.change(
								(draft) => {
									draft.n = within;
								},
								ctx,
								deferred,
							);
							return new Promise<number>(() => {});
						},
					});
					return {
						start: async (within: number, ctx: Context) => {
							await job.start({ within }, ctx);
							return null;
						},
					};
				}),
			{ store, closeTimeout: 10 },
		);
		const worker = await host.get(Worker, {}, context);
		// Two held changes: one due at 50 ms, one at 60 s.
		await worker.start(50, context);
		await worker.start(60_000, context);
		await vi.advanceTimersByTimeAsync(0);
		const held = holdNextCommit(store);
		await vi.advanceTimersByTimeAsync(50);
		await held.entered;
		// The object ends while the 50 ms flush is storing: no timer may be set for the 60 s one after its end.
		const closing = host.close(context);
		held.release();
		// The close bound (fake time) cuts the never-ending runs.
		await vi.advanceTimersByTimeAsync(10);
		await closing;
		expect(vi.getTimerCount()).toBe(0);
		await store.close(context);
	});
});
