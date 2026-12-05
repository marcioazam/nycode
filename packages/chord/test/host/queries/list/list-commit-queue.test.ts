// A list and the commit queue, and its requests across windows; split from `list.test.ts` for the 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { ListWindow } from "../../../../src/host/lists/list-window.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { expectCollected, flushed, following, instancesOf } from "../../../support/observation.ts";
import { hosted, ids, Screen, storePlugin } from "./list-fixtures.ts";

describe("the commit queue", () => {
	// Round 4 (Fable): a window's first load waited in the commit queue; an export holding the queue (a session's
	// snapshot upload) kept every object with a list from going live until it ended (`readyTimeout`).
	it("a list opens while an export holds the commit queue; its more waits for the export", async () => {
		const { store, host, screen, close } = await hosted(2, 6);
		const parts = store.export(context);
		expect((await parts.next()).value?.kind).toBe("manifest");
		const other = await following(await host.get(Screen, { view: "w" }, context, { readyTimeout: 1_000 }), "list");
		expect([ids(other.list.value), other.list.value.moreAfter]).toEqual([[6, 5], true]);
		let loaded = false;
		const more = screen.more(context).then(() => {
			loaded = true;
		});
		await flushed();
		expect([loaded, ids(screen.list.value)]).toEqual([false, [6, 5]]);
		await parts.return?.(undefined);
		await more;
		expect(ids(screen.list.value)).toEqual([6, 5, 4, 3]);
		await close();
	});

	// Round 4 (Astra 2): a commit queued after a `more`'s load joined a group queued before it and ran first: a delete
	// asked after the `more` was applied before its page was read, and the page ended elsewhere.
	it("a commit queued after a more's load runs after it: a later delete is applied to the loaded page", async () => {
		const { screen, rows, store, close } = await hosted(2, 6);
		const parts = store.export(context);
		await parts.next();
		const inLine = store.inLine.bind(store);
		const queued = Promise.withResolvers<void>();
		store.inLine = (work) => {
			store.inLine = inLine;
			const turn = inLine(work);
			queued.resolve();
			return turn;
		};
		try {
			const earlier = store.commit(
				[{ order: "write", apply: async () => [] }],
				{ admit: () => true, adopt: () => {} },
				context,
			);
			const more = screen.more(context);
			await queued.promise;
			const dropped = rows.drop(4, context);
			await flushed();
			await parts.return?.(undefined);
			await Promise.all([earlier, more, dropped]);
			// `more` read 4 and 3, then 4 left.
			expect(ids(screen.list.value)).toEqual([6, 5, 3]);
		} finally {
			store.inLine = inLine;
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 4 (Astra 4): the windows of switches made while an export held the queue stayed reachable through their
	// queued loads until the export ended.
	it("keeps no window another switch replaced while an export holds the queue", async () => {
		const { screen, store, close } = await hosted(2, 6);
		const windows = instancesOf(ListWindow, "open");
		const parts = store.export(context);
		try {
			await parts.next();
			for (let n = 0; n < 16; n++) await screen.show(`g${n}`, context);
			await flushed();
			expect(windows).toHaveLength(16);
			screen.release();
			await flushed();
			await expectCollected(...windows.slice(0, -1));
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});
	// Round 5 (Astra 5): a window whose `more` waited in the queue behind an export stayed reachable through that queued
	// turn after a switch replaced it, until the export ended.
	it("keeps no window replaced while its more waited behind an export", async () => {
		const { screen, rows, store, close } = await hosted(2, 6);
		await rows.write(
			[4, 3, 2, 1].map((n) => ({ put: { id: 10 + n, group: "b", touched: n } })),
			context,
		);
		const windows = instancesOf(ListWindow, "more");
		const parts = store.export(context);
		const inLine = store.inLine.bind(store);
		let queued = Promise.withResolvers<void>();
		store.inLine = (work) => {
			const turn = inLine(work);
			queued.resolve();
			return turn;
		};
		try {
			await parts.next();
			for (let n = 0; n < 16; n++) {
				queued = Promise.withResolvers<void>();
				const more = screen.more(context);
				await queued.promise;
				await screen.show(n % 2 === 0 ? "b" : "a", context);
				await more;
				await flushed();
			}
			expect(windows).toHaveLength(16);
			screen.release();
			await flushed();
			await expectCollected(...windows);
		} finally {
			store.inLine = inLine;
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 5 (Astra, should): a new window's first load reads once, outside the queue; the commit queued before it
	// that touches its rows follows it by key, no second full read.
	it("a switch's first load reads once while an export holds the queue; the commit behind it follows by key", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		await rows.write([{ put: { id: 10, group: "b", touched: 10 } }], context);
		const parts = store.export(context);
		const fetch = Read.prototype.fetch;
		const fetched: string[] = [];
		try {
			await parts.next();
			const commit = store.commit.bind(store);
			const queued = Promise.withResolvers<void>();
			store.commit = (...args) => {
				store.commit = commit;
				const done = commit(...args);
				queued.resolve();
				return done;
			};
			const touched = rows.touch({ id: 10, at: 11 }, context);
			await queued.promise;
			Read.prototype.fetch = async function (this: Read, ...args) {
				if (this.what.kind === "window") fetched.push(args[2]?.kind === "step" ? "step" : "load");
				return fetch.apply(this, args);
			};
			await screen.show("b", context);
			await flushed();
			await parts.return?.(undefined);
			await touched;
			await store.settled();
			expect([ids(screen.list.value), screen.list.value.rows[0]?.touched, fetched]).toEqual([[10], 11, ["load"]]);
		} finally {
			Read.prototype.fetch = fetch;
			await parts.return?.(undefined);
			await close();
		}
	});
});

describe("requests across windows", () => {
	/** Rows 15 to 11 of group "b", touched at their id. */
	const bRows = (rows: Awaited<ReturnType<typeof hosted>>["rows"]) =>
		rows.write(
			[15, 14, 13, 12, 11].map((id) => ({ put: { id, group: "b", touched: id } })),
			context,
		);

	/** Holds the next run of any read once it read its rows, until `release`. */
	const holdNextRun = () => {
		const fetch = Read.prototype.fetch;
		const entered = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			Read.prototype.fetch = fetch;
			const run = await fetch.apply(this, args);
			entered.resolve();
			await go.promise;
			return run;
		};
		return {
			entered: entered.promise,
			release: () => {
				go.resolve();
				Read.prototype.fetch = fetch;
			},
		};
	};

	// Round 6 (Astra 1): requests were counted for the whole list and restored by the kept end: one asked of a pending
	// B extended A when the arguments went back to A.
	it("asked of a pending window is dropped when the list reads another read: A, then B, then A", async () => {
		const { screen, rows, close } = await hosted(2, 6);
		await bRows(rows);
		const held = holdNextRun();
		try {
			await screen.show("b", context);
			await held.entered;
			const more = screen.more(context);
			await flushed();
			await screen.show("a", context);
			await more;
			held.release();
			await flushed();
			expect(ids(screen.list.value)).toEqual([6, 5]);
		} finally {
			held.release();
			await close();
		}
	});

	// Round 6 (Astra 1): a provider restart with the same query before B's first frame dropped B's request (the kept end
	// was A's).
	it("asked of a pending window stays its read's across a provider restart before that window ran", async () => {
		const { screen, host, plugins, rows, close } = await hosted(2, 6);
		await bRows(rows);
		const held = holdNextRun();
		try {
			await screen.show("b", context);
			await held.entered;
			const more = screen.more(context);
			await flushed();
			await host.reload([storePlugin(), plugins.screen], context);
			await more;
			held.release();
			await flushed();
			expect(ids(screen.list.value)).toEqual([15, 14, 13, 12]);
		} finally {
			held.release();
			await close();
		}
	});

	// Round 6 (Astra 1): B's first rows could not be mapped (the call rejected); a provider reload that fixes the mapping
	// healed B to its first page only.
	it("rejected on a pending window's rows stays its read's through the provider reload that heals it", async () => {
		const { screen, host, plugins, rows, close } = await hosted(2, 6, undefined, { unmapped: 15 });
		await bRows(rows);
		const held = holdNextRun();
		try {
			await screen.show("b", context);
			await held.entered;
			const outcome = screen.more(context).then(
				() => "shown",
				(error: unknown) => (error as Error).message,
			);
			await flushed();
			held.release();
			expect(await outcome).toBe("a row the mapping cannot read");
			await host.reload([storePlugin(), plugins.screen], context);
			await flushed();
			expect(ids(screen.list.value)).toEqual([15, 14, 13, 12]);
		} finally {
			held.release();
			await close();
		}
	});

	// Round 6 (Astra 3, Fable S1): refused arguments rejected the waiting call and dropped its request; the same read
	// back again showed no more rows. The request stays for a window of the same read.
	it("rejected by refused arguments stays for the same read when the arguments come back", async () => {
		const { screen, store, close } = await hosted(2, 6);
		const parts = store.export(context);
		try {
			await parts.next();
			const outcome = screen.more(context).then(
				() => "shown",
				(error: unknown) => (error as Error).message,
			);
			await flushed();
			await screen.show("refused", context);
			expect(await outcome).toMatch(/args/);
			await screen.show("a", context);
			await parts.return?.(undefined);
			await flushed();
			expect(ids(screen.list.value)).toEqual([6, 5, 4, 3]);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 7 (Astra M3): `more` calls ran one after another, each choosing its window when its turn came: two calls
	// asked of A while an export held the queue were A's and B's once the arguments switched to B, and B loaded a page
	// nobody asked of it.
	it("asked twice of A while a load waits are A's: a switch to B drops both", async () => {
		const { screen, rows, store, close } = await hosted(2, 6);
		await bRows(rows);
		const parts = store.export(context);
		try {
			await parts.next();
			const asked = [screen.more(context), screen.more(context)];
			await flushed();
			await screen.show("b", context);
			await flushed();
			await parts.return?.(undefined);
			await Promise.all(asked);
			await flushed();
			expect(ids(screen.list.value)).toEqual([15, 14]);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	it("asked twice of A while a load waits stay A's through refused arguments: both pages load when A comes back", async () => {
		const { screen, store, close } = await hosted(2, 6);
		const parts = store.export(context);
		try {
			await parts.next();
			const outcomes = [screen.more(context), screen.more(context)].map((call) =>
				call.then(
					() => "shown",
					(error: unknown) => (error as Error).message,
				),
			);
			await flushed();
			await screen.show("refused", context);
			expect((await Promise.all(outcomes)).every((outcome) => /args/.test(outcome))).toBe(true);
			await screen.show("a", context);
			await parts.return?.(undefined);
			await flushed();
			expect(ids(screen.list.value)).toEqual([6, 5, 4, 3, 2, 1]);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 6 (Astra 2): a `more` asked while the provider restarted was counted as the retired window's; the successor's
	// other order dropped it.
	it("asked while the provider restarts is the successor's, whatever it reads", async () => {
		const { screen, host, plugins, close } = await hosted(2, 6);
		const opening = Promise.withResolvers<void>();
		const open = Promise.withResolvers<void>();
		try {
			const successor = storePlugin("asc", {
				declare: (self) =>
					self.open(
						async () => {
							opening.resolve();
							await open.promise;
							return null;
						},
						() => {},
					),
			});
			const reloaded = host.reload([successor, plugins.screen], context);
			await opening.promise;
			const more = screen.more(context);
			await flushed();
			open.resolve();
			await reloaded;
			await more;
			await flushed();
			expect(ids(screen.list.value)).toEqual([1, 2, 3, 4]);
		} finally {
			open.resolve();
			await close();
		}
	});

	// Round 6 (Astra 4): a `more` asked while a new window's first run read the whole target waited for a load behind
	// an export, though its list already showed everything.
	it("asked while a window's first run reads every row resolves when it shows them, export or not", async () => {
		const { screen, rows, store, close } = await hosted(2, 6);
		await rows.write([{ put: { id: 11, group: "b", touched: 11 } }], context);
		const parts = store.export(context);
		const held = holdNextRun();
		try {
			await parts.next();
			await screen.show("b", context);
			await held.entered;
			let done = false;
			const more = screen.more(context).then(() => {
				done = true;
			});
			await flushed();
			held.release();
			await flushed();
			const shown = [ids(screen.list.value), screen.list.value.moreAfter, done];
			await parts.return?.(undefined);
			await more;
			expect(shown).toEqual([[11], false, true]);
		} finally {
			held.release();
			await parts.return?.(undefined);
			await close();
		}
	});
});
