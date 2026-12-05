// Tests of `self.follow` (slice 6b §3, D9, R4): a source over another runtime's synchronous observer, attached during
// activation, its calls marked in the running batch or grouped into one batch outside it, its ends, what it keeps of
// an attachment (only `detach`, called on its own); and of `self.follow(over, attach)` (ERNDL-1191), attached again to
// each runtime a registry gives, with the races p3's plugin-side follower met in review (Opus, Astra, Fable).

import { describe, expect, expectTypeOf, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import type { FollowAttach, FollowAttachment, FollowObserver } from "../../../../src/host/index.ts";
import { FollowSource } from "../../../../src/host/object/follow/follow.ts";
import { Batch } from "../../../../src/state/batch.ts";
import { constant } from "../../../../src/state/index.ts";
import type { Watchable } from "../../../../src/watch.ts";
import { loaded } from "../../../support/hosts.ts";
import { changesOf, delivered, expectCollected, valuesOf } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import { type Count, followed, overRuntimes, Runtime, replaced, served, View } from "./follow-fixtures.ts";

describe("calls", () => {
	it("inside a running batch: one frame per commit, and a derive over two views computes once with both", async () => {
		const { view, a, b, batch, computes } = await served();
		const calls = changesOf(await view.a.watch(context));
		const sums = changesOf(await view.sum.watch(context));
		const before = computes();
		batch.commit(() => {
			a.set(1);
			a.set(2);
			b.set(10);
		}, context);
		await delivered();
		expect(calls).toEqual([
			{
				kind: "value",
				value: { n: 2 },
				ops: [
					["s", ["n"], 1],
					["s", ["n"], 2],
				],
				retired: false,
			},
		]);
		expect(valuesOf(sums)).toEqual([12]);
		expect(computes() - before).toBe(1);
	});

	it("outside any batch: queued and applied in one batch on the next microtask", async () => {
		const { view, a, b, computes } = await served();
		const sums = changesOf(await view.sum.watch(context));
		const before = computes();
		a.set(1);
		b.set(2);
		expect(view.a.value).toEqual({ n: 0 });
		await delivered();
		expect(view.a.value).toEqual({ n: 1 });
		expect(valuesOf(sums)).toEqual([3]);
		expect(computes() - before).toBe(1);
	});

	it("before the attachment resolved: applied in order on its value", async () => {
		const a = new Runtime();
		const gate = Promise.withResolvers<void>();
		a.gate = gate.promise;
		const serving = served(a);
		await delivered();
		a.set(5);
		a.set(6);
		gate.resolve();
		const { view } = await serving;
		expect(view.a.value).toEqual({ n: 6 });
	});

	it("a failed call fails the member until the next value, which replaces it whole (decision 140)", async () => {
		const { host, view, a } = await served();
		const calls = changesOf(await view.a.watch(context));
		for (const observer of a.observers) observer.advance({ kind: "failed", error: new Error("lost") }, context);
		await delivered();
		expect(() => view.a.value).toThrow("lost");
		a.set(4);
		await delivered();
		expect(calls).toEqual([{ kind: "failed", error: new Error("lost") }, replaced(4)]);
		expect(view.state.value).toEqual({ kind: "live" });
		await host.close(context);
	});
});

describe("types", () => {
	// ERNDL-1289 (D27): Chord keeps only `detach` and calls it on its own, so a runtime's detach needs no receiver.
	it("types an attachment's detach as called on its own", () => {
		expectTypeOf<FollowAttachment<Count>["detach"]>().toEqualTypeOf<(this: void) => void>();
	});

	it("infers the value type from the attachment, without a type argument", async () => {
		const runtime = new Runtime();
		// A runtime's own observe, as Durable's `observeConversation` is: typed by its value, not by Chord's observer.
		const observe = (observer: FollowObserver<Count>) => runtime.attach(observer, context);
		await loaded((h) =>
			h.serve(View, (_, self) => {
				const a = self.follow((observer) => observe(observer));
				expectTypeOf(a).toEqualTypeOf<Watchable<Count>>();
				return { a, sum: self.derive([a], ([x]) => x.n) };
			}),
		);
	});
});

describe("activation", () => {
	it("an absent address fails the activation transient; a failed activation detaches what attached", async () => {
		const a = new Runtime();
		const b = new Runtime();
		b.absent = true;
		const { host, errors } = await loaded((h) =>
			h.serve(View, (_, self) => ({ a: self.follow(a.attach), sum: self.derive([self.follow(b.attach)], () => 0) })),
		);
		await expect(host.get(View, {}, context, { readyTimeout: 50 })).rejects.toThrow("followed address is absent");
		expect(errors.find((error) => error.kind === "activation_failed")).toMatchObject({
			failure: { kind: "transient" },
		});
		await delivered();
		expect([a.attachments, a.detached]).toEqual([a.attachments, a.attachments]);
		await host.close(context);
	});
});

describe("ends (R4)", () => {
	it("failed: the live object fails transient once, reported, and its retry attaches again", async () => {
		const { host, errors, view, a, b } = await served();
		a.end({ kind: "failed", error: new ChordError({ code: "unavailable", message: "session failed" }) });
		b.end({ kind: "failed", error: new ChordError({ code: "unavailable", message: "session failed" }) });
		expect(view.state.value).toMatchObject({ kind: "failed", cause: { kind: "transient" } });
		expect((view.state.value as { retryAt?: number }).retryAt).toBeGreaterThan(0);
		expect(errors.filter((error) => error.kind === "object_failed")).toHaveLength(1);
		expect(view.a.value).toEqual({ n: 0 });
		await delivered();
		view.retry();
		await delivered();
		await delivered();
		expect(view.state.value).toEqual({ kind: "live" });
		expect([a.attachments, a.detached, b.attachments]).toEqual([2, 1, 2]);
		a.set(3);
		await delivered();
		expect(view.a.value).toEqual({ n: 3 });
		await host.close(context);
	});

	it("ended: final; a queued retirement reaches the watch first, the value stays, a new watch ends at once", async () => {
		const { host, errors, view, a } = await served();
		const watch = await view.a.watch(context);
		const calls = changesOf(watch);
		a.set(4, true);
		a.end({ kind: "ended" });
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(calls).toMatchObject([{ kind: "value", value: { n: 4 }, retired: true }]);
		expect(view.a.value).toEqual({ n: 4 });
		const late = await view.a.watch(context);
		expect(late.value).toEqual({ n: 4 });
		expect(await late.closed).toEqual({ kind: "ended" });
		expect(errors).toEqual([]);
		expect(view.state.value).toEqual({ kind: "live" });
		await host.close(context);
	});
});

describe("ends during activation and in one batch (review regressions)", () => {
	it("an end before the attachment resolved keeps the attachment's value on the source", async () => {
		const source = new FollowSource(
			async (observer) => {
				observer.end({ kind: "ended" });
				return { value: { n: 7 }, detach() {} };
			},
			{ label: "early end", context, ended() {} },
			new Batch(() => {}, undefined),
		);
		await source.attach(context);
		expect(source.value).toEqual({ n: 7 });
	});

	it.each([
		["ended", { kind: "ended" } as const],
		["failed", { kind: "failed", error: new Error("early failure") } as const],
	])("an %s end before the attachment resolved fails the activation transient", async (_, end) => {
		const a = new Runtime();
		const gate = Promise.withResolvers<void>();
		a.gate = gate.promise;
		// Loading activates the object (local, empty params): its follow attaches meanwhile.
		const loading = loaded((h) =>
			h.serve(View, (_, self) => {
				const left = self.follow(a.attach);
				return { a: left, sum: self.derive([left], ([x]) => x.n) };
			}),
		);
		await delivered();
		a.end(end);
		gate.resolve();
		const { host, errors } = await loading;
		await delivered();
		expect(errors.find((error) => error.kind === "activation_failed")).toMatchObject({
			failure: { kind: "transient" },
		});
		await host.close(context);
		expect(a.detached).toBe(a.attachments);
	});

	it("an end while the object activates (after its sources attached) fails the activation transient", async () => {
		const a = new Runtime();
		let ended = false;
		const { host, errors } = await loaded((h) =>
			h.serve(View, (_, self) => {
				const left = self.follow(a.attach);
				// The activation computes the derives after the follows attached: the runtime ends then.
				const sum = self.derive([left], ([x]) => {
					if (!ended) {
						ended = true;
						a.end({ kind: "ended" });
					}
					return x.n;
				});
				return { a: left, sum };
			}),
		);
		await expect(host.get(View, {}, context, { readyTimeout: 50 })).rejects.toThrow();
		expect(ended).toBe(true);
		expect(errors.find((error) => error.kind === "activation_failed")).toMatchObject({
			failure: { kind: "transient" },
		});
		await host.close(context);
	});

	it("a retirement and an end inside one batch: the watch gets the retirement, then ends", async () => {
		const batch = new Batch(() => {}, undefined);
		let observer: FollowObserver<unknown> | undefined;
		const source = new FollowSource(
			async (attached) => {
				observer = attached;
				return { value: { n: 7 }, detach() {} };
			},
			{ label: "retirement", context, ended() {} },
			batch,
		);
		await source.attach(context);
		const watch = await source.watch(context);
		const calls = changesOf(watch);
		batch.commit(() => {
			observer!.advance({ kind: "value", value: { n: 7 }, ops: [], retired: true }, context);
			observer!.end({ kind: "ended" });
		}, context);
		expect(await watch.closed).toEqual({ kind: "ended" });
		expect(calls).toEqual([{ kind: "value", value: { n: 7 }, ops: [], retired: true }]);
	});

	it("a call and an end outside a batch with nothing watching: a later watch opens at the value and ends", async () => {
		let observer: FollowObserver<unknown> | undefined;
		const source = new FollowSource(
			async (attached) => {
				observer = attached;
				return { value: { n: 0 }, detach() {} };
			},
			{ label: "unwatched", context, ended() {} },
			new Batch(() => {}, undefined),
		);
		await source.attach(context);
		observer!.advance({ kind: "value", value: { n: 1 }, ops: [["s", ["n"], 1]], retired: true }, context);
		observer!.end({ kind: "ended" });
		await delivered();
		const watch = await source.watch(context);
		expect(watch.value).toEqual({ n: 1 });
		expect(await watch.closed).toEqual({ kind: "ended" });
		source.detach();
	});

	it("an end outside a batch after calls of two views: the views of one commit are delivered together", async () => {
		const { host, view, a, b, computes } = await served();
		const sums = changesOf(await view.sum.watch(context));
		const before = computes();
		a.set(1, true);
		b.set(2);
		a.end({ kind: "ended" });
		await delivered();
		expect(valuesOf(sums)).toEqual([3]);
		expect(computes() - before).toBe(1);
		await host.close(context);
	});
});

describe("GC", () => {
	it("a source its runtime ended is still detached at the object's end, then collected", async () => {
		const a = new Runtime();
		const { host } = await served(a);
		a.end({ kind: "ended" });
		await delivered();
		expect(a.detached).toBe(0);
		await host.close(context);
		expect(a.detached).toBe(1);
		await expectCollected(...followed.splice(0));
	});

	it("an ended object's source over a changing source is collected, unsubscribed, its retry dropped", async () => {
		const a = new Runtime();
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const b = new Runtime();
		b.rejects = new Error("no observation");
		give(b);
		await delivered();
		await ref.release();
		await delivered();
		await expectCollected(...followed.splice(0));
		expect([a.observers.size, b.attachments]).toEqual([0, 1]);
		await host.close(context);
	});

	it("an ended object's followed sources are collected, and their observers detached", async () => {
		const a = new Runtime();
		const { host } = await served(a);
		await host.close(context);
		expect(a.observers.size).toBe(0);
		await expectCollected(...followed.splice(0));
	});

	// ERNDL-1289 (D27): the source kept a closure over the whole attachment, and with it the first value.
	it("a live source keeps no first value once a call replaced it", async () => {
		const a = new Runtime();
		const first = new WeakRef(a.value);
		const { host } = await loaded((h) =>
			h.serve(View, (_, self) => ({ a: self.follow(a.attach), sum: constant(0) })),
		);
		const view = await host.get(View, {}, context);
		a.set(1);
		await delivered();
		expect(view.a.value).toEqual({ n: 1 });
		await expectCollected(first);
		await host.close(context);
	});

	// ERNDL-1289 (D27): a follow over a changing source kept its current attachment whole, and with it its first value.
	it("a source over a changing source keeps no first value of its attachments once a call replaced it", async () => {
		const a = new Runtime();
		const firstOfA = new WeakRef(a.value);
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		a.set(1);
		await delivered();
		await expectCollected(firstOfA);
		const b = new Runtime(10);
		const firstOfB = new WeakRef(b.value);
		give(b);
		await delivered();
		b.set(11);
		await delivered();
		expect(ref.a.value).toEqual({ n: 11 });
		await expectCollected(firstOfB);
		await host.close(context);
	});
});

describe("a runtime's detach", () => {
	/** A runtime whose detach records the receiver it is called with. */
	class Receiving extends Runtime {
		readonly receivers: unknown[] = [];

		override readonly attach: FollowAttach<Count> = async () => {
			const receivers = this.receivers;
			return {
				value: this.value,
				detach: function (this: unknown) {
					receivers.push(this);
				},
			};
		};
	}

	// ERNDL-1289 (D27): at the attempt's end a plain follow called it as a method of its state.
	it("is called on its own at a plain follow's end", async () => {
		const a = new Receiving();
		const { host } = await loaded((h) =>
			h.serve(View, (_, self) => ({ a: self.follow(a.attach), sum: constant(0) })),
		);
		await host.get(View, {}, context);
		await host.close(context);
		expect(a.receivers).toEqual([undefined]);
	});

	it("is called on its own over a changing source, for an attachment let go of and at the end", async () => {
		const a = new Receiving();
		const b = new Receiving(10);
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		give(b);
		await delivered();
		expect(a.receivers).toEqual([undefined]);
		await ref.release();
		await host.close(context);
		expect(b.receivers).toEqual([undefined]);
	});
});
