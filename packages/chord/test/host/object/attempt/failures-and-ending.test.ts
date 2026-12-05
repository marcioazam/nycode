// An Attempt's failure kinds and how it ends.

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context, withCancel } from "../../../../src/context/index.ts";
import { int, local, obj, str } from "../../../../src/contracts/index.ts";
import { broken, isChordError } from "../../../../src/data/index.ts";
import { defineDocument, type SingletonHandle } from "../../../../src/documents/index.ts";
import type { Reference, Self } from "../../../../src/host/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { loaded } from "../../../support/hosts.ts";
import { failures, fakeTimers, flushed, rejection } from "../../../support/observation.ts";
import { List, Page } from "./attempt-test-support.ts";

describe("failure kinds", () => {
	const Broken = local("app.broken", { version: 1, params: { id: int() }, members: { label: str() } });
	const Bad = defineDocument("bad", { schema: obj({ n: int() }), version: 1, initial: () => ({ n: "x" }) as never });

	it.each<[string, (self: Self) => unknown, string]>([
		[
			"a throwing factory",
			() => {
				throw new Error("factory threw");
			},
			"app.broken(1): factory threw",
		],
		["a missing member", () => ({}), "app.broken(1): label: a state member is a JSON watchable"],
		["an unknown member", () => ({ label: constant(""), extra: 1 }), "app.broken(1): extra: not a member"],
		[
			"a native watchable as state (Q14)",
			() => ({ label: { value: "x", watch: async () => ({}) } }),
			"app.broken(1): label: a state member is a JSON watchable",
		],
		[
			"a throwing first derive",
			(self) => ({
				label: self.derive([], () => {
					throw new Error("derive threw");
				}),
			}),
			"app.broken(1): derive threw",
		],
		[
			"an initial() that fails its schema",
			(self) => ({ label: self.derive([self.document(Bad)], () => "") }),
			"app.broken(1): bad: initial() does not match the schema",
		],
		[
			"an open that throws broken(error)",
			(self) => {
				self.open(
					async () => {
						throw broken(new Error("no remote configured"));
					},
					() => {},
				);
				return { label: constant("") };
			},
			"app.broken(1): no remote configured",
		],
	])("%s fails broken: reported, the get rejects at once with a ChordError, nothing is left", async (_, factory, message) => {
		const served = vi.fn((_: { id: number }, self: Self) => factory(self) as never);
		const { host, errors } = await loaded((h) => h.serve(Broken, served));
		const error = await host.get(Broken, { id: 1 }, context).catch((error: unknown) => error);
		expect(isChordError(error) && error.message).toBe(message);
		await expect(host.get(Broken, { id: 1 }, context)).rejects.toThrow(message);
		expect(served).toHaveBeenCalledTimes(2);
		expect(failures(errors)).toEqual(["app.broken(1): broken", "app.broken(1): broken"]);
		// One report per failure: a derive throwing while its attempt activates reports no derive_failed.
		expect(errors.map(({ kind }) => kind)).toEqual(["activation_failed", "activation_failed"]);
	});

	it("an open that throws fails transient: reported, the get waits through retries", async () => {
		const { host, errors } = await loaded((h) =>
			h.serve(Broken, (_, self) => {
				self.open(
					async () => {
						throw new Error("offline");
					},
					() => {},
				);
				return { label: constant("") };
			}),
		);
		expect(await rejection(host.get(Broken, { id: 1 }, context, { readyTimeout: 10 }))).toEqual({
			code: "unavailable",
			message: "app.broken(1): offline",
		});
		expect(errors).toMatchObject([
			{
				kind: "activation_failed",
				object: "app.broken(1)",
				failure: { kind: "transient", error: { code: "unavailable" } },
			},
		]);
		await host.close(context);
	});

	describe("an attempt not live within readyTimeout", () => {
		fakeTimers();

		it("is abandoned and fails transient: the opener's context aborted, what opened closed", async () => {
			let opener: Context | undefined;
			const closes: string[] = [];
			const { host, errors } = await loaded(
				(h) =>
					h.serve(Broken, (_, self) => {
						self.open(
							async () => "a",
							(value, reason) => void closes.push(`${value} ${reason.kind}`),
						);
						self.open(
							async (ctx) => {
								opener = ctx;
								return new Promise<string>(() => {});
							},
							() => {},
						);
						return { label: constant("") };
					}),
				{ readyTimeout: 100 },
			);
			const got = rejection(host.get(Broken, { id: 1 }, context, { readyTimeout: 150 }));
			await vi.advanceTimersByTimeAsync(100);
			expect([opener?.abortSignal?.aborted, closes]).toEqual([true, ["a end"]]);
			const notLive = { code: "unavailable", message: "app.broken(1): did not become live within 100 ms" };
			expect(errors).toMatchObject([{ kind: "activation_failed", failure: { kind: "transient", error: notLive } }]);
			await vi.advanceTimersByTimeAsync(50);
			expect(await got).toEqual(notLive);
		});
	});

	describe("an attempt waiting for its previous instance's teardown", () => {
		fakeTimers();

		it("is bounded by readyTimeout too: abandoned transient without running its factory, retried after it", async () => {
			const closing = Promise.withResolvers<void>();
			let factories = 0;
			const { host, errors } = await loaded(
				(h) =>
					h.serve(Page, (_, self) => {
						factories++;
						self.open(
							async () => "native",
							() => closing.promise,
						);
						return { label: constant("p"), slow: async () => null };
					}),
				{ readyTimeout: 100, closeTimeout: 10_000 },
			);
			(await host.get(Page, { id: 1 }, context)).release();
			const next = host.hold(Page, { id: 1 }, context);
			await vi.advanceTimersByTimeAsync(100);
			expect(factories).toBe(1);
			expect(errors).toMatchObject([
				{
					kind: "activation_failed",
					failure: { kind: "transient", error: { message: "app.page(1): did not become live within 100 ms" } },
				},
			]);
			closing.resolve();
			await vi.advanceTimersByTimeAsync(1_000);
			expect([factories, next.state.value]).toEqual([2, { kind: "live" }]);
		});
	});

	it("a keyed document's initial() failing its schema fails that transaction, not the object", async () => {
		const Keys = defineDocument("keys", {
			schema: obj({ n: int() }),
			version: 1,
			initial: () => ({ n: "x" }) as never,
			keyed: true,
		});
		const { host, errors } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				const keys = self.document(Keys);
				return {
					label: constant("live"),
					slow: async (ctx) => {
						await keys.change("a", () => {}, ctx);
						return null;
					},
				};
			}),
		);
		const page = await host.get(Page, { id: 1 }, context);
		await expect(page.slow(context)).rejects.toThrow("keys: initial() does not match the schema");
		expect([page.label.value, errors]).toEqual(["live", []]);
	});

	it("releases the references it acquired", async () => {
		const pages = vi.fn((_: { id: number }) => ({ label: constant("p"), slow: async () => null }));
		const { host } = await loaded((h) => {
			h.serve(Broken, (_, self) => {
				const page = self.get(Page, { id: 7 });
				const label = self.derive([page.label], (): string => {
					throw new Error("late");
				});
				return { label };
			});
			h.serve(Page, pages);
		});
		await expect(host.get(Broken, { id: 1 }, context)).rejects.toThrow("late");
		expect(pages).toHaveBeenCalledTimes(1);
		await host.get(Page, { id: 7 }, context);
		expect(pages).toHaveBeenCalledTimes(2);
	});
});

describe("ending", () => {
	it("rejects their callers at once; the handler runs on with its context aborted and cannot commit", async () => {
		const started = Promise.withResolvers<void>();
		const proceed = Promise.withResolvers<void>();
		const finished = Promise.withResolvers<{ aborted: boolean | undefined; error: unknown }>();
		const { host } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				const list = self.document(List);
				return {
					label: constant(""),
					slow: async (ctx) => {
						started.resolve();
						await proceed.promise;
						const tx = self.tx(async (tx) => (await tx.draft(list)).items.push("x"), context);
						finished.resolve({ aborted: ctx.abortSignal?.aborted, error: await rejection(tx) });
						return null;
					},
				};
			}),
		);
		const page = await host.get(Page, { id: 1 }, context);
		const call = page.slow(context);
		await started.promise;
		page.release();
		const released = { code: "released", reason: "ended", message: "app.page(1): ended" };
		expect(await rejection(call)).toEqual(released);
		proceed.resolve();
		expect(await finished.promise).toEqual({ aborted: true, error: released });
	});

	it("rejects a call whose caller's context is already aborted, before the handler runs", async () => {
		const slow = vi.fn(async () => null);
		const { host } = await loaded((h) => h.serve(Page, () => ({ label: constant(""), slow })));
		const page = await host.get(Page, { id: 1 }, context);
		const { context: cancelled, cancel } = withCancel(context);
		cancel(new Error("gone"));
		await expect(page.slow(cancelled)).rejects.toThrow("gone");
		expect(slow).not.toHaveBeenCalled();
	});

	it("waits for the running handlers' own promises (the drain) before the natives close", async () => {
		const events: string[] = [];
		const started = Promise.withResolvers<void>();
		const proceed = Promise.withResolvers<void>();
		const { host } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				self.open(
					async () => "native",
					(value, reason) => void events.push(`close ${value} ${reason.kind}`),
				);
				return {
					label: constant(""),
					slow: async () => {
						started.resolve();
						await proceed.promise;
						events.push("handler settled");
						return null;
					},
				};
			}),
		);
		const page = await host.get(Page, { id: 1 }, context);
		const call = page.slow(context);
		await started.promise;
		page.release();
		await expect(call).rejects.toThrow("app.page(1): ended");
		await flushed();
		expect(events).toEqual([]);
		proceed.resolve();
		await flushed();
		expect(events).toEqual(["handler settled", "close native end"]);
	});

	it("drains a handler that releases its object's last reference before it returns its promise", async () => {
		const events: string[] = [];
		const proceed = Promise.withResolvers<void>();
		let page: Reference<typeof Page> | undefined;
		const { host } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				self.open(
					async () => null,
					() => void events.push("closed"),
				);
				return {
					label: constant(""),
					// Not async: the release runs before the handler has a promise to return.
					slow: () => {
						page!.release();
						return proceed.promise.then(() => {
							events.push("handler settled");
							return null;
						});
					},
				};
			}),
		);
		page = await host.get(Page, { id: 1 }, context);
		const call = page.slow(context);
		await expect(call).rejects.toThrow("app.page(1): ended");
		await flushed();
		expect(events).toEqual([]);
		proceed.resolve();
		await flushed();
		expect(events).toEqual(["handler settled", "closed"]);
	});

	it("refuses transactions at once; documents stay readable until the closes are done", async () => {
		let list: SingletonHandle<{ items: string[] }> | undefined;
		const seen = Promise.withResolvers<unknown[]>();
		const { host } = await loaded((h) =>
			h.serve(Page, (_, self) => {
				const handle = self.document(List);
				list = handle;
				self.open(
					async () => null,
					async () => seen.resolve([handle.value, await rejection(handle.change(() => {}, context))]),
				);
				return { label: constant(""), slow: async () => null };
			}),
		);
		(await host.get(Page, { id: 1 }, context)).release();
		expect(await seen.promise).toEqual([
			{ items: [] },
			{ code: "released", reason: "ended", message: "app.page(1): ended" },
		]);
		await flushed();
		expect(() => list!.value).toThrow("app.page(1): ended");
	});

	describe("the drain", () => {
		fakeTimers();

		it("is bounded by closeTimeout: a handler still running then sees its natives close, which is reported", async () => {
			const closed = vi.fn();
			const { host, errors } = await loaded(
				(h) =>
					h.serve(Page, (_, self) => {
						self.open(async () => null, closed);
						return { label: constant(""), slow: () => new Promise<null>(() => {}) };
					}),
				{ closeTimeout: 1000 },
			);
			const page = await host.get(Page, { id: 1 }, context);
			void page.slow(context).catch(() => {});
			page.release();
			await vi.advanceTimersByTimeAsync(999);
			expect(closed).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(closed).toHaveBeenCalledTimes(1);
			expect(errors).toEqual([{ kind: "drain_timeout", object: "app.page(1)" }]);
		});

		it("a handler stuck past it no longer counts as a call nor holds its ctx.get references", async () => {
			const Item = local("app.item", { version: 1, params: { id: int() }, members: { label: str() } });
			const got = Promise.withResolvers<void>();
			const { host } = await loaded(
				(h) => {
					h.serve(Item, () => ({ label: constant("item") }));
					h.serve(Page, () => ({
						label: constant(""),
						slow: async (ctx) => {
							await ctx.get(Item, { id: 7 });
							got.resolve();
							return new Promise<null>(() => {});
						},
					}));
				},
				{ closeTimeout: 1000 },
			);
			const items = host.references(Item);
			const page = await host.get(Page, { id: 1 }, context);
			void page.slow(context).catch(() => {});
			await got.promise;
			expect(host.activity.value.calls).toBe(1);
			expect(items.value).toHaveLength(1);
			page.release();
			await vi.advanceTimersByTimeAsync(1000);
			expect(host.activity.value.calls).toBe(0);
			expect(items.value).toEqual([]);
		});
	});
});
