// `self.follow` over a changing source: a registry version served again, the first runtime's settlement, idle values
// and their registry, a failed first attachment's cleanup, a source's batch and a throwing detach; split from
// `follow.test.ts` for the 800-line limit.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { ChordHost } from "../../../../src/host/host.ts";
import { createHost, defineFacet, type FollowAttach, type FollowObserver } from "../../../../src/host/index.ts";
import { defineRegistry } from "../../../../src/registries/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { changesOf, delivered, expectCollected } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import {
	type Count,
	Follower,
	follower,
	Giver,
	Giver2,
	overRuntimes,
	Runtime,
	Runtimes,
	replaced,
} from "./follow-fixtures.ts";

// Astra, round 4 of this change (S1): the reader's registry version not served, then served again.
describe("over a changing source: its registry version served again", () => {
	it("a table change while this reader's version is not served cannot hide its compatible provider returning", async () => {
		const a = new Runtime(1),
			b = new Runtime(2);
		const V2 = defineRegistry<Runtime | undefined, Runtime | undefined>(Runtimes.name, { version: 2 });
		let give = (_r: Runtime) => {};
		const consumer = { name: "@test/consumer", facet: follower() };
		const giver = {
			name: "@test/giver",
			facet: defineFacet((h) =>
				h.serve(Giver, (_, self) => {
					const v = self.writable(a);
					give = (r) => v.set(r);
					self.contribute(Runtimes, v);
					return {};
				}),
			),
		};
		const v1 = {
			name: "@test/provider",
			facet: defineFacet((h) => h.serve(Runtimes, { compose: (t) => t[0]?.value })),
		};
		const v2 = { name: "@test/provider", facet: defineFacet((h) => h.serve(V2, { compose: () => undefined })) };
		const host = createHost({ onError() {} });
		try {
			await host.load([giver, consumer, v1], context);
			const ref = await host.get(Follower, { id: "1" }, context);
			const registry = await host.registry(Runtimes, context);
			const calls = changesOf(await ref.a.watch(context));
			await host.reload([giver, consumer, v2], context);
			await delivered();
			expect(() => registry.value).toThrow("version 1 is not served");
			expect(a.observers.size).toBe(0);
			give(b);
			await delivered();
			expect(() => registry.value).toThrow("version 1 is not served");
			await host.reload([giver, consumer, v1], context);
			await delivered();
			expect(registry.value).toBe(b);
			expect([ref.a.value, b.observers.size, calls]).toEqual([{ n: 2 }, 1, [replaced(2)]]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 5 of this change (M1, S3): the first attachment's failure is decided where the runtime's attachment
// settles, in both forms; before it only the last call is kept.
describe("over a changing source: the first runtime's settlement", () => {
	it.each([
		"plain",
		"over",
	])("%s: a failure last at settlement is not healed by a value on the following microtask", async (form) => {
		const ready = Promise.withResolvers<void>();
		const attached = Promise.withResolvers<{ value: Count; detach(): void }>();
		let send: FollowObserver<unknown> | undefined;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const attach: FollowAttach<Count> = (observer) => {
					send = observer;
					ready.resolve();
					return attached.promise;
				};
				return {
					a: form === "plain" ? self.follow(attach) : self.follow(self.writable(1), (_, o, c) => attach(o, c)),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await ready.promise;
			send!.advance({ kind: "failed", error: new Error("failed before settlement") }, context);
			attached.resolve({ value: { n: 7 }, detach() {} });
			// In either form Chord's reaction to the plugin's promise was enqueued first.
			queueMicrotask(() =>
				send!.advance({ kind: "value", value: { n: 8 }, ops: [["r", { n: 8 }]], retired: false }, context),
			);
			await delivered();
			expect([ref.state.value, errors]).toMatchObject([
				{ kind: "failed", cause: { kind: "transient" } },
				[{ kind: "activation_failed" }],
			]);
		} finally {
			await host.close(context);
		}
	});
	it.each([
		"plain",
		"over",
	])("%s: a failed call after its successful settlement cannot be healed while the object is still activating", async (form) => {
		const ready = Promise.withResolvers<void>();
		const attached = Promise.withResolvers<{ value: Count; detach(): void }>();
		let send: FollowObserver<unknown> | undefined;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const attach: FollowAttach<Count> = (observer) => {
					send = observer;
					ready.resolve();
					return attached.promise;
				};
				return {
					a: form === "plain" ? self.follow(attach) : self.follow(self.writable(1), (_, o, c) => attach(o, c)),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await ready.promise;
			attached.resolve({ value: { n: 7 }, detach() {} });
			queueMicrotask(() => {
				send!.advance({ kind: "failed", error: new Error("failure after settlement") }, context);
				send!.advance({ kind: "value", value: { n: 8 }, ops: [["r", { n: 8 }]], retired: false }, context);
			});
			await delivered();
			expect([ref.state.value, errors]).toMatchObject([
				{ kind: "failed", cause: { kind: "transient" } },
				[{ kind: "activation_failed" }],
			]);
		} finally {
			await host.close(context);
		}
	});
	it.each([
		"plain",
		"over",
	])("%s: a pending initial attach folds superseded failure and value payloads instead of retaining its whole history", async (form) => {
		const ready = Promise.withResolvers<void>(),
			gate = Promise.withResolvers<void>();
		let send: FollowObserver<unknown> | undefined;
		const { host } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const attach: FollowAttach<Count> = async (observer) => {
					send = observer;
					ready.resolve();
					await gate.promise;
					return { value: { n: 0 }, detach() {} };
				};
				return {
					a: form === "plain" ? self.follow(attach) : self.follow(self.writable(1), (_, o, c) => attach(o, c)),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await ready.promise;
			const stale: Array<WeakRef<object>> = [];
			const emit = (n: number) => {
				const error = new Error("superseded"),
					value = { n };
				stale.push(new WeakRef(error), new WeakRef(value));
				send!.advance({ kind: "failed", error }, context);
				send!.advance({ kind: "value", value, ops: [["r", value]], retired: false }, context);
			};
			for (let i = 0; i < 16; i++) emit(i);
			send!.advance({ kind: "value", value: { n: 17 }, ops: [["r", { n: 17 }]], retired: false }, context);
			await expectCollected(...stale);
			gate.resolve();
			await waitLive(ref);
			expect(ref.a.value).toEqual({ n: 17 });
		} finally {
			gate.resolve();
			await host.close(context);
		}
	});
});

// Astra, round 5 of this change (S4): a committed withdrawal with no last good value wakes an idle member.
describe("over a changing source: an idle value and a registry with no last good value", () => {
	it.each([
		"ended",
		"failed",
	])("a %s idle runtime is woken when a separate contributor restores the same value after an unusable commit", async (end) => {
		const runtime = new Runtime(1);
		let remove = () => {},
			restore = () => {};
		const { host } = await loaded((h) => {
			h.serve(Runtimes, {
				compose: (table) => {
					const runtime = table.find((each) => each.value !== undefined)?.value;
					if (runtime === undefined) throw new Error("no usable contribution");
					return runtime;
				},
			});
			h.serve(Giver, (_, self) => {
				self.contribute(Runtimes, runtime);
				self.follow(async (observer) => {
					remove = () => observer.end({ kind: "failed", error: new Error("giver left") });
					return { value: 1, detach() {} };
				});
				return {};
			});
			h.serve(Giver2, (_, self) => {
				const next = self.writable<Runtime | undefined>(undefined);
				self.contribute(Runtimes, next);
				restore = () => next.set(runtime);
				return {};
			});
			h.serve(Follower, (_, self) => ({ a: self.follow(self.registry(Runtimes), (r, o, c) => r.attach(o, c)) }));
		});
		try {
			const ref = await host.get(Follower, { id: "1" }, context),
				registry = await host.registry(Runtimes, context);
			runtime.end(end === "ended" ? { kind: "ended" } : { kind: "failed", error: new Error("retry later") });
			await delivered();
			remove();
			expect(() => registry.value).toThrow("no usable contribution");
			restore();
			expect(registry.value).toBe(runtime);
			await delivered();
			runtime.set(2);
			await delivered();
			expect([runtime.attachments, runtime.observers.size]).toEqual([2, 1]);
			expect(ref.a.value).toEqual({ n: 2 });
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 5 of this change (S4, controls): a failure that keeps the last good value is no withdrawal.
describe("over a changing source: an idle value and a registry failing with its last good value", () => {
	it.each([
		"ended",
		"failed",
	])("does not wake the idle %s observation on a failure that kept its input", async (end) => {
		const runtime = new Runtime(1);
		let give = (_r: Runtime | undefined) => {};
		const { host } = await loaded((h) => {
			h.serve(Runtimes, {
				compose: (table) => {
					const r = table[0]?.value;
					if (r === undefined) throw new Error("last good stays");
					return r;
				},
			});
			h.serve(Giver, (_, self) => {
				const value = self.writable<Runtime | undefined>(runtime);
				give = (r) => value.set(r);
				self.contribute(Runtimes, value);
				return {};
			});
			h.serve(Follower, (_, self) => ({ a: self.follow(self.registry(Runtimes), (r, o, c) => r.attach(o, c)) }));
		});
		try {
			await host.get(Follower, { id: "1" }, context);
			const registry = await host.registry(Runtimes, context);
			runtime.end(end === "ended" ? { kind: "ended" } : { kind: "failed", error: new Error("not available") });
			await delivered();
			give(undefined);
			expect(registry.value).toBe(runtime);
			give(runtime);
			await delivered();
			expect([runtime.attachments, runtime.observers.size]).toEqual([1, 0]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 5 of this change (S2): a discarded first attachment's cleanup changes no error.
describe("over a changing source: a failed first attachment's cleanup", () => {
	it.each([
		"plain",
		"over",
	])("%s: a cleanup end cannot replace the activation error selected at settlement", async (form) => {
		const original = new Error("failed while attaching"),
			cleanup = new Error("ended while cleaning up");
		let detached = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const attach: FollowAttach<Count> = async (o, c) => {
					o.advance({ kind: "failed", error: original }, c);
					return {
						value: { n: 0 },
						detach() {
							detached++;
							o.end({ kind: "failed", error: cleanup });
						},
					};
				};
				return {
					a: form === "plain" ? self.follow(attach) : self.follow(self.writable(1), (_, o, c) => attach(o, c)),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await delivered();
			expect(ref.state.value).toMatchObject({
				kind: "failed",
				cause: { kind: "transient", error: { cause: original } },
			});
			expect(errors).toHaveLength(1);
			expect(detached).toBe(1);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 6 of this change: the cleanup of a failed first attachment runs inside the activation, after the
// follow is over for good.
describe("over a changing source: the cleanup of a failed first attachment", () => {
	it("rejecting the first attachment cannot start a successor from its own cleanup", async () => {
		const starts: number[] = [];
		const ends: number[] = [];
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable(1);
				return {
					a: self.follow(s, async (n, o, c) => {
						starts.push(n);
						if (n === 1) o.advance({ kind: "failed", error: new Error("A failed") }, c);
						return {
							value: { n },
							detach() {
								ends.push(n);
								if (n === 1) s.set(2);
							},
						};
					}),
				};
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await delivered();
			expect([ref.state.value, errors]).toMatchObject([
				{ kind: "failed", cause: { kind: "transient" } },
				[{ kind: "activation_failed" }],
			]);
			expect([starts, ends]).toEqual([[1], [1]]);
		} finally {
			await host.close(context);
		}
	});
	it.each([
		"plain",
		"over",
	])("%s: a rejected first attachment cannot turn an exception from its cleanup into an uncaught host error", (form) => {
		const entry = fileURLToPath(new URL("../../fixtures/spawned/follow-throwing-cleanup.ts", import.meta.url));
		const proc = spawnSync(process.execPath, ["--conditions=source", entry, form], { encoding: "utf8" });
		expect(proc.status, proc.stderr).toBe(0);
		expect(proc.stdout).toContain("state=failed");
	});
});

// Astra, round 6 of this change: an idle value reads the committed value on the batch of its source's host.
describe("over a changing source: an idle value and its source's batch", () => {
	it.each([
		"ended",
		"failed",
	])("a registry from another in-process host wakes an idle %s observation on a committed withdrawal and reoffer", async (end) => {
		const runtime = new Runtime(1);
		const source = await overRuntimes(runtime);
		const registry = await source.host.registry(Runtimes, context);
		const { host } = await loaded((h) =>
			h.serve(Follower, (_, self) => ({ a: self.follow(registry, (r, o, c) => r.attach(o, c)) })),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			runtime.end(
				end === "ended" ? { kind: "ended" } : { kind: "failed", error: new Error("ended before withdrawal") },
			);
			await delivered();
			source.give(undefined);
			source.give(runtime);
			await delivered();
			runtime.set(2);
			await delivered();
			expect([runtime.attachments, runtime.observers.size]).toEqual([2, 1]);
			expect(ref.a.value).toEqual({ n: 2 });
		} finally {
			await host.close(context);
			await source.host.close(context);
		}
	});
	it.each([
		"ended",
		"failed",
	])("re-offering %s in a second deferred commit wakes it, but one commit ending at A does not", async (end) => {
		const runtime = new Runtime(1);
		const { host, hold, give } = await overRuntimes(runtime);
		try {
			const ref = hold();
			await waitLive(ref);
			const batch = (host as unknown as ChordHost).batch;
			runtime.end(
				end === "ended" ? { kind: "ended" } : { kind: "failed", error: new Error("ended before withdrawal") },
			);
			await delivered();
			batch.commit(() => {
				give(undefined);
				give(runtime);
			}, context);
			await delivered();
			expect([runtime.attachments, runtime.observers.size]).toEqual([1, 0]);
			batch.commit(() => {
				give(undefined);
				batch.flushing(() => give(runtime));
			}, context);
			await delivered();
			runtime.set(2);
			await delivered();
			expect([runtime.attachments, runtime.observers.size, ref.a.value]).toEqual([2, 1, { n: 2 }]);
		} finally {
			await host.close(context);
		}
	});
});

// Astra, round 7 of this change: every detach of the over form goes through its cleanup, which reports a throw.
describe("over a changing source: a throwing detach on every path", () => {
	it.each([
		"stale",
		"release",
		"replace",
	])("%s: cleanup is observed exactly once without ending the host process", (mode) => {
		const entry = fileURLToPath(new URL("../../fixtures/spawned/follow-cleanup-paths.ts", import.meta.url));
		const proc = spawnSync(process.execPath, ["--conditions=source", entry, mode], { encoding: "utf8" });
		expect(proc.status, proc.stderr).toBe(0);
		expect(JSON.parse(proc.stdout)).toMatchObject({
			detached: 1,
			reports: ["follow_failed:Error: cleanup failure"],
		});
	});
});
