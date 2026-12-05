// A ChordObject failing: cleanup of a failed activation and a live failure.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, obj } from "../../../../src/contracts/index.ts";
import { broken, ChordError } from "../../../../src/data/index.ts";
import { defineDocument, type SingletonHandle } from "../../../../src/documents/index.ts";
import type { Self } from "../../../../src/host/index.ts";
import { constant, type Watchable } from "../../../../src/state/index.ts";
import { failLive, loaded, restartable, StoreRestartable, storeRestartable } from "../../../support/hosts.ts";
import { changesOf, delivered, flushed, rejection, valuesOf } from "../../../support/observation.ts";
import { holdNextCommit, memoryStore } from "../../../support/stores.ts";
import { attempted, COUNTER, Core, List, Store, serveStore } from "./object-test-support.ts";

describe("a failed activation's cleanup (audit)", () => {
	it("closes the natives that opened before it releases its references: a close may use them", async () => {
		const Dependent = local("app.dependent", { version: 1, params: { id: int() }, members: { n: int() } });
		const seen: unknown[] = [];
		const { host, errors } = await loaded((h) => {
			h.serve(Core, () => ({ n: constant(5) }));
			h.serve(Dependent, (_, self) => {
				const core = self.get(Core, {});
				self.open(
					async () => null,
					() => {
						try {
							seen.push(core.n.value);
						} catch (error) {
							seen.push(String(error));
						}
					},
				);
				self.open(
					async () => {
						throw broken(new Error("open failed"));
					},
					() => {},
				);
				return { n: core.n };
			});
		});
		await expect(host.get(Dependent, { id: 1 }, context)).rejects.toThrow("open failed");
		await flushed();
		expect(errors.find(({ kind }) => kind === "activation_failed")).toMatchObject({ failure: { kind: "broken" } });
		expect(seen).toEqual([5]);
		await host.close(context);
	});
});

describe("a live object failing (slice 6a §1.4)", () => {
	it("fails broken: calls reject with the cause, one object_failed report, natives close, then references go", async () => {
		const events: string[] = [];
		let list: Watchable<unknown> | undefined;
		const { reference, fail, errors } = await restartable(
			attempted,
			(_, self) => {
				list = self.document(List);
				const core = self.get(Core, {});
				self.open(
					async () => null,
					() => {
						events.push(`close sees core ${core.n.value}`);
					},
				);
			},
			{ serve: (h) => h.serve(Core, () => ({ n: constant(1) })) },
		);
		const states: string[] = [];
		(await reference.state.watch(context)).start(async (call) => {
			if (call.kind === "value") states.push(call.value.kind);
		});
		fail();
		const touched = rejection(reference.touch(context));
		expect(await touched).toMatchObject({ code: "unavailable", message: "boom" });
		expect(errors).toEqual([expect.objectContaining({ kind: "object_failed", object: "app.restartable(1)" })]);
		// A failure of the sealed attempt is ignored.
		fail();
		await flushed();
		expect(events).toEqual(["close sees core 1"]);
		expect(errors.length).toBe(1);
		expect(list!.value).toEqual({ items: [] });
		await delivered();
		expect(states).toEqual(["failed"]);
	});

	it("keeps its state members' last values for same-host reads; a live dependent's derive over them stays live", async () => {
		const Viewer = local("app.count-viewer", { version: 1, params: {}, members: { tens: int() } });
		let store: Self | undefined;
		const { host, errors } = await loaded((h) => {
			h.serve(Store, (_, self) => {
				store = self;
				return serveStore(self);
			});
			h.serve(Viewer, (_, self) => ({ tens: self.derive([self.get(Store, {}).count], ([n]) => n * 10) }));
		});
		const ref = await host.get(Store, {}, context);
		await ref.add({ text: "a" }, context);
		const viewer = await host.get(Viewer, {}, context);
		const tens = changesOf(await viewer.tens.watch(context));
		// A change committed in the turn of the failure: the frozen member computes it.
		await ref.add({ text: "b" }, context);
		failLive(attempted, store!, new ChordError({ code: "unavailable", message: "boom" }));
		expect(ref.count.value).toBe(2);
		expect(await rejection(ref.add({ text: "c" }, context))).toMatchObject({ message: "boom" });
		expect(viewer.state.value).toEqual({ kind: "live" });
		expect(viewer.tens.value).toBe(20);
		await delivered();
		expect(valuesOf(tens)).toEqual([20]);
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed"]);
		// A retry takes the new attempt's members.
		ref.retry();
		(await host.get(Store, {}, context)).release();
		expect(ref.count.value).toBe(2);
		await host.close(context);
	});

	it("lets a commit admitted before the failure adopt and publish once, derives and dependents included", async () => {
		const Counter = defineDocument("counter", { ...COUNTER, persist: true, checkpointWhen: () => false });
		const Doubled = local("app.doubled", { version: 1, params: {}, members: { double: int() } });
		const Viewer = local("app.double-viewer", { version: 1, params: {}, members: { tens: int() } });
		const store = await memoryStore();
		let self: Self | undefined;
		let counter: SingletonHandle<{ n: number }> | undefined;
		const { host } = await loaded(
			(h) => {
				h.serve(Doubled, (_, s) => {
					self = s;
					counter = s.document(Counter);
					return { double: s.derive([counter], ([c]) => c.n * 2) };
				});
				h.serve(Viewer, (_, s) => ({ tens: s.derive([s.get(Doubled, {}).double], ([n]) => n * 10) }));
			},
			{ store },
		);
		const ref = await host.get(Doubled, {}, context);
		const viewer = await host.get(Viewer, {}, context);
		const doubles = changesOf(await ref.double.watch(context));
		const tens = changesOf(await viewer.tens.watch(context));
		const held = holdNextCommit(store);
		const change = counter!.change((draft) => {
			draft.n = 1;
		}, context);
		await held.entered;
		failLive(attempted, self!, new ChordError({ code: "unavailable", message: "boom" }));
		held.release();
		await change;
		await delivered();
		expect(ref.state.value.kind).toBe("failed");
		expect([counter!.value, ref.double.value, viewer.tens.value]).toEqual([{ n: 1 }, 2, 20]);
		// The admitted commit publishes once; then the reference's member holds it (the failure once). A derive over it
		// keeps its last value.
		expect(valuesOf(doubles)).toEqual([2, { failed: "boom" }]);
		expect(valuesOf(tens)).toEqual([20]);
		await host.close(context);
		await store.close(context);
	});

	it("starts a retry's factory only once a commit admitted before the failure adopted", async () => {
		const V1 = defineDocument("counter", { ...COUNTER, persist: true, checkpointWhen: () => false });
		const V2 = defineDocument("counter", {
			schema: obj({ m: int() }),
			version: 2,
			initial: () => ({ m: 0 }),
			migrate: (old) => ({ m: (old as { n: number }).n }),
			persist: true,
			checkpointWhen: () => false,
		});
		const store = await memoryStore();
		const counters: SingletonHandle<{ n: number } | { m: number }>[] = [];
		const { host, reference, attempts } = await storeRestartable(
			attempted,
			(attempt, self) => void counters.push(self.document(attempt === 1 ? V1 : V2)),
			{ store, closeTimeout: 5 },
		);
		const v1 = counters[0] as SingletonHandle<{ n: number }>;
		await v1.change((draft) => {
			draft.n = 1;
		}, context);
		const held = holdNextCommit(store);
		const change = v1.change((draft) => {
			draft.n = 2;
		}, context);
		await held.entered;
		failLive(attempted, attempts[0]!, new ChordError({ code: "unavailable", message: "boom" }));
		// Past the drain: only the admitted step holds the retry.
		await new Promise((resolve) => setTimeout(resolve, 20));
		reference.retry();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(counters).toHaveLength(1);
		held.release();
		await change;
		(await host.get(StoreRestartable, {}, context)).release();
		expect(counters[1]!.value).toEqual({ m: 2 });
		await host.close(context);
		await store.close(context);
	});

	it("is recovered by ref.retry(): a new attempt, the documents as they were", async () => {
		const lists: SingletonHandle<{ items: string[] }>[] = [];
		const { restart } = await restartable(attempted, (_, self) => {
			lists.push(self.document(List));
		});
		await lists[0]!.change((draft) => void draft.items.push("a"), context);
		await restart();
		expect(lists[1]!.value).toEqual({ items: ["a"] });
	});
});
