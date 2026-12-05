// `self.follow` over a changing source and its registry: no usable value, settling in the turn the source changed,
// the old observation, the first wait, a provider removed and served again, the first attachment's calls, an idle
// value withdrawn, reads with no provider; split from `follow.test.ts` for the 800-line limit.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { ChordHost } from "../../../../src/host/host.ts";
import { createHost, defineFacet, type FollowAttach } from "../../../../src/host/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { changesOf, delivered } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import {
	type Count,
	Follower,
	follower,
	Giver,
	overRuntimes,
	Runtime,
	Runtimes,
	replaced,
	View,
} from "./follow-fixtures.ts";

/**
 * A registry that fails without a last good value once its one contributor leaves (its decision 5): the giver's own
 * follow fails it (`failGiver`); with `pause`, the follower's native waits for it before its follow attaches.
 */
async function failingRegistry(pause?: Promise<void>, options: { readyTimeout?: number } = {}) {
	const a = new Runtime(1);
	const started = Promise.withResolvers<void>();
	let failGiver = () => {};
	const { host, errors } = await loaded((h) => {
		h.serve(Runtimes, {
			compose: (table) => {
				if (!table.length) throw new Error("giver gone");
				return table[0]!.value;
			},
		});
		h.serve(Giver, (_, self) => {
			self.contribute(Runtimes, a);
			self.follow(async (observer) => {
				failGiver = () => observer.end({ kind: "failed", error: new Error("giver failed") });
				return { value: 1, detach() {} };
			});
			return {};
		});
		h.serve(Follower, (_, self) => {
			const registry = self.registry(Runtimes);
			if (pause)
				self.open(
					async () => {
						started.resolve();
						await pause;
						return 0;
					},
					async () => {},
				);
			const view = self.follow(registry, (runtime, observer, ctx) => runtime.attach(observer, ctx));
			return { a: view };
		});
	}, options);
	return { host, errors, a, failGiver: () => failGiver(), started: started.promise };
}

// Astra, round 2 of this change (M2): `over` failing with no last good value threw from Chord's observer and leaked.
describe("over a changing source: a registry with no usable value", () => {
	it("a failed registry with no last good value detaches the unavailable runtime; its calls cannot throw", async () => {
		const { host, a, failGiver } = await failingRegistry();
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const registry = await host.registry(Runtimes, context);
			failGiver();
			await delivered();
			expect(() => registry.value).toThrow("giver gone");
			expect(() => a.set(9)).not.toThrow();
			expect([a.observers.size, ref.a.value]).toEqual([0, { n: 1 }]);
		} finally {
			await host.close(context);
		}
	});

	it("a registry that loses its value between the dependency check and first attach keeps no ended follow", async () => {
		const gate = Promise.withResolvers<void>();
		const { host, failGiver, started } = await failingRegistry(gate.promise);
		const source = (host as unknown as ChordHost).registryRecord(Runtimes.name).value(Runtimes.version);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await started;
			failGiver();
			await delivered();
			gate.resolve();
			await delivered();
			// No usable value is waited for under the activation's deadline, as `undefined` is.
			expect(ref.state.value.kind).toBe("loading");
			await ref.release();
			await delivered();
			expect([source.dependents.size, source.watched]).toEqual([0, false]);
		} finally {
			gate.resolve();
			await host.close(context);
		}
	});

	it("attaches again once the registry has a usable value", async () => {
		const { host, a, failGiver } = await failingRegistry();
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const calls = changesOf(await ref.a.watch(context));
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			failGiver();
			await vi.advanceTimersByTimeAsync(0);
			expect(a.observers.size).toBe(0);
			// The giver's object retries after its backoff and contributes the runtime again.
			await vi.advanceTimersByTimeAsync(1_000);
			vi.useRealTimers();
			await delivered();
			a.set(5);
			await delivered();
			expect([a.observers.size, ref.a.value, calls]).toEqual([
				1,
				{ n: 5 },
				[replaced(1), { kind: "value", value: { n: 5 }, ops: [["s", ["n"], 5]], retired: false }],
			]);
		} finally {
			vi.useRealTimers();
			await host.close(context);
		}
	});
});

// Astra, round 3 of this change (M1): an attachment settling in the turn its source changed, before the reconciliation.
describe("over a changing source: settling in the turn its source changed", () => {
	it.each([
		"resolve",
		"reject",
	])("a superseded %s cannot finish the activation while the actual current source is still attaching", async (outcome) => {
		const first = Promise.withResolvers<{ value: Count; detach(): void }>(),
			second = Promise.withResolvers<{ value: Count; detach(): void }>();
		let give = (_n: number) => {},
			starts = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable(1);
				give = (n) => s.set(n);
				return {
					a: self.follow(s, (n) => {
						starts++;
						return n === 1 ? first.promise : second.promise;
					}),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await delivered();
			expect(starts).toBe(1);
			// A's promise queues Chord's await reaction; the source has changed before that reaction runs.
			if (outcome === "resolve") first.resolve({ value: { n: 1 }, detach() {} });
			else first.reject(new Error("A closed"));
			give(2);
			await delivered();
			const whilePending = [ref.state.value.kind, errors.map((e) => e.kind)];
			second.resolve({ value: { n: 2 }, detach() {} });
			await delivered();
			expect(whilePending).toEqual(["loading", []]);
			expect([ref.state.value.kind, ref.a.value]).toEqual(["live", { n: 2 }]);
		} finally {
			await host.close(context);
		}
	});

	it.each([
		"resolve",
		"reject",
	])("a superseded live re-attach's %s cannot publish or report after its withdrawal", async (outcome) => {
		const b = Promise.withResolvers<{ value: Count; detach(): void }>();
		let give = (_n: number | undefined) => {},
			starts = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable<number | undefined>(1);
				give = (n) => s.set(n);
				return {
					a: self.follow(s, (n) => {
						starts++;
						return n === 2 ? b.promise : Promise.resolve({ value: { n }, detach() {} });
					}),
				};
			}),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const calls = changesOf(await ref.a.watch(context));
			give(2);
			await delivered();
			expect(starts).toBe(2);
			if (outcome === "resolve") b.resolve({ value: { n: 2 }, detach() {} });
			else b.reject(new Error("withdrawn B"));
			give(undefined);
			await delivered();
			expect([calls, errors.map((e) => e.kind)]).toEqual([[], []]);
			expect(ref.a.value).toEqual({ n: 1 });
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 3 of this change (M3, S1): the old observation is detached before the next attaches, and one its
// runtime ended stays ended until another value.
describe("over a changing source: the old observation", () => {
	it("releases a settled observation before its replacement needs the observation slot", async () => {
		let occupied = false,
			give = (_n: number) => {};
		const log: string[] = [];
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable(1);
				give = (n) => s.set(n);
				return {
					a: self.follow(s, async (n) => {
						log.push(`attach ${n}`);
						if (occupied) throw new Error("observation still in use");
						occupied = true;
						return {
							value: { n },
							detach() {
								occupied = false;
								log.push(`detach ${n}`);
							},
						};
					}),
				};
			}),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const calls = changesOf(await ref.a.watch(context));
			give(2);
			await delivered();
			expect([log, errors.map((e) => e.kind), calls]).toEqual([
				["attach 1", "detach 1", "attach 2"],
				[],
				[replaced(2)],
			]);
		} finally {
			await host.close(context);
		}
	});

	it("a registry recomposing to the same value does not restart an ended observation", async () => {
		const a = new Runtime(1);
		let poke = () => {};
		const { host } = await loaded((h) => {
			h.serve(Runtimes, { compose: () => a });
			h.serve(Giver, (_, self) => {
				const other = self.writable(a);
				self.contribute(Runtimes, other);
				poke = () => other.set(new Runtime(2));
				return {};
			});
			h.serve(Follower, (_, self) => ({
				a: self.follow(self.registry(Runtimes), (r, observer, ctx) => r.attach(observer, ctx)),
			}));
		});
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const calls = changesOf(await ref.a.watch(context));
			a.end({ kind: "ended" });
			await delivered();
			poke();
			await delivered();
			expect([a.attachments, a.observers.size, calls]).toEqual([1, 0, []]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 3 of this change: the first wait for a registry with no usable value is bounded by the deadline (the
// decided expectation), its error naming the registry (Opus, round 3).
describe("over a changing source: the first wait under the deadline", () => {
	it("an unusable registry does not extend the attempt's deadline or leave a dependent afterwards", async () => {
		const gate = Promise.withResolvers<void>();
		const { host, errors, failGiver, started } = await failingRegistry(gate.promise, { readyTimeout: 200 });
		const source = (host as unknown as ChordHost).registryRecord(Runtimes.name).value(Runtimes.version);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await started;
			failGiver();
			await vi.advanceTimersByTimeAsync(0);
			gate.resolve();
			await vi.advanceTimersByTimeAsync(199);
			expect([ref.state.value.kind, source.dependents.size]).toEqual(["loading", 1]);
			await vi.advanceTimersByTimeAsync(1);
			expect([ref.state.value.kind, source.dependents.size]).toEqual(["failed", 0]);
			expect(errors.find((error) => error.kind === "activation_failed")).toMatchObject({
				failure: {
					error: {
						message:
							"app.follower(1): did not become live within 200 ms (waiting for a value of registry app.runtimes)",
					},
				},
			});
		} finally {
			gate.resolve();
			vi.useRealTimers();
			await host.close(context);
		}
	});

	it("waits for a newly usable value under the same attempt, without an activation failure", async () => {
		const gate = Promise.withResolvers<void>();
		const { host, failGiver, started, a } = await failingRegistry(gate.promise);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await started;
			failGiver();
			await delivered();
			gate.resolve();
			await delivered();
			expect([ref.state.value.kind, a.attachments]).toEqual(["loading", 0]);
			const giver = host.hold(Giver, {}, context);
			giver.retry();
			await waitLive(ref);
			expect([ref.a.value, a.attachments]).toEqual([{ n: 1 }, 1]);
		} finally {
			gate.resolve();
			await host.close(context);
		}
	});
});

// Astra, round 3 of this change (M2): a registry whose provider was removed and served again woke no follower.
describe("over a changing source: its registry provider removed and served again", () => {
	it("a live follower resumes when a removed registry provider is installed again", async () => {
		const a = new Runtime(1),
			b = new Runtime(2);
		const consumer = { name: "@test/consumer", facet: follower() };
		const provider = (runtime: Runtime) => ({
			name: "@test/provider",
			facet: defineFacet((h) => h.serve(Runtimes, { compose: () => runtime })),
		});
		const host = createHost({ onError() {} });
		try {
			await host.load([provider(a), consumer], context);
			const ref = await host.get(Follower, { id: "1" }, context);
			const registry = await host.registry(Runtimes, context);
			const calls = changesOf(await ref.a.watch(context));
			await host.reload([consumer], context);
			await delivered();
			expect(() => registry.value).toThrow("no plugin serves");
			expect(ref.a.value).toEqual({ n: 1 });
			await host.reload([provider(b), consumer], context);
			await delivered();
			expect(registry.value).toBe(b);
			expect([ref.state.value.kind, ref.a.value, a.observers.size, b.observers.size, calls]).toEqual([
				"live",
				{ n: 2 },
				0,
				1,
				[replaced(2)],
			]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 4 of this change (M1-M3): the first attachment folds its calls until it settles (the last decides, a
// cancelled attach crashes nothing), and a detach that ends the attempt starts no successor.
describe("over a changing source: the first attachment's calls and the attempt's seal", () => {
	it("a synchronous failed call from an attach that honors cancellation cannot terminate the host", () => {
		const entry = fileURLToPath(new URL("../../fixtures/spawned/follow-cancelled-attach.ts", import.meta.url));
		const child = spawnSync(process.execPath, ["--conditions=source", "--unhandled-rejections=strict", entry], {
			encoding: "utf8",
		});
		expect(child.status, child.stderr).toBe(0);
		expect(child.stdout).toContain("observed state and error reports: failed");
	});
	it.each([
		"plain",
		"over",
	])("a %s attach whose early failure recovers before resolution activates from the final good value", async (form) => {
		const { host, errors } = await loaded((h) =>
			h.serve(View, (_, self) => {
				const attach: FollowAttach<Count> = async (observer, ctx) => {
					observer.advance({ kind: "failed", error: new Error("brief failure") }, ctx);
					observer.advance({ kind: "value", value: { n: 8 }, ops: [["r", { n: 8 }]], retired: false }, ctx);
					return { value: { n: 7 }, detach() {} };
				};
				const a =
					form === "plain"
						? self.follow(attach)
						: self.follow(self.writable(0), (_, obs, ctx) => attach(obs, ctx));
				return { a, sum: self.derive([a], ([x]) => x.n) };
			}),
		);
		try {
			const ref = host.hold(View, {}, context);
			await delivered();
			expect([ref.state.value.kind, errors.map((e) => e.kind)]).toEqual(["live", []]);
			expect([ref.a.value, ref.sum.value]).toEqual([{ n: 8 }, 8]);
		} finally {
			await host.close(context);
		}
	});

	it.each([
		"plain",
		"over",
	])("a %s attach ending with a failed call fails activation transient without a derive", async (form) => {
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const attach: FollowAttach<Count> = async (observer, ctx) => {
					observer.advance({ kind: "failed", error: new Error("failed before return") }, ctx);
					return { value: { n: 7 }, detach() {} };
				};
				return {
					a:
						form === "plain"
							? self.follow(attach)
							: self.follow(self.writable(1), (_, obs, ctx) => attach(obs, ctx)),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await delivered();
			expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "transient" } });
			expect(errors).toMatchObject([{ kind: "activation_failed", failure: { kind: "transient" } }]);
		} finally {
			await host.close(context);
		}
	});

	it("a settled observation's detach can release the last holder without starting the successor on an aborted attempt", async () => {
		let release = () => {},
			replace = () => {};
		const calls: [number, boolean][] = [];
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable(1);
				replace = () => s.set(2);
				return {
					a: self.follow(s, async (n, _, ctx) => {
						calls.push([n, ctx.abortSignal!.aborted]);
						return {
							value: { n },
							detach() {
								if (n === 1) release();
							},
						};
					}),
				};
			}),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			release = () => ref.release();
			replace();
			await delivered();
			expect([calls, errors]).toEqual([[[1, false]], []]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 4 of this change (S2): an ended or failed value withdrawn and given again in the next batch.
describe("over a changing source: an idle value withdrawn and given again", () => {
	it.each([
		"ended",
		"failed",
	])("a %s address withdrawn in one batch and given again in the next is observed without waiting for another input", async (end) => {
		const a = new Runtime(1);
		const { host, hold, give } = await overRuntimes(a);
		try {
			const ref = hold();
			await waitLive(ref);
			const registry = await host.registry(Runtimes, context);
			const frames: string[] = [];
			const observed = registry.observe(
				{
					advance(call) {
						if (call.kind === "value") frames.push(call.value === undefined ? "absent" : "present");
					},
					end() {},
				},
				context,
			);
			a.end(end === "ended" ? { kind: "ended" } : { kind: "failed", error: new Error("was unavailable") });
			await delivered();
			// Separate commits, not A/undefined/A *inside one commit*; native readers see both.
			give(undefined);
			give(a);
			await delivered();
			a.set(3);
			await delivered();
			observed.detach();
			expect([frames, a.attachments, a.observers.size]).toEqual([["absent", "present"], 2, 1]);
			expect(ref.a.value).toEqual({ n: 3 });
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 4 of this change: contributions changed while no provider served the registry, read meanwhile.
describe("over a changing source: reads while its registry has no provider", () => {
	it("a contribution changed between unserved reads is the one the restored provider composes, then later contributions still wake it", async () => {
		const a = new Runtime(1),
			b = new Runtime(2),
			c = new Runtime(3),
			d = new Runtime(4);
		let give = (_v: Runtime) => {};
		const consumer = { name: "@test/consumer", facet: follower() };
		const giver = {
			name: "@test/giver",
			facet: defineFacet((h) =>
				h.serve(Giver, (_, self) => {
					const v = self.writable(a);
					self.contribute(Runtimes, v);
					give = (r) => v.set(r);
					return {};
				}),
			),
		};
		const provider = {
			name: "@test/provider",
			facet: defineFacet((h) => h.serve(Runtimes, { compose: (t) => t[0]?.value })),
		};
		const host = createHost({ onError() {} });
		try {
			await host.load([provider, giver, consumer], context);
			const ref = await host.get(Follower, { id: "1" }, context);
			const registry = await host.registry(Runtimes, context);
			const calls = changesOf(await ref.a.watch(context));
			await host.reload([giver, consumer], context);
			await delivered();
			expect(() => registry.value).toThrow("no plugin serves");
			give(b);
			expect(() => registry.value).toThrow("no plugin serves");
			give(c);
			expect(() => registry.value).toThrow("no plugin serves");
			await host.reload([giver, consumer, provider], context);
			await delivered();
			expect(registry.value).toBe(c);
			give(d);
			await delivered();
			expect([registry.value === d, ref.a.value, calls, b.attachments]).toEqual([
				true,
				{ n: 4 },
				[replaced(3), replaced(4)],
				0,
			]);
		} finally {
			await host.close(context);
		}
	});
});
