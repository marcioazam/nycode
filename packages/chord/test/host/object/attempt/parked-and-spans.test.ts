// Parked Attempts and activation spans.

import { spawnSync } from "node:child_process";
import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../../src/context/index.ts";
import { int, local, method, remote, str } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { allow, createHost, defineFacet, type Self } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { failLive, loaded, Server } from "../../../support/hosts.ts";
import { failures, fakeTimers, flushed } from "../../../support/observation.ts";
import { objects, Page } from "./attempt-test-support.ts";

describe("parked attempts (dependency model §3)", () => {
	fakeTimers();
	const View = local("app.view", { version: 1, params: {}, members: { n: int() } });
	const Missing = local("app.missing", { version: 1, params: {}, members: { n: int() } });
	/** A view with params: no host lifetime, so `load` does not wait for it. */
	const Viewer = local("app.viewer", { version: 1, params: { id: int() }, members: { n: int() } });

	it("run no timer while parked but the reports': no dependency deadline, no backoff, the factory run once", async () => {
		const factories = vi.fn();
		const { host, errors } = await loaded((h) =>
			h.serve(View, (_, self) => {
				factories();
				return { n: self.get(Missing, {}).n };
			}),
		);
		const view = host.hold(View, {}, context);
		await flushed();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(view.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: "waiting for app.missing: app.missing is not served here" } },
			retryAt: undefined,
		});
		// The unbound reference's report fired after 5 s, `parked_long`'s after readyTimeout, each once; nothing else runs.
		expect(vi.getTimerCount()).toBe(0);
		const unserved = expect.objectContaining({ message: "app.missing is not served here" });
		expect([factories.mock.calls.length, errors]).toEqual([
			1,
			[
				{ kind: "unbound_long", waitingFor: "app.missing", error: unserved, since: 0 },
				{ kind: "parked_long", object: "app.view", waitingFor: "app.missing", state: "failed", since: 0 },
			],
		]);
		view.release();
	});

	it("pause the readyTimeout deadline while parked: the own steps get the budget left", async () => {
		const Slow = local("app.slow", { version: 1, params: { id: int() }, members: { n: int() } });
		const { host, errors } = await loaded(
			(h) => {
				h.serve(Slow, (_, self) => {
					self.open(
						() => new Promise((resolve) => setTimeout(resolve, 5_000)),
						() => {},
					);
					return { n: constant(1) };
				});
				h.serve(Viewer, (_, self) => {
					const slow = self.get(Slow, { id: 1 });
					self.open(
						() => new Promise(() => {}),
						() => {},
					);
					return { n: slow.n };
				});
			},
			{ readyTimeout: 10_000 },
		);
		const view = host.hold(Viewer, { id: 1 }, context);
		// Parked 5 s on its dependency; then its own open hangs: it fails 10 s after the boundary, not 10 s after start.
		await vi.advanceTimersByTimeAsync(5_000 + 9_999);
		expect(failures(errors)).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(failures(errors)).toEqual(["app.viewer(1): transient"]);
		view.release();
	});

	it("go on past the dependency check: a dependency leaving live during the own steps changes nothing (R18)", async () => {
		const Dependency = local("app.dependency", { version: 1, params: {}, members: { n: int() } });
		const gate = Promise.withResolvers<void>();
		let dependencySelf: Self | undefined;
		const { host, errors } = await loaded((h) => {
			h.serve(Dependency, (_, self) => {
				dependencySelf = self;
				return { n: constant(1) };
			});
			h.serve(Viewer, (_, self) => {
				const dependency = self.get(Dependency, {});
				self.open(
					() => gate.promise,
					() => {},
				);
				return { n: dependency.n };
			});
		});
		const view = host.hold(Viewer, { id: 1 }, context);
		await flushed();
		// The view opens its own native; its dependency fails live meanwhile.
		failLive(objects, dependencySelf!, new ChordError({ code: "unavailable", message: "offline" }));
		await flushed();
		gate.resolve();
		await flushed();
		expect(view.state.value).toEqual({ kind: "live" });
		expect(failures(errors)).toEqual([]);
		view.release();
	});
});

describe("activation spans (slice 9)", () => {
	const Dep = local("app.dep", { version: 1, params: { id: int() }, members: { n: int() } });

	describe("a transient failure and its retry", () => {
		fakeTimers();

		it("is a root of the host's adapter, linked to its first trigger; a retry's links to the attempt before", async () => {
			const telemetry = new InMemoryTelemetryContext();
			let fail = true;
			const { host } = await loaded(
				(h) =>
					h.serve(Page, ({ id }, self) => {
						self.open(
							async () => {
								if (fail) throw new Error("flaky");
							},
							() => {},
						);
						return { label: constant(`p${id}`), slow: async () => null };
					}),
				{ telemetry },
			);
			await telemetry.startSpan({ name: "getter" }, async (span) => {
				const getting = host.get(Page, { id: 1 }, withTelemetry(span, context));
				await vi.advanceTimersByTimeAsync(0);
				fail = false;
				await vi.advanceTimersByTimeAsync(1_000);
				await getting;
			});
			const spans = telemetry.getSpans();
			const getter = spans.find(({ name }) => name === "getter")!;
			const [first, second] = spans.filter(({ name }) => name === "chord.activate");
			expect(first!.parentId).toBeNull();
			expect(first!.links.map(({ context: carrier }) => carrier)).toEqual([getter.context]);
			expect(first!.attributes).toMatchObject({
				type: "app.page",
				object: "app.page(1)",
				attempt: 1,
				outcome: "failed",
			});
			expect(first!.status).toMatchObject({ status: "error", error: { name: "activation_failed" } });
			expect(first!.events).toEqual([{ name: "chord.retry", attributes: { backoff: 1_000 } }]);
			expect(second!.links.map(({ context: carrier }) => carrier)).toEqual([first!.context]);
			expect(second!.attributes).toMatchObject({ attempt: 2, outcome: "live" });
			// The getter waited for the shared activation: it links to it.
			expect(getter.links.map(({ context: carrier }) => carrier)).toEqual([first!.context]);
		});
	});

	it("ends `parked` with the cause, records the park's duration, and resumes in a new span linked to it", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const opened = Promise.withResolvers<void>();
		const { host } = await loaded(
			(h) => {
				h.serve(Dep, (_, self) => {
					self.open(
						() => opened.promise,
						() => {},
					);
					return { n: constant(1) };
				});
				h.serve(Page, ({ id }, self) => ({
					label: self.derive([self.get(Dep, { id }).n], ([n]) => `${n}`),
					slow: async () => null,
				}));
			},
			{ telemetry },
		);
		const getting = host.get(Page, { id: 1 }, context);
		await flushed();
		opened.resolve();
		await getting;
		const pages = telemetry
			.getSpans()
			.filter(({ name, attributes }) => name === "chord.activate" && attributes.type === "app.page");
		expect(pages.map(({ attributes }) => [attributes.attempt, attributes.outcome])).toEqual([
			[1, "parked"],
			[1, "live"],
		]);
		expect(pages[0]!.events).toEqual([{ name: "chord.park", attributes: { cause: "loading" } }]);
		expect(pages[1]!.links.map(({ context: carrier }) => carrier)).toEqual([pages[0]!.context]);
		expect(telemetry.getMetrics().filter(({ name }) => name === "chord.park.duration")).toHaveLength(1);
	});

	it("records how a parked attempt ended in a short span linked to the parked one (review L4)", async () => {
		const telemetry = new InMemoryTelemetryContext();
		const { host } = await loaded(
			(h) => {
				h.serve(Dep, (_, self) => {
					self.open(
						() => new Promise(() => {}),
						() => {},
					);
					return { n: constant(1) };
				});
				h.serve(Page, ({ id }, self) => ({
					label: self.derive([self.get(Dep, { id }).n], ([n]) => `${n}`),
					slow: async () => null,
				}));
			},
			{ telemetry },
		);
		const page = host.hold(Page, { id: 1 }, context);
		await flushed();
		page.release();
		await flushed();
		const pages = telemetry
			.getSpans()
			.filter(({ name, attributes }) => name === "chord.activate" && attributes.type === "app.page");
		expect(pages.map(({ attributes, settled }) => [attributes.outcome, settled])).toEqual([
			["parked", true],
			["ended", true],
		]);
		expect(pages[1]!.links.map(({ context: carrier }) => carrier)).toEqual([pages[0]!.context]);
		await host.close(context);
	});

	it("starts nothing without an adapter that records", async () => {
		const { host } = await loaded((h) =>
			h.serve(Page, ({ id }) => ({ label: constant(`p${id}`), slow: async () => null })),
		);
		const ref = await host.get(Page, { id: 1 }, context);
		expect(ref.label.value).toBe("p1");
		const object = objects.at(-1)!.deref()!;
		expect(object.activationSpan).toBeUndefined();
	});
});

describe("the turns of an activation", () => {
	const Plain = local("turns.plain", { version: 1, params: { id: str() }, members: { name: str() } });
	const Roles = local("turns.roles", { version: 1, params: {}, members: { names: str() } });
	const Admitted = remote("turns.admitted", {
		version: 1,
		params: { id: str() },
		hostAddress: () => Server(),
		state: { name: str() },
		methods: { add: method(str(), str()) },
		ticks: { adder: { gives: ["add"] } },
	});

	/** The turns until what `start` returns resolves. */
	async function turnsOf(start: () => Promise<unknown>): Promise<number> {
		let turns = 0;
		let answered = -1;
		void start().then(() => {
			answered = turns;
		});
		for (let turn = 0; turn < 200 && answered < 0; turn++) {
			await null;
			turns++;
		}
		return answered;
	}

	it("are those before: a plain object live after 7, an admitted one after 14, the host closed after 51", async () => {
		const h = createHost({ address: Server(), principal: { kind: "server" }, onError: () => {} });
		const facet = defineFacet((host) => {
			host.serve(Plain, ({ id }) => ({ name: constant(id) }));
			host.serve(Roles, () => ({ names: constant("adder") }));
			host.serve(Admitted, ({ id }) => ({ name: constant(id), add: async (text: string) => text }), {
				admit: (_params, _principal, self) =>
					self.derive([self.get(Roles, {}).names], ([name]) => allow({ granted: [name as "adder"] })),
			});
		});
		await h.load([{ name: "@test/turns", facet }], context);
		const counts: number[] = [];
		for (let id = 0; id < 3; id++) {
			counts.push(await turnsOf(() => h.get(Plain, { id: `p${id}` }, context)));
			counts.push(await turnsOf(() => h.get(Admitted, { id: `a${id}` }, context)));
		}
		// The host's close with the six objects held: their attempts sealed, drained and closed.
		counts.push(await turnsOf(() => h.close(context)));
		// Measured on the base of the pass (every step an async function).
		expect(counts).toEqual([7, 14, 7, 14, 7, 14, 51]);
	});

	it("reject an activation whose own steps throw at the turn they did: before another rejection made later", () => {
		const run = spawnSync(
			process.execPath,
			["--conditions=source", "--experimental-strip-types", "test/host/fixtures/spawned/rejection-order.ts"],
			{ encoding: "utf8" },
		);
		const error = "TypeError: Cannot convert object to primitive value";
		expect(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null")).toEqual([
			`other ; ${error}`,
			`other ; ${error}`,
		]);
	});
});
