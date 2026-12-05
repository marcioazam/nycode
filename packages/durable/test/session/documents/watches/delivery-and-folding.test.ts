// Session document watches: acquisition, serialized delivery, folding, retirements in one commit.

import type { Context } from "@nycode/chord/context";
import { BACKGROUND_CONTEXT, createContextKey, withAbortSignal, withContextValue } from "@nycode/chord/context";
import type { WatchCall } from "@nycode/chord/watch";
import { describe, expect, it } from "vitest";
import { context, documentValues, flush, onValue, openTestSession } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import { createState, endOf, type Keys, KeysDoc, type State, StateDoc } from "./watches-test-support.ts";

describe("Session document watches", () => {
	it("never creates an absent document", async () => {
		const { session, storage } = openTestSession();
		const commits = storage.commits.length;
		expect(await session.watchDoc(StateDoc, context)).toBeUndefined();
		expect(storage.commits).toHaveLength(commits);
		expect(storage.mintCount).toBe(0);
	});

	it("keeps the acquisition revision until start, then delivers the commits since in one call", async () => {
		const { session, publications } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const initial = watch.value;
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await flush();
		const firstPublished = documentValues(publications.at(-1)!)[0]!;
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 2;
		}, context);
		await flush();
		const secondPublished = documentValues(publications.at(-1)!)[0]!;
		expect(watch.value).toBe(initial);

		let inline = true;
		const deliveries: Array<{ value: Readonly<State>; ops: unknown }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				expect(inline).toBe(false);
				expect(watch.value).toBe(value);
				deliveries.push({ value, ops });
			}),
		);
		inline = false;
		expect(deliveries).toHaveLength(0);
		await flush();
		// Both commits set `value`: folded, the second set replaces the first.
		expect(firstPublished.ops).toEqual([["s", ["value"], 1]]);
		expect(deliveries).toEqual([{ value: secondPublished.value, ops: secondPublished.ops }]);
		expect(deliveries[0]!.value).toBe(secondPublished.value);
		expect(initial?.value).toBe(0);

		// A listener that keeps up gets each commit's ops as published.
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 3;
		}, context);
		await flush();
		const thirdPublished = documentValues(publications.at(-1)!)[0]!;
		expect(deliveries).toHaveLength(2);
		expect(deliveries[1]!.value).toBe(thirdPublished.value);
		expect(deliveries[1]!.ops).toBe(thirdPublished.ops);
		await watch.stop();
	});

	it("serializes callbacks and folds the commits made while one is in flight into the next", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const entered = deferred();
		const release = deferred();
		const values: number[] = [];
		const batches: unknown[] = [];
		let active = 0;
		let maxActive = 0;
		watch.start(
			onValue(async ({ value, ops }) => {
				active++;
				maxActive = Math.max(maxActive, active);
				values.push(value.value);
				batches.push(ops);
				if (values.length === 1) {
					entered.resolve();
					await release.promise;
				}
				active--;
			}),
		);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await entered.promise;
		for (let value = 2; value <= 20; value++) {
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).value = value;
			}, context);
		}
		expect(values).toEqual([1]);
		release.resolve();
		await flush();
		expect(maxActive).toBe(1);
		expect(values).toEqual([1, 20]);
		expect(batches[1]).toEqual([["s", ["value"], 20]]);
		await watch.stop();
	});

	it("allows a listener to initiate a later Session commit", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const completed = deferred();
		const values: number[] = [];
		watch.start(
			onValue(async ({ value }) => {
				const current = value.value;
				values.push(current);
				if (current === 1) {
					await session.commit(async (tx) => {
						(await tx.doc(StateDoc)).value = 2;
					}, context);
				} else {
					completed.resolve();
				}
			}),
		);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await completed.promise;
		expect(values).toEqual([1, 2]);
		await watch.stop();
	});

	it("folds 101 pending commits of one field into one set", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		for (let value = 1; value <= 101; value++) {
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).value = value;
			}, context);
		}
		const deliveries: Array<{ value: number; ops: unknown }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				deliveries.push({ value: value.value, ops });
			}),
		);
		await flush();
		expect(deliveries).toEqual([{ value: 101, ops: [["s", ["value"], 101]] }]);
		await watch.stop();
	});

	it("replaces the root once more than 10,000 ops are pending after folding", async () => {
		const { session } = openTestSession();
		await session.commit((tx) => tx.doc(KeysDoc).then(() => undefined), context);
		const watch = (await session.watchDoc(KeysDoc, context))!;
		// Sets of distinct keys, in commits small enough to stay ops: 4,000 + 4,000 + 2,001 pending ops.
		for (const [from, to] of [
			[0, 4_000],
			[4_000, 8_000],
			[8_000, 10_001],
		] as const) {
			await session.commit(async (tx) => {
				const state = await tx.doc(KeysDoc);
				for (let index = from; index < to; index++) state.keys[`k${index}`] = index;
			}, context);
		}
		const deliveries: Array<{ value: Readonly<Keys>; ops: unknown }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				deliveries.push({ value, ops });
			}),
		);
		await flush();
		expect(deliveries).toEqual([{ value: watch.value, ops: [["r", watch.value]] }]);
		expect(Object.keys(watch.value.keys)).toHaveLength(10_001);
		await watch.stop();
	});

	it("never folds the in-flight frame into the next call", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const entered = deferred();
		const release = deferred();
		const deliveries: Array<{ value: number; ops: unknown }> = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				deliveries.push({ value: value.value, ops });
				if (deliveries.length === 1) {
					entered.resolve();
					await release.promise;
				}
			}),
		);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await entered.promise;
		for (let value = 2; value <= 102; value++) {
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).value = value;
			}, context);
		}
		release.resolve();
		await flush();
		expect(deliveries[0]!.value).toBe(1);
		expect(deliveries[1]).toEqual({ value: 102, ops: [["s", ["value"], 102]] });
		expect(deliveries).toHaveLength(2);
		await watch.stop();
	});

	it("folds a retirement into the pending commits' call, which reports it with the last value, and goes on", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		for (let value = 1; value <= 100; value++) {
			await session.commit(async (tx) => {
				(await tx.doc(StateDoc)).value = value;
			}, context);
		}
		const last = (await session.snapshot(StateDoc, context))!;
		await session.commit((tx) => tx.retireDoc(StateDoc), context);
		const changes: WatchCall<Readonly<State>>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await flush();
		expect(changes).toEqual([{ kind: "value", value: last, ops: [["s", ["value"], 100]], retired: true }]);
		expect((changes[0] as { value: unknown }).value).toBe(last);
		expect(watch.value).toBe(last);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 7;
		}, context);
		await flush();
		expect(changes[1]).toEqual({
			kind: "value",
			value: { ...last, value: 7 },
			ops: [["r", { ...last, value: 7 }]],
			retired: false,
		});
		await watch.stop();
	});

	it("delivers replayable structural no-op commits instead of suppressing them", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const initial = watch.value;
		await session.commit(async (tx) => {
			const state = await tx.doc(StateDoc);
			const first = state.items.shift()!;
			state.items.unshift(first);
		}, context);
		const newest = (await session.snapshot(StateDoc, context))!;
		expect(newest).not.toBe(initial);
		expect(newest).toEqual(initial);
		const batches: unknown[] = [];
		watch.start(
			onValue(async ({ value, ops }) => {
				expect(value).toBe(newest);
				batches.push(ops);
			}),
		);
		await flush();
		expect(batches).toHaveLength(1);
		expect((batches[0] as readonly unknown[]).length).toBeGreaterThan(0);
		await watch.stop();
	});

	it("preserves commit Context values without inheriting producer cancellation", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const key = createContextKey<string>("watch-test");
		const parentController = new AbortController();
		const commitContext = withContextValue(
			key,
			"newest-commit",
			withAbortSignal(parentController.signal, BACKGROUND_CONTEXT),
		);
		const entered = deferred();
		const release = deferred();
		let deliveryContext: Context | undefined;
		watch.start(async (_change, delivered) => {
			deliveryContext = delivered;
			entered.resolve();
			await release.promise;
		});
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, commitContext);
		await entered.promise;
		expect(deliveryContext!.value(key)).toBe("newest-commit");
		expect(deliveryContext!.abortSignal).toBeUndefined();
		parentController.abort("caller finished");
		const stopped = watch.stop();
		expect(await stopped).toEqual({ kind: "stopped" });
		expect(deliveryContext!.abortSignal).toBeUndefined();
		release.resolve();
	});

	it("keeps earlier immutable revisions stable", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const initial = watch.value;
		let delivered: Readonly<State> | undefined;
		watch.start(
			onValue(async ({ value }) => {
				delivered = value;
			}),
		);
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 1;
		}, context);
		await flush();
		expect(delivered).toBe(watch.value);
		expect(delivered).not.toBe(initial);
		expect(delivered?.retained).toBe(initial.retained);
		expect(initial.value).toBe(0);
		await watch.stop();
	});

	it("reports a change and a retirement in one commit as the retirement, with the value it was given before", async () => {
		const { session, storage } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const before = watch.value;
		const changes: WatchCall<Readonly<State>>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 5;
			await tx.retireDoc(StateDoc);
		}, context);
		await flush();
		// Storage got the change, then the retirement; the commit publishes the retirement only.
		expect(storage.commits.at(-1)!.map((write) => write.type)).toEqual(["document.change", "document.retire"]);
		expect(changes).toEqual([{ kind: "value", value: before, ops: [], retired: true }]);
		expect((changes[0] as { value: unknown }).value).toBe(before);
		await watch.stop();
	});

	it("follows its address across a retirement and a recreation in one commit, in one call", async () => {
		const { session } = await createState();
		const watch = (await session.watchDoc(StateDoc, context))!;
		const settled = endOf(watch);
		const changes: WatchCall<Readonly<State>>[] = [];
		watch.start(async (change) => {
			changes.push(change);
		});
		await session.commit(async (tx) => {
			await tx.retireDoc(StateDoc);
			(await tx.doc(StateDoc)).value = 10;
		}, context);
		await flush();
		const recreated = (await session.snapshot(StateDoc, context))!;
		expect(changes).toHaveLength(1);
		expect(changes[0]).toEqual({ kind: "value", value: recreated, ops: [["r", recreated]], retired: true });
		await session.commit(async (tx) => {
			(await tx.doc(StateDoc)).value = 11;
		}, context);
		await flush();
		expect(changes[1]).toEqual({ kind: "value", value: watch.value, ops: [["s", ["value"], 11]], retired: false });
		expect(watch.value.value).toBe(11);
		expect(settled.end).toBeUndefined();
		await watch.stop();
	});
});
