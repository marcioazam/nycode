// Identity, lifetime, reference calls and retries of a ChordObject.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, method, str } from "../../../../src/contracts/index.ts";
import { createHost, defineFacet, type Self } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { fakeTimers, flushed, metered, rejection } from "../../../support/observation.ts";
import { attempted, Core, flaky, Page, Store, Svc, serveStore } from "./object-test-support.ts";

describe("identity and lifetime", () => {
	it("one object per params key; a params type lives from its first get to its last release", async () => {
		const factory = vi.fn(({ id }: { id: number }, self: Self) => {
			const store = self.get(Store, {});
			return {
				label: self.derive([store.count], ([count]) => `${id}: ${count}`),
				slow: async () => null,
			};
		});
		const { host } = await loaded((h) => {
			h.serve(Store, (_, self) => serveStore(self));
			h.serve(Page, factory);
		});
		const [a, b, c] = await Promise.all([
			host.get(Page, { id: 1 }, context),
			host.get(Page, { id: 1 }, context),
			host.get(Page, { id: 2 }, context),
		]);
		expect(factory).toHaveBeenCalledTimes(2);
		const watch = await a.label.watch(context);
		a.release();
		expect(b.label.value).toBe("1: 0");
		b.release();
		expect(await watch.closed).toEqual({ kind: "ended" });
		const again = await host.get(Page, { id: 1 }, context);
		expect(factory).toHaveBeenCalledTimes(3);
		expect([again.label.value, c.label.value]).toEqual(["1: 0", "2: 0"]);
	});

	it("keeps a type with empty params across releases", async () => {
		const factory = vi.fn((_: object, self: Self) => serveStore(self));
		const { host } = await loaded((h) => h.serve(Store, factory));
		const first = await host.get(Store, {}, context);
		await first.add({ text: "milk" }, context);
		first.release();
		const second = await host.get(Store, {}, context);
		expect(second.count.value).toBe(1);
		expect(factory).toHaveBeenCalledTimes(1);
	});

	it("drops an ended object's documents and detaches its derives from other objects' members", async () => {
		const telemetry = await metered();
		const { host } = await loaded(
			(h) => {
				h.serve(Store, (_, self) => serveStore(self));
				h.serve(Page, ({ id }, self) => ({
					label: self.derive([self.get(Store, {}).count], ([count]) => `${id}: ${count}`),
					slow: async () => null,
				}));
			},
			{ telemetry: telemetry.telemetry },
		);
		const store = await host.get(Store, {}, context);
		const page = await host.get(Page, { id: 1 }, context);
		const watch = await page.label.watch(context);
		page.release();
		expect(await watch.closed).toEqual({ kind: "ended" });
		const before = telemetry.counts()["chord.derive.computes"];
		await store.add({ text: "x" }, context);
		expect(telemetry.counts()["chord.derive.computes"]).toBe(before);
	});
});

describe('calls for a reference (decision "References share one wire hold")', () => {
	it("run as the reference's binding's caller; a local object keeps no replica counts", async () => {
		const Who = local("app.who", { version: 1, params: {}, members: { who: method(str(), str()) } });
		const owner = { kind: "owner" } as const;
		const host = createHost<typeof owner>({ principal: owner, onError: () => {} });
		await host.load(
			[
				{
					name: "@test/who",
					facet: defineFacet<typeof owner>((h) =>
						h.serve(Who, () => ({
							who: async (_, ctx) => ctx.principal?.kind ?? "none",
						})),
					),
				},
			],
			context,
		);
		const who = await host.get(Who, {}, context);
		expect(await who.who("?", context)).toBe("owner");
		const object = attempted.map((ref) => ref.deref()).find((each) => each?.label === "app.who")!;
		expect(object.generationOf()).toBeUndefined();
		await host.close(context);
	});
});

describe("retries", () => {
	fakeTimers();

	it("retry a transient failure after 1 s, doubling up to 60 s, and start over after a success", async () => {
		const { times, factory } = flaky((attempt) => attempt <= 8 || attempt === 10);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const got = host.get(Svc, { id: 1 }, context, { readyTimeout: 1_000_000 });
		await vi.advanceTimersByTimeAsync(183_000);
		(await got).release();
		expect(times).toEqual([0, 1000, 3000, 7000, 15000, 31000, 63000, 123000, 183000]);
		// The success deleted the backoff: a new object tries at once and waits 1 s after its failure.
		const again = host.get(Svc, { id: 1 }, context);
		await vi.advanceTimersByTimeAsync(1000);
		expect((await again).n.value).toBe(11);
		expect(times.slice(9)).toEqual([183000, 184000]);
	});

	it("share one attempt among concurrent gets", async () => {
		const { times, factory } = flaky(() => false);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const refs = await Promise.all([1, 2, 3].map(() => host.get(Svc, { id: 1 }, context)));
		expect([times, refs.map(({ n }) => n.value)]).toEqual([[0], [1, 1, 1]]);
	});

	it("never retry a broken failure; a new object after its end tries at once", async () => {
		const bug = vi.fn(() => {
			throw new Error("bug");
		});
		const { host } = await loaded((h) => {
			h.serve(Svc, bug);
			h.serve(Core, bug);
		});
		expect(await rejection(host.get(Svc, { id: 1 }, context))).toEqual({
			code: "unavailable",
			message: "app.svc(1): bug",
		});
		await vi.advanceTimersByTimeAsync(120_000);
		expect(bug).toHaveBeenCalledTimes(2);
		expect(await rejection(host.get(Core, {}, context))).toEqual({ code: "unavailable", message: "app.core: bug" });
		await expect(host.get(Svc, { id: 1 }, context)).rejects.toThrow("bug");
		expect(bug).toHaveBeenCalledTimes(3);
	});

	it("end a failed object with its last reference; its backoff entry expires on its own", async () => {
		const { times, factory } = flaky(() => true);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const first = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 500 }));
		await vi.advanceTimersByTimeAsync(500);
		expect(await first).toEqual({ code: "unavailable", message: "app.svc(1): offline" });
		await vi.advanceTimersByTimeAsync(4500);
		expect([times, vi.getTimerCount()]).toEqual([[0], 0]);
		// The entry expired: a new object tries at once and its window starts over at 1 s.
		const second = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 1500 }));
		await vi.advanceTimersByTimeAsync(1500);
		await second;
		expect(times).toEqual([0, 5000, 6000]);
	});

	it("make a get right after a failure wait for the scheduled retry", async () => {
		const { times, factory } = flaky((attempt) => attempt === 1);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const first = rejection(host.get(Svc, { id: 1 }, context, { readyTimeout: 500 }));
		await vi.advanceTimersByTimeAsync(500);
		await first;
		const second = host.get(Svc, { id: 1 }, context);
		await vi.advanceTimersByTimeAsync(499);
		expect(times).toEqual([0]);
		await vi.advanceTimersByTimeAsync(1);
		expect((await second).n.value).toBe(2);
		expect(times).toEqual([0, 1000]);
	});

	it("start a new instance only after the previous one closed", async () => {
		const closing = Promise.withResolvers<void>();
		const factory = vi.fn((_: { id: number }, self: Self) => {
			self.open(
				async () => null,
				() => closing.promise,
			);
			return { n: constant(factory.mock.calls.length) };
		});
		const { host } = await loaded((h) => h.serve(Svc, factory));
		(await host.get(Svc, { id: 1 }, context)).release();
		const again = host.get(Svc, { id: 1 }, context);
		await flushed();
		expect(factory).toHaveBeenCalledTimes(1);
		closing.resolve();
		expect((await again).n.value).toBe(2);
	});
});
