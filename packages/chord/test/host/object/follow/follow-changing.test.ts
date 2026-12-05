// `self.follow` over a changing source: its activation (ERNDL-1191) and replacement; split from `follow.test.ts`
// for the 800-line limit.

import { describe, expect, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, str, unknown } from "../../../../src/contracts/index.ts";
import { applyImmutable } from "../../../../src/delta/index.ts";
import type { ChordHost } from "../../../../src/host/host.ts";
import {
	createHost,
	defineFacet,
	type FollowAttach,
	type FollowObserver,
	type HostError,
} from "../../../../src/host/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { changesOf, delivered, expectCollected } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import {
	type Count,
	Follower,
	follower,
	Giver,
	Giver2,
	gated,
	overRuntimes,
	Runtime,
	Runtimes,
	replaced,
	View,
} from "./follow-fixtures.ts";

/**
 * Two plugins on one host: the giver opens its runtime as a native and contributes a plain object over it (as p3's
 * harness), its close ending the runtime's observers `failed`; the follower follows over the registry.
 */
async function twoPlugins(log: string[]) {
	const runtimes: Runtime[] = [];
	const giver = (n: number) =>
		defineFacet((h) => {
			h.serve(Runtimes, { compose: (table) => table[0]?.value });
			h.serve(Giver, (_, self) => {
				const native = self.open(
					async () => {
						const runtime = new Runtime(n);
						runtimes.push(runtime);
						log.push(`open ${n}`);
						return runtime;
					},
					async (runtime) => {
						log.push(`close ${runtime.value.n}`);
						runtime.end({ kind: "failed", error: new Error("session closed") });
					},
				);
				const given = {
					attach: (observer: FollowObserver<unknown>, ctx: Context) => native.value.attach(observer, ctx),
				};
				// The contribution only needs the runtime's `attach`.
				self.contribute(Runtimes, given as unknown as Runtime);
				return {};
			});
		});
	const errors: HostError[] = [];
	const host = createHost({ onError: (error) => errors.push(error), readyTimeout: 1_000 });
	// One facet for both loads: only the giver's plugin changes.
	const following = { name: "@test/follower", facet: follower() };
	await host.load([{ name: "@test/giver", facet: giver(0) }, following], context);
	const reload = (n: number) => host.reload([{ name: "@test/giver", facet: giver(n) }, following], context);
	return { host, errors, runtimes, reload };
}

describe("over a changing source: activation (ERNDL-1191)", () => {
	it("waits for a first value while it activates, under the activation's deadline", async () => {
		const { host, errors, give, hold } = await overRuntimes(undefined);
		const ref = hold();
		await delivered();
		expect(ref.state.value.kind).toBe("loading");
		give(new Runtime(5));
		await waitLive(ref);
		expect(ref.a.value).toEqual({ n: 5 });
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Fable S1; Astra "replacement completing during the first attach is not lost" (round 3: its early calls never show).
	it("replaced while the first attachment attaches: the newest is followed, the first detached once it resolves", async () => {
		const a = gated();
		const { host, errors, give, hold } = await overRuntimes(a.runtime);
		const ref = hold();
		await delivered();
		a.runtime.set(5);
		const b = new Runtime(20);
		give(b);
		await delivered();
		a.open();
		await waitLive(ref);
		expect(ref.a.value).toEqual({ n: 20 });
		b.set(21);
		await delivered();
		expect(ref.a.value).toEqual({ n: 21 });
		expect([a.runtime.attachments, a.runtime.detached, b.attachments]).toEqual([1, 1, 1]);
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Astra round 2 (1): a superseded first attachment rejecting failed a normal reload's activation.
	it("a superseded first attachment that rejects fails nothing", async () => {
		const a = gated();
		a.runtime.rejects = new Error("session closed");
		const { host, errors, give, hold } = await overRuntimes(a.runtime);
		const ref = hold();
		await delivered();
		give(new Runtime(30));
		a.open();
		await waitLive(ref);
		expect(ref.a.value).toEqual({ n: 30 });
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Astra, round 1 of this change (M1): a value given between the first wait waking and its attachment was lost.
	it("does not attach a value replaced between the first wait waking and starting the attachment", async () => {
		const { host, give, hold } = await overRuntimes(undefined);
		const ref = hold();
		try {
			await delivered();
			const a = new Runtime(1),
				b = new Runtime(2);
			give(a);
			await Promise.resolve();
			await Promise.resolve();
			give(b);
			await waitLive(ref);
			expect([ref.a.value, b.attachments, a.observers.size]).toEqual([{ n: 2 }, 1, 0]);
		} finally {
			await host.close(context);
		}
	});

	// Astra, round 1 of this change (M1): a stalled first attachment held up a healthy successor until the deadline.
	it("a healthy replacement can activate before a superseded first attachment returns", async () => {
		const a = gated(1),
			b = new Runtime(2);
		const { host, errors, give, hold } = await overRuntimes(a.runtime);
		const ref = hold();
		try {
			await delivered();
			expect(a.runtime.attachments).toBe(1);
			give(b);
			await new Promise((resolve) => setTimeout(resolve, 550)); // readyTimeout is 500ms.
			expect([ref.state.value.kind, b.attachments, errors.map((e) => e.kind)]).toEqual(["live", 1, []]);
		} finally {
			a.open();
			await host.close(context);
		}
	});

	// Astra, round 1 of this change (M4): a failure while the attempt still activates went live as `follow_failed`.
	it("an already attached member failing while another follow still activates fails the activation", async () => {
		const a = new Runtime(1),
			block = gated(2);
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const current = self.writable(a);
				const view = self.follow(current, (runtime, observer, ctx) => runtime.attach(observer, ctx));
				self.follow(block.runtime.attach);
				return { a: view };
			}),
		);
		try {
			const ref = host.hold(Follower, { id: "1" }, context);
			await delivered();
			expect([ref.state.value.kind, block.runtime.attachments]).toEqual(["loading", 1]);
			a.end({ kind: "failed", error: new Error("lost A") });
			block.open();
			await delivered();
			expect([ref.state.value.kind, errors.map((e) => e.kind)]).toEqual(["failed", ["activation_failed"]]);
		} finally {
			block.open();
			await host.close(context);
		}
	});

	// Astra, round 2 of this change (M4), Opus nit 1: a failed call before the attachment resolved was dropped; Opus,
	// round 3 (M4): kept as a failed member, a derive over it broke the activation for good.
	it.each([
		"plain",
		"over",
	])("a failed call before the first %s attachment resolves fails the activation transient, and its retry attaches", async (form) => {
		const lost = new Error("failed while attaching");
		let attaches = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(View, (_, self) => {
				const attach: FollowAttach<Count> = async (observer, ctx) => {
					if (attaches++ === 0) observer.advance({ kind: "failed", error: lost }, ctx);
					return { value: { n: 7 }, detach() {} };
				};
				const a =
					form === "plain"
						? self.follow(attach)
						: self.follow(self.writable(1), (_, observer, ctx) => attach(observer, ctx));
				return { a, sum: self.derive([a], ([x]) => x.n) };
			}),
		);
		try {
			const ref = host.hold(View, {}, context);
			await delivered();
			expect(ref.state.value).toMatchObject({ kind: "failed", cause: { kind: "transient" } });
			expect(errors).toMatchObject([{ kind: "activation_failed", failure: { kind: "transient" } }]);
			ref.retry();
			await waitLive(ref);
			expect([ref.a.value, ref.sum.value, attaches]).toEqual([{ n: 7 }, 7, 2]);
		} finally {
			await host.close(context);
		}
	});
});

describe("over a changing source: replacement", () => {
	// The issue's test 1; p3: the transcript's swap case.
	it("a replaced source: its holders get one replacement, the object stays live, nothing is reported", async () => {
		const a = new Runtime();
		const { host, errors, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		a.set(1);
		await delivered();
		const b = new Runtime(10);
		give(b);
		await delivered();
		b.set(11);
		await delivered();
		expect(calls).toEqual([
			{ kind: "value", value: { n: 1 }, ops: [["s", ["n"], 1]], retired: false },
			replaced(10),
			{ kind: "value", value: { n: 11 }, ops: [["s", ["n"], 11]], retired: false },
		]);
		expect([a.detached, a.observers.size, b.attachments]).toEqual([1, 0, 1]);
		expect(ref.state.value).toEqual({ kind: "live" });
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Opus, round 1 of this change (S3): the issue's test 1 as p3 meets it, a reload of the giver's plugin.
	it("a real reload of the giver's plugin (its native closed with a failed end): one replacement, nothing reported", async () => {
		const log: string[] = [];
		const { host, errors, runtimes, reload } = await twoPlugins(log);
		const ref = host.hold(Follower, { id: "1" }, context);
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		runtimes[0]!.set(1);
		await delivered();
		await reload(10);
		await delivered();
		runtimes[1]!.set(11);
		await delivered();
		expect(log).toEqual(["open 0", "close 1", "open 10"]);
		expect(calls).toEqual([
			{ kind: "value", value: { n: 1 }, ops: [["s", ["n"], 1]], retired: false },
			replaced(10),
			{ kind: "value", value: { n: 11 }, ops: [["s", ["n"], 11]], retired: false },
		]);
		expect([errors, ref.state.value, runtimes[0]!.observers.size, runtimes[1]!.attachments]).toEqual([
			[],
			{ kind: "live" },
			0,
			1,
		]);
		await host.close(context);
	});

	// The issue's test 2; Opus M1, Fable S2, Astra "a new frame before the replacement attachment resolves".
	it("calls while it attaches again are held: one replacement with the newest value, then the later calls", async () => {
		const { host, errors, give, hold } = await overRuntimes(new Runtime());
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		const b = gated(10);
		give(b.runtime);
		await delivered();
		b.runtime.set(11);
		b.runtime.set(12);
		await delivered();
		expect([calls, ref.a.value]).toEqual([[], { n: 0 }]);
		b.open();
		await delivered();
		b.runtime.set(13);
		await delivered();
		expect(calls).toEqual([
			replaced(12),
			{ kind: "value", value: { n: 13 }, ops: [["s", ["n"], 13]], retired: false },
		]);
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Astra, round 1 of this change (S1): a pending attachment kept every value it was given.
	it("a held attachment retains only the newest snapshot", async () => {
		const b = gated(2);
		const { host, give, hold } = await overRuntimes(new Runtime());
		const ref = hold();
		try {
			await waitLive(ref);
			give(b.runtime);
			await delivered();
			const old: WeakRef<Count>[] = [];
			for (let i = 0; i < 32; i++) {
				b.runtime.set(i);
				old.push(new WeakRef(b.runtime.value));
			}
			b.runtime.set(33);
			await expectCollected(...old);
		} finally {
			b.open();
			await host.close(context);
		}
	});

	// Astra round 1 (3) and round 2 (2); Opus "skips a superseded replacement's successful attachment".
	it.each([
		"resolves",
		"rejects",
	])("an attachment overtaken while it attaches never shows when it %s, and the newest is followed", async (outcome) => {
		const { host, errors, give, hold } = await overRuntimes(new Runtime());
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		const b = gated(10);
		if (outcome === "rejects") b.runtime.rejects = new Error("session closed");
		give(b.runtime);
		await delivered();
		const c = gated(20);
		give(c.runtime);
		await delivered();
		b.open();
		await delivered();
		expect([calls, ref.a.value]).toEqual([[], { n: 0 }]);
		c.open();
		await delivered();
		expect(calls).toEqual([replaced(20)]);
		expect([b.runtime.observers.size, c.runtime.attachments]).toEqual([0, 1]);
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Astra, round 1 of this change: counted work of many changes before the attachment starts.
	it("rapid changes before attach starts only attach the newest; writing the same identity does no work", async () => {
		const a = new Runtime(0),
			rest = Array.from({ length: 128 }, (_, i) => new Runtime(1 + i));
		const { host, give, hold } = await overRuntimes(a);
		try {
			const ref = hold();
			await waitLive(ref);
			for (const next of rest) give(next);
			await delivered();
			for (let i = 0; i < 128; i++) give(rest.at(-1));
			await delivered();
			expect([a.detached, rest.reduce((n, r) => n + r.attachments, 0), ref.a.value]).toEqual([1, 1, { n: 128 }]);
		} finally {
			await host.close(context);
		}
	});

	// Opus, round 1 of this change (S1): a registry recovering with the same value attached it again.
	it("a registry that fails and recovers with the same value: no second attachment, no frame", async () => {
		const a = new Runtime(3);
		const control: { fail: boolean; poke?: (n: number) => void } = { fail: false };
		const { host, errors } = await loaded((h) => {
			h.serve(Runtimes, {
				compose: (table) => {
					if (control.fail) throw new Error("compose failed");
					return table.find((entry) => entry.value === a)?.value;
				},
			});
			h.serve(Giver, (_, self) => {
				self.contribute(Runtimes, self.writable<Runtime | undefined>(a));
				return {};
			});
			h.serve(Giver2, (_, self) => {
				const other = self.writable<Runtime | undefined>(undefined);
				self.contribute(Runtimes, other);
				control.poke = (n) => other.set(new Runtime(n));
				return {};
			});
			h.serve(Follower, (_, self) => ({
				a: self.follow(self.registry(Runtimes), (runtime, observer, ctx) => runtime.attach(observer, ctx)),
			}));
		});
		const ref = host.hold(Follower, { id: "1" }, context);
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		control.fail = true;
		control.poke!(1);
		await delivered();
		control.fail = false;
		control.poke!(2);
		await delivered();
		expect([a.attachments, calls, errors.map((error) => error.kind)]).toEqual([1, [], ["registry_failed"]]);
		await host.close(context);
	});

	// Astra "a late end from the old harness cannot end the new one".
	it("a late end and late calls of a replaced runtime's observer change nothing", async () => {
		const a = new Runtime();
		const { host, errors, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const [old] = a.observers;
		give(new Runtime(10));
		await delivered();
		old!.advance({ kind: "value", value: { n: 99 }, ops: [["s", ["n"], 99]], retired: false }, context);
		old!.end({ kind: "failed", error: new Error("session closed") });
		await delivered();
		expect([ref.a.value, ref.state.value]).toEqual([{ n: 10 }, { kind: "live" }]);
		expect(errors).toEqual([]);
		await host.close(context);
	});

	it("an end in the batch that replaced its runtime, before the source's call came, changes nothing", async () => {
		const a = new Runtime();
		const { host, errors, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const batch = (host as unknown as ChordHost).batch;
		// As Durable's close inside a commit that also withdrew it: the end comes before the registry's frame.
		batch.commit(() => {
			give(new Runtime(10));
			a.end({ kind: "failed", error: new Error("session closed") });
		}, context);
		await delivered();
		expect([ref.a.value, errors]).toEqual([{ n: 10 }, []]);
		await host.close(context);
	});

	// Astra, round 1 of this change (M3): a withdrawn runtime's call in the withdrawal's batch wrote the view.
	it("an old runtime's value call in the withdrawal batch cannot publish after it was withdrawn", async () => {
		const a = new Runtime(1);
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		try {
			await waitLive(ref);
			const calls = changesOf(await ref.a.watch(context));
			const batch = (host as unknown as ChordHost).batch;
			batch.commit(() => {
				give(undefined);
				a.set(99);
			}, context);
			await delivered();
			expect([ref.a.value, calls]).toEqual([{ n: 1 }, []]);
		} finally {
			await host.close(context);
		}
	});

	// Astra "an in-flight reader frame over a link folds a replacement and its later frames correctly".
	it("a busy watch gets the replacement and the calls after it folded, which take its value to the newest", async () => {
		const a = new Runtime();
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const watch = await ref.a.watch(context);
		const busy = Promise.withResolvers<void>();
		let mirror: Count = watch.value;
		let first = true;
		watch.start(async (call) => {
			if (call.kind !== "value") return;
			mirror = applyImmutable(mirror, call.ops);
			if (first) {
				first = false;
				await busy.promise;
			}
		});
		a.set(1);
		await delivered();
		const b = new Runtime(10);
		give(b);
		await delivered();
		b.set(11);
		await delivered();
		const c = new Runtime(20);
		give(c);
		await delivered();
		c.set(21);
		await delivered();
		busy.resolve();
		await delivered();
		expect([mirror, ref.a.value]).toEqual([{ n: 21 }, { n: 21 }]);
		await watch.stop();
		await host.close(context);
	});

	// Opus, round 1 of this change (S3): a reload of the follower's plugin while it attaches again.
	it("the follower's plugin reloaded while it attaches again: the old attempt's attachment is detached, the new one follows", async () => {
		const control: { give?: (runtime: Runtime | undefined) => void } = {};
		const giver = defineFacet((h) => {
			h.serve(Runtimes, { compose: (table) => table[0]?.value });
			h.serve(Giver, (_, self) => {
				const given = self.writable<Runtime | undefined>(new Runtime(0));
				self.contribute(Runtimes, given);
				control.give = (runtime) => given.set(runtime);
				return {};
			});
		});
		const errors: HostError[] = [];
		const host = createHost({ onError: (error) => errors.push(error), readyTimeout: 1_000 });
		const plugins = [
			{ name: "@test/giver", facet: giver },
			{ name: "@test/follower", facet: follower() },
		];
		await host.load(plugins, context);
		const ref = host.hold(Follower, { id: "1" }, context);
		await waitLive(ref);
		const b = gated(10);
		control.give!(b.runtime);
		await delivered();
		const reloading = host.reload([plugins[0]!, { name: "@test/follower", facet: follower() }], context);
		await delivered();
		b.open();
		await reloading;
		await delivered();
		b.runtime.set(11);
		await delivered();
		expect([errors, ref.a.value, b.runtime.attachments - b.runtime.detached, b.runtime.observers.size]).toEqual([
			[],
			{ n: 11 },
			1,
			1,
		]);
		await host.close(context);
		expect(b.runtime.observers.size).toBe(0);
	});

	// Astra, round 2 of this change (M1): A, B, A in one batch dropped the attachment and no frame came to attach it again.
	it("an intermediate move within a batch never orphans the follow when the batch gives A again", async () => {
		const a = new Runtime(1),
			b = new Runtime(2);
		const { host, errors, give, hold } = await overRuntimes(a);
		try {
			const ref = hold();
			await waitLive(ref);
			(host as unknown as ChordHost).batch.commit(() => {
				give(b);
				a.set(99);
				give(a);
			}, context);
			await delivered();
			a.set(7);
			await delivered();
			expect([a.observers.size, ref.a.value, errors]).toEqual([1, { n: 7 }, []]);
		} finally {
			await host.close(context);
		}
	});

	// Astra, round 2 of this change (M3): a held `null` was taken for no held value.
	it("a held null replaces a non-null attachment snapshot, on first attach and on replacement", async () => {
		const Nullable = local("app.nullable", { version: 1, params: { id: str() }, members: { a: unknown() } });
		let replace = () => {};
		const { host } = await loaded((h) =>
			h.serve(Nullable, (_, self) => {
				const given = self.writable(1);
				replace = () => given.set(2);
				return {
					a: self.follow(given, async (n, observer) => {
						observer.advance({ kind: "value", value: null, ops: [["r", null]], retired: false }, context);
						return { value: n, detach() {} };
					}),
				};
			}),
		);
		try {
			const ref = await host.get(Nullable, { id: "1" }, context);
			const initial = ref.a.value;
			const calls = changesOf(await ref.a.watch(context));
			replace();
			await delivered();
			expect([initial, ref.a.value, calls]).toEqual([
				null,
				null,
				[{ kind: "value", value: null, ops: [["r", null]], retired: false }],
			]);
		} finally {
			await host.close(context);
		}
	});

	// Astra, round 2 of this change (M4): a failed call while a replacement attached was dropped.
	it("a failed call while a replacement attaches is held, not discarded", async () => {
		const lost = new Error("lost B");
		let replace = () => {},
			recover = () => {};
		const { host } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const s = self.writable(1);
				replace = () => s.set(2);
				return {
					a: self.follow(s, async (n, observer, ctx) => {
						if (n === 2) observer.advance({ kind: "failed", error: lost }, ctx);
						recover = () =>
							observer.advance({ kind: "value", value: { n: 8 }, ops: [["s", ["n"], 8]], retired: false }, ctx);
						return { value: { n }, detach() {} };
					}),
				};
			}),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			const calls = changesOf(await ref.a.watch(context));
			replace();
			await delivered();
			expect(() => ref.a.value).toThrow(lost);
			recover();
			await delivered();
			expect(calls).toEqual([{ kind: "failed", error: lost }, replaced(8)]);
		} finally {
			await host.close(context);
		}
	});
});
