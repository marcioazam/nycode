// A ChordObject parked on its dependencies, and the cycle checks.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local } from "../../../../src/contracts/index.ts";
import type { Self } from "../../../../src/host/index.ts";
import { Attempt } from "../../../../src/host/object/attempt.ts";
import { constant } from "../../../../src/state/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { statesOf } from "../../../support/links.ts";
import { failures, fakeTimers, flushed, metered, rejection } from "../../../support/observation.ts";
import { Core, flaky, Svc } from "./object-test-support.ts";

describe("parked on dependencies (dependency model §3)", () => {
	fakeTimers();
	const View = local("app.view", { version: 1, params: { id: int() }, members: { n: int() } });

	/** A view over `Type`'s `n`, and the times of its attempts. */
	function view(Type: typeof Svc | typeof Core) {
		const times: number[] = [];
		const factory = ({ id }: { id: number }, self: Self) => {
			times.push(Date.now());
			return { n: Type === Core ? self.get(Core, {}).n : self.get(Svc, { id }).n };
		};
		return { times, factory };
	}

	it("parks a dependent of a failed dependency failed { waiting } naming it, with no timer; it goes on when the dependency is live", async () => {
		const core = flaky((attempt) => attempt === 1);
		const viewer = view(Core);
		const { host, errors } = await loaded((h) => {
			h.serve(Core, core.factory);
			h.serve(View, viewer.factory);
		});
		await vi.advanceTimersByTimeAsync(500);
		const held = host.hold(View, { id: 1 }, context);
		const got = host.get(View, { id: 1 }, context);
		await flushed();
		expect(held.state.value).toEqual({
			kind: "failed",
			cause: {
				kind: "waiting",
				error: expect.objectContaining({ message: "waiting for app.core: app.core: offline" }),
			},
			retryAt: undefined,
		});
		// A parked attempt is no failure of its own: nothing is reported for the view.
		expect(failures(errors)).toEqual(["app.core: transient"]);
		// The core's own backoff retries it at 1 s; the view goes on then, its factory not run again.
		await vi.advanceTimersByTimeAsync(500);
		expect((await got).n.value).toBe(2);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(viewer.times).toEqual([500]);
		held.release();
	});

	it("keeps its references while parked; a getter rejects with the waiting cause at its deadline; releasing ends the wait", async () => {
		const svc = flaky(() => true);
		const viewer = view(Svc);
		const { host } = await loaded((h) => {
			h.serve(Svc, svc.factory);
			h.serve(View, viewer.factory);
		});
		const got = rejection(host.get(View, { id: 1 }, context, { readyTimeout: 1500 }));
		await vi.advanceTimersByTimeAsync(1500);
		expect(await got).toEqual({
			code: "unavailable",
			message: "waiting for app.svc(1): app.svc(1): offline",
		});
		await vi.advanceTimersByTimeAsync(10_000);
		// Held by the parked view, the dependency was retried at 1 s; released with it at 1.5 s, it is not any more.
		expect(svc.times).toEqual([0, 1000]);
		expect(viewer.times).toEqual([0]);
	});

	it("shows every change of a dependency: loading, failed, a new cause, loading again, live", async () => {
		let cores = 0;
		const viewer = view(Core);
		const { host } = await loaded((h) => {
			h.serve(Core, (_, self) => {
				const attempt = ++cores;
				self.open(
					async () => {
						if (attempt < 3) throw new Error(`offline ${attempt}`);
					},
					() => {},
				);
				return { n: constant(attempt) };
			});
			h.serve(View, viewer.factory);
		});
		const held = host.hold(View, { id: 1 }, context);
		await flushed();
		expect(held.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: "waiting for app.core: app.core: offline 1" } },
		});
		const states = statesOf(await held.state.watch(context));
		await vi.advanceTimersByTimeAsync(10_000);
		// The core's retries at 1 s and 3 s: each attempt shows as loading, each failure as a new cause.
		expect(states).toEqual(["loading", "failed: waiting for app.core: app.core: offline 2", "loading", "live"]);
		expect(viewer.times).toEqual([0]);
		held.release();
	});

	it("passes a retry on to its broken dependency, once through a diamond", async () => {
		const Top = local("app.top", { version: 1, params: {}, members: { n: int() } });
		const Left = local("app.left", { version: 1, params: { id: int() }, members: { n: int() } });
		let cores = 0;
		const { host } = await loaded((h) => {
			h.serve(Core, () => {
				if (++cores === 1) throw new Error("bug");
				return { n: constant(cores) };
			});
			h.serve(Left, (_, self) => ({ n: self.get(Core, {}).n }));
			h.serve(Top, (_, self) => {
				const a = self.get(Left, { id: 1 }).n;
				const b = self.get(Left, { id: 2 }).n;
				return { n: self.derive([a, b], ([x, y]) => x + y) };
			});
		});
		const top = host.hold(Top, {}, context);
		await flushed();
		expect(top.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: "waiting for app.left(1): app.core: bug" } },
		});
		await vi.advanceTimersByTimeAsync(60_000);
		// A broken dependency is not retried by any timer.
		expect(cores).toBe(1);
		top.retry();
		await flushed();
		expect(cores).toBe(2);
		expect(top.state.value).toEqual({ kind: "live" });
		expect(top.n.value).toBe(4);
		top.release();
	});

	it("walks a diamond on one host once: a shared parked dependency passes a retry on once (audit A5)", async () => {
		const Top = local("app.top", { version: 1, params: {}, members: { n: int() } });
		const Left = local("app.left", { version: 1, params: { id: int() }, members: { n: int() } });
		const Mid = local("app.mid", { version: 1, params: {}, members: { n: int() } });
		let cores = 0;
		const { host } = await loaded((h) => {
			h.serve(Core, () => {
				if (++cores === 1) throw new Error("bug");
				return { n: constant(cores) };
			});
			h.serve(Mid, (_, self) => ({ n: self.get(Core, {}).n }));
			h.serve(Left, (_, self) => ({ n: self.get(Mid, {}).n }));
			h.serve(Top, (_, self) => {
				const a = self.get(Left, { id: 1 }).n;
				const b = self.get(Left, { id: 2 }).n;
				return { n: self.derive([a, b], ([x, y]) => x + y) };
			});
		});
		const top = host.hold(Top, {}, context);
		await flushed();
		const passed = vi.spyOn(Attempt.prototype, "retryDependencies");
		try {
			top.retry();
			// Top, both lefts, and the shared mid once (its second visit through the other left is ignored).
			expect(passed).toHaveBeenCalledTimes(4);
		} finally {
			passed.mockRestore();
		}
		await flushed();
		expect([cores, top.n.value]).toEqual([2, 4]);
		top.release();
	});

	it("fails every object of a cycle broken; none is retried", async () => {
		const Ping = local("app.ping", { version: 1, params: {}, members: { n: int() } });
		const Pong = local("app.pong", { version: 1, params: {}, members: { n: int() } });
		const factories = { ping: vi.fn(), pong: vi.fn() };
		const { host, errors } = await loaded((h) => {
			h.serve(Ping, (_, self) => {
				factories.ping();
				return { n: self.get(Pong, {}).n };
			});
			h.serve(Pong, (_, self) => {
				factories.pong();
				return { n: self.get(Ping, {}).n };
			});
		});
		expect(failures(errors).sort()).toEqual(["app.ping: broken", "app.pong: broken"]);
		await vi.advanceTimersByTimeAsync(120_000);
		expect([factories.ping.mock.calls.length, factories.pong.mock.calls.length]).toEqual([1, 1]);
		expect(await rejection(host.get(Pong, {}, context))).toEqual({
			code: "invalid",
			reason: "cycle",
			message: "dependency cycle: app.ping → app.pong → app.ping",
		});
	});
});

describe("cycle checks", () => {
	it("stay linear on shared dependencies (a layered graph, every object depending on the whole next layer)", async () => {
		const Layer = local("app.layer", {
			version: 1,
			params: { layer: int(), index: int() },
			members: { depth: int() },
		});
		const layers = 28;
		const { host } = await loaded((h) =>
			h.serve(Layer, ({ layer }, self) => {
				if (layer === layers) return { depth: constant(0) };
				const next = [0, 1].map((index) => self.get(Layer, { layer: layer + 1, index }).depth);
				return { depth: self.derive(next, ([a]) => (a as number) + 1) };
			}),
		);
		const telemetry = await metered();
		const top = await host.get(Layer, { layer: 0, index: 0 }, telemetry.context);
		expect(top.depth.value).toBe(layers);
		// 55 objects, 2 waits each: a search per wait visits at most every object once (an exponential one 2^28 chains).
		expect(telemetry.counts()["chord.cycle.visits"]).toBeLessThanOrEqual(2 * 55 * 55);
	});
});
