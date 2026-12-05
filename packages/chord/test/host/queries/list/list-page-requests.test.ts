// Page requests in the commit queue; split from `list.test.ts` for the 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { Host } from "../../../../src/host/index.ts";
import type { AnyHost } from "../../../../src/host/internal.ts";
import { ListWindow } from "../../../../src/host/lists/list-window.ts";
import type { SqliteValue } from "../../../../src/sqlite/index.ts";
import type { StagedWrite } from "../../../../src/store/commit-step/step.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { ReadRefresh } from "../../../../src/store/reads/reads.ts";
import type { KeyedChange } from "../../../../src/store/reads/skip.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	following,
	instancesOf,
} from "../../../support/observation.ts";
import { hosted, ids, nextCommitQueued, Screen, type StoreProbe } from "./list-fixtures.ts";

describe("page requests in the commit queue", () => {
	/** Counts the loads (a window's runs in the commit queue) that read, until `stop`. */
	const countLoads = () => {
		const fetch = Read.prototype.fetch;
		const counted = { loads: 0, stop: () => {} };
		Read.prototype.fetch = function (this: Read, ...args) {
			if (args[2]?.kind === "load") counted.loads++;
			return fetch.apply(this, args);
		};
		counted.stop = () => {
			Read.prototype.fetch = fetch;
		};
		return counted;
	};

	// Round 8 (Astra M1): the load queued for the first `more` took the second one too, though a delete was queued
	// between them; it read the second page before the delete (the list kept 3 and lost 2).
	it("a more asked after a delete was queued behind a waiting load takes its page after the delete", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		const parts = store.export(context);
		try {
			await parts.next();
			const first = screen.more(context);
			await flushed();
			const queued = nextCommitQueued(store);
			const deletion = rows.drop(4, context);
			await queued;
			const second = screen.more(context);
			await flushed();
			await parts.return?.(undefined);
			await Promise.all([first, deletion, second]);
			// The first page read [6, 5] before the delete; the second, after it, [3, 2].
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5, 3, 2]);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 8 (Astra M1): a `more` asked while the first load read queued nothing; the delete queued after it came
	// first, and the commit's run read the second page after the delete (an extra row 2).
	it("a more asked while a load reads takes its page before a delete queued after it", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		const reading = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		read!.fetch = async (...args) => {
			read!.fetch = fetch;
			const run = await fetch(...args);
			reading.resolve();
			await release.promise;
			return run;
		};
		try {
			const first = screen.more(context);
			await reading.promise;
			const second = screen.more(context);
			await flushed();
			const queued = nextCommitQueued(store);
			const deletion = rows.drop(4, context);
			await queued;
			release.resolve();
			await Promise.all([first, second, deletion]);
			// The second page [4, 3] was read before the delete, which then took 4 out.
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5, 3]);
		} finally {
			release.resolve();
			await close();
		}
	});

	it("two calls with nothing queued between them share one load", async () => {
		const { screen, store, close } = await hosted(2, 8);
		const parts = store.export(context);
		const counted = countLoads();
		try {
			await parts.next();
			const first = screen.more(context);
			await flushed();
			const second = screen.more(context);
			await flushed();
			await parts.return?.(undefined);
			await Promise.all([first, second]);
			expect([ids(screen.list.value), counted.loads]).toEqual([[8, 7, 6, 5, 4, 3], 1]);
		} finally {
			counted.stop();
			await parts.return?.(undefined);
			await close();
		}
	});

	// D77: anything queued after a waiting load closes it to later requests: the request after it gets a load of its
	// own behind that entry. After a commit, the commit's run takes it (the first test here); after an export or an
	// outbox switch its own load does. (Series and replays close it too: store.test.ts.)
	const between: [string, (store: ChordStore) => Promise<unknown>][] = [
		["an outbox switch", async (store) => store.setOutbox(true, context)],
		[
			"another export",
			async (store) => {
				const parts = store.export(context);
				return parts.next().then(() => parts.return?.(undefined));
			},
		],
	];
	for (const [what, enqueue] of between) {
		it(`a more asked after ${what} was queued behind a waiting load gets a load of its own`, async () => {
			const { screen, store, close } = await hosted(2, 8);
			const parts = store.export(context);
			const counted = countLoads();
			try {
				await parts.next();
				const first = screen.more(context);
				await flushed();
				const queued = enqueue(store);
				await flushed();
				const second = screen.more(context);
				await flushed();
				await parts.return?.(undefined);
				await Promise.all([first, queued, second]);
				expect([ids(screen.list.value), counted.loads]).toEqual([[8, 7, 6, 5, 4, 3], 2]);
			} finally {
				counted.stop();
				await parts.return?.(undefined);
				await close();
			}
		});
	}

	// Round 8 (Astra M2): a `more` asked from the failure call while the failed load had not returned joined it and
	// queued nothing: it never settled.
	it("a more asked from the watch's failure call gets a load of its own, which loads the failed page too", async () => {
		const { screen, store, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		let runs = 0;
		read!.fetch = async (...args) =>
			++runs === 1 ? { kind: "failed", error: new Error("one bad run") } : fetch(...args);
		const watch = await screen.list.watch(context);
		const retried = Promise.withResolvers<void>();
		watch.start(async (call) => {
			if (call.kind !== "failed") return;
			await screen.more(context);
			retried.resolve();
		});
		try {
			await expect(screen.more(context)).rejects.toThrow("one bad run");
			await retried.promise;
			expect([ids(screen.list.value), runs]).toEqual([[8, 7, 6, 5, 4, 3], 2]);
		} finally {
			watch.stop();
			await close();
		}
	});

	// Round 9 (Astra M1): the call asked after an export queued behind a commit resolved while that export still held the
	// queue: the commit's run took its request.
	it("a more asked after an export queued behind a commit waits for that export", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		const first = store.export(context);
		const second = store.export(context);
		try {
			await first.next();
			const queued = nextCommitQueued(store);
			const edited = rows.touch({ id: 8, at: 9 }, context);
			await queued;
			const holding = second.next();
			await flushed();
			let done = false;
			const more = screen.more(context).then(() => {
				done = true;
			});
			await flushed();
			await first.return?.(undefined);
			await edited;
			await holding;
			await flushed();
			expect([done, ids(screen.list.value)]).toEqual([false, [8, 7]]);
			await second.return?.(undefined);
			await more;
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		} finally {
			await first.return?.(undefined);
			await second.return?.(undefined);
			await close();
		}
	});

	// Round 9 (Astra M2, D86): a load queued before a failure ran after it rejected its call and healed the list with no
	// new request and no commit.
	it("a load queued for a call a failed load rejected takes nothing", async () => {
		const { screen, store, close } = await hosted(2, 8);
		const parts = store.export(context);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		let runs = 0;
		read!.fetch = async (...args) =>
			++runs === 1 ? { kind: "failed", error: new Error("one bad page") } : fetch(...args);
		try {
			await parts.next();
			const rejected = (call: Promise<null>) =>
				call.then(
					() => false,
					() => true,
				);
			const first = rejected(screen.more(context));
			await flushed();
			const switched = store.setOutbox(true, context);
			const second = rejected(screen.more(context));
			await flushed();
			await parts.return?.(undefined);
			expect(await Promise.all([first, second])).toEqual([true, true]);
			await switched;
			// Every load queued before has had its turn.
			await store.inLine(async () => {}).done;
			expect(runs).toBe(1);
			expect(() => screen.list.value).toThrow("one bad page");
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	it("a load queued for a call rejected by rows the mapping cannot read takes nothing", async () => {
		const probe: StoreProbe = { unmapped: 6 };
		const { screen, store, close } = await hosted(2, 8, undefined, probe);
		const parts = store.export(context);
		const watch = await screen.list.watch(context);
		// The failure's watcher makes the rows readable again, and asks for nothing.
		watch.start(async (call) => {
			if (call.kind === "failed") probe.unmapped = undefined;
		});
		try {
			await parts.next();
			const rejected = (call: Promise<null>) =>
				call.then(
					() => false,
					() => true,
				);
			const first = rejected(screen.more(context));
			await flushed();
			const switched = store.setOutbox(true, context);
			const second = rejected(screen.more(context));
			await flushed();
			await parts.return?.(undefined);
			expect(await Promise.all([first, second])).toEqual([true, true]);
			await switched;
			await store.inLine(async () => {}).done;
			expect(() => screen.list.value).toThrow("a row the mapping cannot read");
		} finally {
			watch.stop();
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 9 (Astra, should): a window's adoption looked for a queued load covering its requests by walking every queued
	// load: quadratic with two screens' interleaved loads. The newest queued load says it.
	for (const n of [8, 16]) {
		it(`finds whether a queued load covers its requests without walking two screens' ${n} queued loads`, async () => {
			const { screen, store, host, close } = await hosted(1, 2 * n);
			const other = await following(await host.get(Screen, { view: "second" }, context), "list");
			const parts = store.export(context);
			const calls: Promise<unknown>[] = [];
			const iterate = Set.prototype[Symbol.iterator];
			try {
				await parts.next();
				for (let i = 0; i < n; i++) {
					calls.push(screen.more(context));
					await flushed();
					calls.push(other.more(context));
					await flushed();
				}
				// Counts the queued loads visited through a set's iteration.
				let visits = 0;
				Set.prototype[Symbol.iterator] = function* (this: Set<unknown>) {
					for (const value of iterate.call(this)) {
						if (typeof value === "object" && value !== null && "upTo" in value && "from" in value) visits++;
						yield value;
					}
				} as typeof iterate;
				await parts.return?.(undefined);
				await Promise.all(calls);
				Set.prototype[Symbol.iterator] = iterate;
				expect([ids(screen.list.value).length, ids(other.list.value).length]).toEqual([n + 1, n + 1]);
				expect(visits).toBeLessThanOrEqual(2 * n);
			} finally {
				Set.prototype[Symbol.iterator] = iterate;
				await parts.return?.(undefined);
				await close();
			}
		});
	}

	// Round 10: a window's first load took a request whose own load waits behind a commit; that commit's whole run starts
	// from the first run and must take no fewer requests than it took (it read every row behind the end).
	it("a commit's whole run after a first load took a queued load's request reads no further than that request", async () => {
		const { screen, rows, store, close } = await hosted(2, 6);
		await rows.write(
			[15, 14, 13, 12, 11].map((id) => ({ put: { id, group: "b", touched: id } })),
			context,
		);
		const parts = store.export(context);
		const fetch = Read.prototype.fetch;
		const opening = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			if (this.what.kind === "window" && args[2].kind === "between") {
				Read.prototype.fetch = fetch;
				opening.resolve();
				await go.promise;
			}
			return fetch.apply(this, args);
		};
		try {
			await parts.next();
			// A bulk write: the window runs whole at its step.
			const queued = nextCommitQueued(store);
			const cleared = rows.clear("c", context);
			await queued;
			await screen.show("b", context);
			await opening.promise;
			// Asked before the first load read: it takes it; its own load is queued behind the bulk write.
			const more = screen.more(context);
			await flushed();
			go.resolve();
			await flushed();
			expect(ids(screen.list.value)).toEqual([15, 14, 13, 12]);
			await parts.return?.(undefined);
			await Promise.all([cleared, more]);
			expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[15, 14, 13, 12], true]);
		} finally {
			Read.prototype.fetch = fetch;
			go.resolve();
			await parts.return?.(undefined);
			await close();
		}
	});

	it("queues no second load for requests a queued load takes when a commit's run is adopted before it", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		const parts = store.export(context);
		const inLine = store.inLine.bind(store);
		let loads = 0;
		store.inLine = (work) => {
			loads++;
			return inLine(work);
		};
		try {
			await parts.next();
			// A commit the window follows (a loaded row touched to the top), queued before the request: its run is adopted
			// while the request is its queued load's, which reads the page after it; no other load is queued for it.
			const queued = nextCommitQueued(store);
			const touched = rows.touch({ id: 7, at: 70 }, context);
			await queued;
			const more = screen.more(context);
			await flushed();
			// Something queued after the load: a load queued now would be another.
			const switched = store.setOutbox(true, context);
			await parts.return?.(undefined);
			await Promise.all([more, touched, switched]);
			expect([ids(screen.list.value), loads]).toEqual([[7, 8, 6, 5], 1]);
		} finally {
			store.inLine = inLine;
			await parts.return?.(undefined);
			await close();
		}
	});

	/**
	 * Commits of another owner of the rows' table (the store's own object would wait for its earlier transaction):
	 * `sql` in the step, the keyed change the refresh follows, adopted in the host's batch.
	 */
	const writer = (store: ChordStore, host: Host) => {
		const table = [...store.reads.on("app.rows:rows")!][0]!.plan.table;
		const commit = (sql: string, params: SqliteValue[], kind: KeyedChange["kind"], id: number): Promise<number> => {
			const change: KeyedChange = {
				table,
				kind,
				key: { id },
				assigned: kind === "update" ? ["touched"] : undefined,
			};
			const refresh = new ReadRefresh(store.reads, [table], () => [change], context);
			const write: StagedWrite = {
				order: "write",
				apply: async (step) => {
					await step.executor.run(sql.replaceAll("$table", `"${table}"`), ...params);
					return [];
				},
			};
			const adopt = (): void => (host as unknown as AnyHost).batch.within(() => refresh.adopt(), context);
			return store.commit([write, refresh.write], { admit: () => true, adopt }, context);
		};
		return {
			touch: (id: number, touched: number) =>
				commit("UPDATE $table SET touched = ? WHERE id = ?", [touched, id], "update", id),
			drop: (id: number) => commit("DELETE FROM $table WHERE id = ?", [id], "delete", id),
		};
	};

	// Round 10 (Astra, D89): a failure and the commit that heals it, in one group or in two, give the same list: the load
	// queued for the request the failure rejected is suspended, still covers it, and reads at its place once a commit
	// healed the list (one group's later step cannot know an earlier step's adoption will fail).
	const failures = {
		"rows the mapping cannot read": (probe: StoreProbe, other: ReturnType<typeof writer>) => ({
			// Row 1 touched to the top: its row cannot be mapped; touched back behind the end, the list heals.
			fail: () => {
				probe.unmapped = 1;
				return other.touch(1, 100);
			},
			heal: () => other.touch(1, 0),
			error: "a row the mapping cannot read",
		}),
		"a failed run": (_probe: StoreProbe, other: ReturnType<typeof writer>, store: ChordStore) => ({
			fail: () => {
				const [read] = [...store.reads.on("app.rows:rows")!];
				const refresh = read!.refresh.bind(read);
				read!.refresh = async () => {
					read!.refresh = refresh;
					return { kind: "failed", error: new Error("a failed run") };
				};
				return other.touch(8, 9);
			},
			heal: () => other.touch(1, 1),
			error: "a failed run",
		}),
	};
	for (const [what, failure] of Object.entries(failures)) {
		for (const grouped of [true, false]) {
			it(`a request rejected by ${what} is read at its load's place once a commit healed the list (${grouped ? "one group" : "two groups"})`, async () => {
				const probe: StoreProbe = {};
				const { screen, store, host, close } = await hosted(2, 8, undefined, probe);
				const other = writer(store, host);
				const { fail, heal, error } = failure(probe, other, store);
				const first = store.export(context);
				const barrier = store.export(context);
				try {
					await first.next();
					// C1 fails the list at its adoption; C2 heals it.
					const failed = fail();
					if (!grouped) void store.setOutbox(true, context);
					const healed = heal();
					const held = barrier.next();
					await flushed();
					// Asked after the barrier was queued: its load is queued behind it; then C3 takes 6 out.
					const more = screen.more(context).then(
						() => "shown",
						(rejected: Error) => rejected.message,
					);
					await flushed();
					const dropped = other.drop(6);
					await first.return?.(undefined);
					await Promise.all([failed, healed, held]);
					expect(await more).toBe(error);
					// Healed, the page waits for its load behind the barrier.
					expect(ids(screen.list.value)).toEqual([8, 7]);
					await barrier.return?.(undefined);
					await dropped;
					await store.inLine(async () => {}).done;
					// The load read [6, 5] at its place; C3 then took 6 out.
					expect(ids(screen.list.value)).toEqual([8, 7, 5]);
				} finally {
					await first.return?.(undefined);
					await barrier.return?.(undefined);
					await close();
				}
			});
		}
	}

	it("a load suspended by a failure, resumed by a heal, is suspended again by a failure before its turn", async () => {
		const probe: StoreProbe = {};
		const { screen, store, host, close } = await hosted(2, 8, undefined, probe);
		const other = writer(store, host);
		const parts = store.export(context);
		const fetch = Read.prototype.fetch;
		let loads = 0;
		Read.prototype.fetch = function (this: Read, ...args) {
			if (args[2].kind === "load") loads++;
			return fetch.apply(this, args);
		};
		try {
			await parts.next();
			probe.unmapped = 1;
			// One group of another owner: row 1 to the top (its row cannot be mapped), back behind the end, to the top again.
			const writes = [other.touch(1, 100), other.touch(1, 0), other.touch(1, 100)];
			// Asked after them: its load is queued behind the group, which fails, heals and fails the list before it.
			const more = screen.more(context).then(
				() => "shown",
				(rejected: Error) => rejected.message,
			);
			await flushed();
			await parts.return?.(undefined);
			await Promise.all(writes);
			await store.inLine(async () => {}).done;
			expect([await more, loads]).toEqual(["a row the mapping cannot read", 0]);
			expect(() => screen.list.value).toThrow("a row the mapping cannot read");
		} finally {
			Read.prototype.fetch = fetch;
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 11 (D89): a request asked after a failure (here from the failure call) must not join the load the failure
	// suspended, though that load is still queued last: it would take nothing while the list stays failed.
	it("a more asked from the failure call while a suspended load is queued last gets a load of its own", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const refresh = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = refresh;
			return { kind: "failed", error: new Error("a failed run") };
		};
		const watch = await screen.list.watch(context);
		let retried: string | undefined;
		watch.start(async (call) => {
			if (call.kind !== "failed" || retried !== undefined) return;
			retried = "asked";
			retried = await screen.more(context).then(
				() => "shown",
				(rejected: Error) => rejected.message,
			);
		});
		const parts = store.export(context);
		try {
			await parts.next();
			// C, whose run fails; then a `more`, its load queued last behind C.
			const queued = nextCommitQueued(store);
			const touched = rows.touch({ id: 8, at: 9 }, context);
			await queued;
			const first = screen.more(context).then(
				() => "shown",
				(rejected: Error) => rejected.message,
			);
			await flushed();
			await parts.return?.(undefined);
			await touched;
			expect(await first).toBe("a failed run");
			await flushed();
			await store.inLine(async () => {}).done;
			await store.inLine(async () => {}).done;
			expect(retried).toBe("shown");
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5, 4, 3]);
		} finally {
			watch.stop();
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 11 (Astra): suspension forgot the load queued last; once a heal resumed it, the next request on the healed
	// list queued a second load though nothing was queued between them (two frames instead of D77's one).
	it("a request on the healed list joins the resumed load queued last: one load, one frame", async () => {
		const probe: StoreProbe = {};
		const { screen, store, host, close } = await hosted(2, 8, undefined, probe);
		const other = writer(store, host);
		const first = store.export(context);
		const barrier = store.export(context);
		const fetch = Read.prototype.fetch;
		let loads = 0;
		Read.prototype.fetch = function (this: Read, ...args) {
			if (args[2].kind === "load") loads++;
			return fetch.apply(this, args);
		};
		try {
			await first.next();
			// C1: row 1 to the top, its row cannot be mapped; C2: back behind the end, the list heals.
			probe.unmapped = 1;
			const failed = other.touch(1, 100);
			const healed = other.touch(1, 0);
			const held = barrier.next();
			await flushed();
			const asked = screen.more(context).then(
				() => "shown",
				(rejected: Error) => rejected.message,
			);
			await flushed();
			await first.return?.(undefined);
			await Promise.all([failed, healed, held]);
			expect(await asked).toBe("a row the mapping cannot read");
			expect(ids(screen.list.value)).toEqual([8, 7]);
			// Healed, A's load is resumed, still last and waiting: B, asked now, joins it.
			const watch = await screen.list.watch(context);
			const frames = changesOf(watch);
			const more = screen.more(context);
			await flushed();
			await barrier.return?.(undefined);
			await more;
			await delivered();
			expect(frames.map((call) => (call.kind === "value" ? ids(call.value) : call.kind))).toEqual([
				[8, 7, 6, 5, 4, 3],
			]);
			expect(loads).toBe(1);
			watch.stop();
		} finally {
			Read.prototype.fetch = fetch;
			await first.return?.(undefined);
			await barrier.return?.(undefined);
			await close();
		}
	});

	it("a group rolled back after a step's failed run suspends no load and rejects no call", async () => {
		const { screen, store, host, close } = await hosted(2, 8);
		const other = writer(store, host);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const refresh = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = refresh;
			return { kind: "failed", error: new Error("a failed run") };
		};
		const parts = store.export(context);
		try {
			await parts.next();
			// One group: a touch whose run fails, then a commit whose write throws: the group rolls back, each applies
			// again alone (the touch's run succeeds then), and nothing published the failure.
			const touched = other.touch(1, 1);
			const refused = store.commit(
				[
					{
						order: "write",
						apply: async () => {
							throw new Error("refused");
						},
					},
				],
				{ admit: () => true, adopt: () => {} },
				context,
			);
			// Asked after the group: its load comes after it, and nothing suspended it.
			const more = screen.more(context).then(
				() => "shown",
				(rejected: Error) => rejected.message,
			);
			await flushed();
			await parts.return?.(undefined);
			await touched;
			await expect(refused).rejects.toThrow("refused");
			expect(await more).toBe("shown");
			expect(ids(screen.list.value)).toEqual([8, 7, 6, 5]);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	it("keeps no closed window through the loads it queued behind an export", async () => {
		const { screen, rows, store, close } = await hosted(2, 8);
		await rows.write([{ put: { id: 20, group: "b", touched: 20 } }], context);
		const windows = instancesOf(ListWindow, "more");
		const parts = store.export(context);
		try {
			await parts.next();
			const asked = [screen.more(context)];
			await flushed();
			const queued = nextCommitQueued(store);
			const touched = rows.touch({ id: 1, at: 0 }, context);
			await queued;
			asked.push(screen.more(context));
			await flushed();
			// Two loads wait behind the export; the switch closes their window.
			await screen.show("b", context);
			await Promise.all(asked);
			// Both calls were the closed window's.
			expect(windows.map((window) => window.deref())).toEqual([windows[0]!.deref(), windows[0]!.deref()]);
			await expectCollected(...windows);
			await parts.return?.(undefined);
			await touched;
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});
});
