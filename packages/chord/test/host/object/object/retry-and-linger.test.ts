// ref.retry() and lingering ChordObjects.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, method, obj } from "../../../../src/contracts/index.ts";
import { broken } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import type { Self } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { expectCollected, fakeTimers, flushed } from "../../../support/observation.ts";
import { flaky, Svc } from "./object-test-support.ts";

describe("ref.retry()", () => {
	fakeTimers();

	it("skips a transient failure's backoff window: an attempt now", async () => {
		const { times, factory } = flaky((attempt) => attempt === 1);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const svc = host.hold(Svc, { id: 1 }, context);
		await flushed();
		expect(svc.state.value.kind).toBe("failed");
		vi.advanceTimersByTime(200);
		svc.retry();
		await flushed();
		expect([times, svc.state.value, svc.n.value]).toEqual([[0, 200], { kind: "live" }, 2]);
	});

	it("starts an object waiting for its identity's backoff window at once", async () => {
		const { times, factory } = flaky((attempt) => attempt === 1);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const first = host.hold(Svc, { id: 1 }, context);
		await flushed();
		// The failed object ends with its reference; its identity's window (1 s) still runs.
		first.release();
		vi.advanceTimersByTime(100);
		const second = host.hold(Svc, { id: 1 }, context);
		await flushed();
		expect([times, second.state.value]).toEqual([[0], { kind: "loading" }]);
		second.retry();
		await flushed();
		expect([times, second.state.value]).toEqual([[0, 100], { kind: "live" }]);
	});

	it("is ignored while an attempt runs and once live (race 11)", async () => {
		const gate = Promise.withResolvers<void>();
		const { times, factory } = flaky((attempt) => attempt === 1, gate.promise);
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const svc = host.hold(Svc, { id: 1 }, context);
		await flushed();
		svc.retry();
		svc.retry();
		await flushed();
		expect(times).toEqual([0, 0]);
		gate.resolve();
		await flushed();
		svc.retry();
		await vi.advanceTimersByTimeAsync(5_000);
		expect([times, svc.state.value]).toEqual([[0, 0], { kind: "live" }]);
	});

	it("renews a broken object for every reference (race 13)", async () => {
		let fixed = false;
		const factory = vi.fn((_: { id: number }, self: Self) => {
			self.open(
				async () => {
					if (!fixed) throw broken(new Error("no configuration"));
				},
				() => {},
			);
			return { n: constant(1) };
		});
		const { host } = await loaded((h) => h.serve(Svc, factory));
		const one = host.hold(Svc, { id: 1 }, context);
		const two = host.hold(Svc, { id: 1 }, context);
		await vi.advanceTimersByTimeAsync(120_000);
		expect([one.state.value.kind, two.state.value.kind, factory.mock.calls.length]).toEqual(["failed", "failed", 1]);
		fixed = true;
		one.retry();
		expect(two.state.value).toEqual({ kind: "loading" });
		await flushed();
		expect([one.state.value, two.state.value]).toEqual([{ kind: "live" }, { kind: "live" }]);
	});
});

describe("linger", () => {
	fakeTimers();
	const Tally = local("app.tally", { version: 1, params: { id: int() }, members: { n: int(), bump: method() } });
	const N = defineDocument("n", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: 0 }) });

	/** Serves `Tally` with `linger`: a document, a derive that fails at 2, a native whose closes `closes` records. */
	async function tallies(linger: number, open: () => Promise<void> = async () => {}) {
		const closes: string[] = [];
		const factory = vi.fn(({ id }: { id: number }, self: Self) => {
			const doc = self.document(N);
			self.open(open, (_, reason) => void closes.push(`${id} ${reason.kind}`));
			return {
				n: self.derive([doc], ([{ n }]) => {
					if (n === 2) throw new Error("two");
					return n;
				}),
				bump: async (ctx: Context) => {
					await doc.change((draft) => {
						draft.n++;
					}, ctx);
					return null;
				},
			};
		});
		const { host } = await loaded((h) => h.serve(Tally, factory, { linger }));
		return { host, factory, closes };
	}

	it("keeps a live object live for linger after its last release: a get within it reuses it, with its documents", async () => {
		const { host, factory, closes } = await tallies(500);
		const first = await host.get(Tally, { id: 1 }, context);
		await first.bump(context);
		first.release();
		await vi.advanceTimersByTimeAsync(499);
		const second = await host.get(Tally, { id: 1 }, context);
		expect([second.n.value, factory.mock.calls.length, closes]).toEqual([1, 1, []]);
		second.release();
		await vi.advanceTimersByTimeAsync(500);
		expect(closes).toEqual(["1 end"]);
		expect((await host.get(Tally, { id: 1 }, context)).n.value).toBe(0);
		expect(factory).toHaveBeenCalledTimes(2);
	});

	it("a reuse cancels the expiry: the holder count decides, a later release starts a new window (race 8)", async () => {
		const { host, closes } = await tallies(500);
		(await host.get(Tally, { id: 1 }, context)).release();
		await vi.advanceTimersByTimeAsync(499);
		const held = await host.get(Tally, { id: 1 }, context);
		await vi.advanceTimersByTimeAsync(5_000);
		held.release();
		await vi.advanceTimersByTimeAsync(499);
		expect(closes).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(closes).toEqual(["1 end"]);
	});

	it("only a live object lingers: an activating or failed one ends with its last reference (race 9)", async () => {
		const gate = Promise.withResolvers<void>();
		const activating = await tallies(500, () => gate.promise);
		const opening = activating.host.hold(Tally, { id: 1 }, context);
		await flushed();
		opening.release();
		gate.resolve();
		await flushed();
		// Its open's late value was closed at once.
		expect(activating.closes).toEqual(["1 end"]);
		const failing = await tallies(500, async () => {
			throw broken(new Error("no configuration"));
		});
		const failed = failing.host.hold(Tally, { id: 1 }, context);
		await flushed();
		failed.release();
		failing.host.hold(Tally, { id: 1 }, context);
		await flushed();
		expect(failing.factory).toHaveBeenCalledTimes(2);
	});

	it("a failed state member does not end a lingering object", async () => {
		const { host, factory, closes } = await tallies(500);
		const tally = await host.get(Tally, { id: 1 }, context);
		await tally.bump(context);
		await tally.bump(context);
		expect(() => tally.n.value).toThrow("two");
		tally.release();
		await vi.advanceTimersByTimeAsync(400);
		await host.get(Tally, { id: 1 }, context);
		expect([factory.mock.calls.length, closes]).toEqual([1, []]);
	});

	it("host.close ends a lingering object at once", async () => {
		const { host, closes } = await tallies(60_000);
		(await host.get(Tally, { id: 1 }, context)).release();
		await host.close(context);
		expect([closes, vi.getTimerCount()]).toEqual([["1 close"], 0]);
	});

	it("a lingering object is collected after its expiry", async () => {
		const refs: WeakRef<object>[] = [];
		const { host } = await loaded((h) =>
			h.serve(
				Svc,
				({ id }, self) => {
					refs.push(new WeakRef(self));
					return { n: constant(id) };
				},
				{ linger: 100 },
			),
		);
		(await host.get(Svc, { id: 1 }, context)).release();
		await vi.advanceTimersByTimeAsync(100);
		vi.useRealTimers();
		await expectCollected(...refs);
	});
});
