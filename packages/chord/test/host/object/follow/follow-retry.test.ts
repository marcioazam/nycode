// `self.follow` over a changing source: failure and retry (decision 131), withdrawal and release, declaration and
// counts; split from `follow.test.ts` for the 800-line limit.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { local, str } from "../../../../src/contracts/index.ts";
import type { ChordHost } from "../../../../src/host/host.ts";
import { defineFacet, type FacetHost } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import type { NativeWatchable } from "../../../../src/watch.ts";
import { loaded } from "../../../support/hosts.ts";
import { changesOf, delivered, expectCollected, metered, valuesOf } from "../../../support/observation.ts";
import { waitLive } from "../../../support/test-contracts.ts";
import { Follower, Giver, gated, overRuntimes, Runtime, Runtimes, replaced, View } from "./follow-fixtures.ts";

describe("over a changing source: failure and retry (decision 131)", () => {
	// The issue's test 3; Opus M2, Fable S3 ("fails the follow when the next harness cannot be observed").
	it("an attachment that rejects fails the member once, the object stays live, and the backoff's retry follows", async () => {
		const { host, errors, give, hold } = await overRuntimes(new Runtime());
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		const b = new Runtime(10);
		b.rejects = new Error("no observation");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		give(b);
		await vi.advanceTimersByTimeAsync(0);
		expect(valuesOf(calls)).toEqual([{ failed: "no observation" }]);
		expect(() => ref.a.value).toThrow("no observation");
		expect(ref.state.value).toEqual({ kind: "live" });
		expect(errors).toMatchObject([{ kind: "follow_failed", object: "app.follower(1)" }]);
		b.rejects = undefined;
		await vi.advanceTimersByTimeAsync(999);
		expect(b.attachments).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		vi.useRealTimers();
		await delivered();
		expect(calls.slice(1)).toEqual([replaced(10)]);
		expect(b.attachments).toBe(2);
		expect(errors).toHaveLength(1);
		await host.close(context);
	});

	it("a failed member attaches again at once on the next value of its source, with no second report", async () => {
		const { host, errors, give, hold } = await overRuntimes(new Runtime());
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		const b = new Runtime(10);
		b.rejects = new Error("no observation");
		give(b);
		await delivered();
		give(new Runtime(20));
		await delivered();
		expect(valuesOf(calls)).toEqual([{ failed: "no observation" }, { n: 20 }]);
		expect(calls[1]).toEqual(replaced(20));
		expect(errors.map((error) => error.kind)).toEqual(["follow_failed"]);
		await host.close(context);
	});

	// Decision 131 (main session); Opus S1, Astra "a genuine end from the still-given harness fails the follower".
	it("a failed end of the runtime still given fails the member, not the object, and its retry attaches again", async () => {
		const a = new Runtime(3);
		const { host, errors, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		a.end({ kind: "failed", error: new Error("session failed") });
		await vi.advanceTimersByTimeAsync(0);
		expect(valuesOf(calls)).toEqual([{ failed: "session failed" }]);
		expect(ref.state.value).toEqual({ kind: "live" });
		expect(errors.map((error) => error.kind)).toEqual(["follow_failed"]);
		await vi.advanceTimersByTimeAsync(1_000);
		vi.useRealTimers();
		await delivered();
		expect(calls.slice(1)).toEqual([replaced(3)]);
		expect([a.attachments, a.detached]).toEqual([2, 1]);
		await host.close(context);
	});

	it("an ended end of the runtime still given keeps the value, the watches open, until the next value attaches", async () => {
		const a = new Runtime(3);
		const { host, errors, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const watch = await ref.a.watch(context);
		const calls = changesOf(watch);
		a.end({ kind: "ended" });
		await delivered();
		expect([calls, ref.a.value, a.detached]).toEqual([[], { n: 3 }, 1]);
		give(new Runtime(4));
		await delivered();
		expect(calls).toEqual([replaced(4)]);
		expect(errors).toEqual([]);
		await watch.stop();
		await host.close(context);
	});

	// Astra, round 1 of this change (M2): a recovery failing before its replacement published showed a healthy member.
	it("a recovery which itself ends failed before its frame flushes is not shown healthy", async () => {
		const a = new Runtime(1),
			b = gated(2);
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		try {
			await waitLive(ref);
			const calls = changesOf(await ref.a.watch(context));
			a.end({ kind: "failed", error: new Error("lost A") });
			await delivered();
			expect(() => ref.a.value).toThrow("lost A");
			give(b.runtime);
			await delivered();
			b.open();
			await Promise.resolve();
			await Promise.resolve();
			b.runtime.end({ kind: "failed", error: new Error("lost B") });
			await delivered();
			expect(b.runtime.observers.size).toBe(0);
			expect(calls.at(-1)?.kind).toBe("failed");
			expect(() => ref.a.value).toThrow();
		} finally {
			await host.close(context);
		}
	});

	// Astra, round 1 of this change (M5): a runtime's end ran the plugin's detach inside the commit.
	it("a failed end inside a batch runs the plugin's detach outside that batch", async () => {
		const Token = local("app.token", { version: 1, params: { id: str() }, members: {} });
		let end: () => void = () => {};
		const { host, errors } = await loaded((h) => {
			h.serve(Token, () => ({}));
			h.serve(Follower, (_, self) => {
				const current = self.writable(1);
				return {
					a: self.follow(current, async (n, observer, ctx) => {
						const ref = await host.get(Token, { id: "one" }, ctx);
						end = () => observer.end({ kind: "failed", error: new Error("lost runtime") });
						return { value: { n }, detach: () => ref.release() };
					}),
				};
			});
		});
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			expect(() => (host as unknown as ChordHost).batch.commit(end, context)).not.toThrow();
			await delivered();
			expect(() => ref.a.value).toThrow("lost runtime");
			expect(errors.map((e) => e.kind)).toEqual(["follow_failed"]);
		} finally {
			await host.close(context);
		}
	});
});

describe("over a changing source: withdrawal and release", () => {
	// Astra must 5: a withdrawn harness with no successor stayed reachable from the follower.
	it("withdrawn: the last value stays, nothing is followed, and the withdrawn runtime is collected", async () => {
		let a: Runtime | undefined = new Runtime();
		const weak = new WeakRef(a);
		const { host, errors, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const calls = changesOf(await ref.a.watch(context));
		a.set(3);
		a = undefined;
		await delivered();
		give(undefined);
		await delivered();
		await expectCollected(weak);
		expect([valuesOf(calls), ref.a.value, ref.state.value]).toEqual([[{ n: 3 }], { n: 3 }, { kind: "live" }]);
		give(new Runtime(4));
		await delivered();
		expect(calls[1]).toEqual(replaced(4));
		expect(errors).toEqual([]);
		await host.close(context);
	});

	// Astra must 4: a reader dropped during the first attach kept an observer.
	it("released during its first attachment: the attachment is detached once it resolves, no frame follows", async () => {
		const a = gated();
		const { host, hold } = await overRuntimes(a.runtime);
		const ref = hold();
		await delivered();
		const released = ref.release();
		await delivered();
		a.open();
		await released;
		await delivered();
		expect([a.runtime.attachments, a.runtime.detached, a.runtime.observers.size]).toEqual([1, 1, 0]);
		await host.close(context);
	});

	it("released while it attaches again: the new attachment is detached once it resolves", async () => {
		const a = new Runtime();
		const { host, give, hold } = await overRuntimes(a);
		const ref = hold();
		await waitLive(ref);
		const b = gated(10);
		give(b.runtime);
		await delivered();
		await ref.release();
		b.open();
		await delivered();
		expect([a.detached, b.runtime.attachments, b.runtime.detached, b.runtime.observers.size]).toEqual([1, 1, 1, 0]);
		await host.close(context);
	});

	// Astra, round 1 of this change (M4): an attachment aborted by the release reported and retried during teardown.
	it("a re-attachment aborted by release neither reports nor retries during teardown", async () => {
		const closing = Promise.withResolvers<void>(),
			finishClose = Promise.withResolvers<void>(),
			attaching = Promise.withResolvers<void>();
		let replace: () => void = () => {},
			count = 0;
		const { host, errors } = await loaded((h) =>
			h.serve(Follower, (_, self) => {
				const source = self.writable(0);
				replace = () => source.set(1);
				self.open(
					async () => 1,
					async () => {
						closing.resolve();
						await finishClose.promise;
					},
				);
				const a = self.follow(source, async (n, _, ctx) => {
					if (n === 0) return { value: { n }, detach() {} };
					count++;
					attaching.resolve();
					const signal = ctx.abortSignal!;
					signal.throwIfAborted();
					return new Promise<never>((_, reject) =>
						signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
					);
				});
				return { a };
			}),
		);
		try {
			const ref = await host.get(Follower, { id: "1" }, context);
			replace();
			await attaching.promise;
			ref.release();
			await closing.promise;
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			await vi.advanceTimersByTimeAsync(60_000);
			vi.useRealTimers();
			expect([count, errors.map((e) => e.kind)]).toEqual([1, []]);
		} finally {
			finishClose.resolve();
			await host.close(context);
		}
	});
});

describe("over a changing source: declaration and counts", () => {
	it("follows registry values and writables only: another source breaks the factory", async () => {
		const { host } = await loaded((h) =>
			h.serve(View, (_, self) => {
				const a = self.follow(new Runtime().attach);
				const sum = self.derive([a], ([x]) => x.n);
				self.follow(sum as unknown as NativeWatchable<Runtime>, (runtime, observer, ctx) =>
					runtime.attach(observer, ctx),
				);
				return { a, sum };
			}),
		);
		await expect(host.get(View, {}, context)).rejects.toThrow("follows registry values and writables");
		await host.close(context);
	});

	it("a reload whose follow is over another source keeps the old code", async () => {
		const plain = (h: FacetHost) =>
			h.serve(View, (_, self) => {
				const a = self.follow(new Runtime().attach);
				return { a, sum: self.derive([a], ([x]) => x.n) };
			});
		const { host } = await loaded(plain);
		const result = await host.reload(
			[
				{
					name: "@test/app",
					facet: defineFacet((h) =>
						h.serve(View, (_, self) => {
							const a = self.follow(new Runtime().attach);
							const sum = self.derive([a], ([x]) => x.n);
							// Staging checks what it has as it is served (a writable and a derive are inert there): a constant.
							self.follow(constant(0) as unknown as NativeWatchable<Runtime>, (runtime, observer, ctx) =>
								runtime.attach(observer, ctx),
							);
							return { a, sum };
						}),
					),
				},
			],
			context,
		);
		expect(result.plugins.changed).toEqual([]);
		expect(result.failed).toMatchObject([{ plugin: "@test/app" }]);
		expect(String((result.failed[0] as { error: unknown }).error)).toContain("follows registry values and writables");
		await host.close(context);
	});

	it("counts its attachments: one per new value it attached to, one per retry", async () => {
		const { telemetry } = await metered();
		const control: { give?: (runtime: Runtime | undefined) => void } = {};
		const { host } = await loaded(
			(h) => {
				h.serve(Runtimes, { compose: (table) => table[0]?.value });
				h.serve(Giver, (_, self) => {
					const given = self.writable<Runtime | undefined>(new Runtime());
					self.contribute(Runtimes, given);
					control.give = (runtime) => given.set(runtime);
					return {};
				});
				h.serve(Follower, (_, self) => ({
					a: self.follow(self.registry(Runtimes), (runtime, observer, ctx) => runtime.attach(observer, ctx)),
				}));
			},
			{ telemetry },
		);
		const ref = host.hold(Follower, { id: "1" }, context);
		await waitLive(ref);
		const b = new Runtime(1);
		b.rejects = new Error("no observation");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		control.give!(b);
		await vi.advanceTimersByTimeAsync(0);
		b.rejects = undefined;
		await vi.advanceTimersByTimeAsync(1_000);
		vi.useRealTimers();
		const attaches = telemetry.getMetrics().filter((metric) => metric.name === "chord.follow.attaches");
		const by = (reason: string) =>
			attaches.filter((metric) => metric.attributes?.reason === reason).reduce((n, metric) => n + metric.value, 0);
		expect([by("value"), by("retry"), b.attachments]).toEqual([2, 1, 2]);
		await host.close(context);
	});

	// Astra, round 2 of this change (S1): staging took a factory's derive for a writable.
	it("staging a follow over a factory's derive rejects the reload, preserving working code", async () => {
		const { host } = await loaded((h) =>
			h.serve(View, (_, self) => {
				const a = self.follow(new Runtime(7).attach);
				return { a, sum: self.derive([a], ([x]) => x.n) };
			}),
		);
		try {
			const ref = await host.get(View, {}, context);
			const result = await host.reload(
				[
					{
						name: "@test/app",
						facet: defineFacet((h) =>
							h.serve(View, (_, self) => {
								const a = self.follow(new Runtime().attach);
								const sum = self.derive([a], ([x]) => x.n);
								self.follow(sum, async (n) => ({ value: n, detach() {} }));
								return { a, sum };
							}),
						),
					},
				],
				context,
			);
			await delivered();
			expect([result.plugins.changed, ref.state.value.kind, ref.sum.value]).toEqual([[], "live", 7]);
		} finally {
			await host.close(context);
		}
	});
});
