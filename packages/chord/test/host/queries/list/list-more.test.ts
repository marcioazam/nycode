// A list's `more`: the pages it asks for and what it shows meanwhile; split from `list.test.ts` for the 800-line
// limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { expectCollected, flushed } from "../../../support/observation.ts";
import { holdNextCommit } from "../../../support/stores.ts";
import { hosted, ids, storePlugin } from "./list-fixtures.ts";

describe("more", () => {
	// Round 5 (Astra 2): a page the mapping failed on saved its end but not its request; a provider reload then opened
	// through that end and asked the same page again.
	it("whose rows the mapping failed on is asked once by a provider reload, not twice", async () => {
		const { screen, host, plugins, close } = await hosted(2, 10, undefined, { unmapped: 8 });
		expect(ids(screen.list.value)).toEqual([10, 9]);
		await expect(screen.more(context)).rejects.toThrow("a row the mapping cannot read");
		await host.reload([storePlugin(), plugins.screen], context);
		await flushed();
		expect(ids(screen.list.value)).toEqual([10, 9, 8, 7]);
		await close();
	});

	// Round 5 (Astra 3): a last page the mapping fails on has no end; a second `more` resolved as if nothing followed.
	it("on a last page the mapping fails on rejects again", async () => {
		const { screen, close } = await hosted(2, 4, undefined, { unmapped: 2 });
		await expect(screen.more(context)).rejects.toThrow("a row the mapping cannot read");
		expect(() => screen.list.value).toThrow("a row the mapping cannot read");
		await expect(screen.more(context)).rejects.toThrow("a row the mapping cannot read");
		await close();
	});

	// Round 5 (Astra 3): a `more` asked while a new target's first run waited resolved (or lost its request) when that
	// run failed; it is the new window's request now, and the run that heals the list takes it.
	it("asked of a new target whose first run fails rejects, and the healing run loads its page", async () => {
		const { screen, rows, close } = await hosted(2, 6);
		await rows.write(
			[5, 4, 3, 2, 1].map((n) => ({ put: { id: 10 + n, group: "b", touched: n } })),
			context,
		);
		const fetch = Read.prototype.fetch;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read) {
			Read.prototype.fetch = fetch;
			entered.resolve();
			await release.promise;
			return { kind: "failed", error: new Error("the new target's first run") };
		};
		try {
			await screen.show("b", context);
			await entered.promise;
			const outcome = screen.more(context).then(
				() => "shown",
				(error: unknown) => (error as Error).message,
			);
			await flushed();
			release.resolve();
			expect(await outcome).toBe("the new target's first run");
			await rows.touch({ id: 15, at: 6 }, context);
			expect(ids(screen.list.value)).toEqual([15, 14, 13, 12]);
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	// Round 5: a `more` asked of a new target while its first run read: that run took no request (it read before),
	// so the window loads the page once it ran.
	it("asked of a new target while its first run reads loads its page once that run is adopted", async () => {
		const { screen, rows, close } = await hosted(2, 6);
		await rows.write(
			[5, 4, 3, 2, 1].map((n) => ({ put: { id: 10 + n, group: "b", touched: n } })),
			context,
		);
		const fetch = Read.prototype.fetch;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			Read.prototype.fetch = fetch;
			const run = await fetch.apply(this, args);
			entered.resolve();
			await release.promise;
			return run;
		};
		try {
			await screen.show("b", context);
			await entered.promise;
			const more = screen.more(context);
			await flushed();
			release.resolve();
			await more;
			expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[15, 14, 13, 12], true]);
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	// Round 5 (Astra 3): the new target's first run read its rows; the mapping failed on one, and the `more` resolved.
	it("asked of a new target whose first rows the mapping fails on rejects", async () => {
		const { screen, rows, close } = await hosted(2, 6, undefined, { unmapped: 12 });
		await rows.write(
			[2, 1].map((n) => ({ put: { id: 10 + n, group: "b", touched: n } })),
			context,
		);
		const fetch = Read.prototype.fetch;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			Read.prototype.fetch = fetch;
			const run = await fetch.apply(this, args);
			entered.resolve();
			await release.promise;
			return run;
		};
		try {
			await screen.show("b", context);
			await entered.promise;
			const outcome = screen.more(context).then(
				() => "shown",
				(error: unknown) => (error as Error).message,
			);
			await flushed();
			release.resolve();
			expect(await outcome).toBe("a row the mapping cannot read");
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	// Round 5 (Astra 3): a warm page whose load failed once; a second `more` loads both pages.
	it("after a rejected warm page loads both pages", async () => {
		const { screen, store, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		let calls = 0;
		read!.fetch = async (...args) => {
			if (++calls === 1) return { kind: "failed", error: new Error("one bad run") };
			return fetch(...args);
		};
		await expect(screen.more(context)).rejects.toThrow("one bad run");
		await screen.more(context);
		expect([ids(screen.list.value), calls]).toEqual([[8, 7, 6, 5, 4, 3], 2]);
		await close();
	});

	// Round 5 (Astra 4): a `more` asked again while the list healed from a failed commit's run rejected with that old
	// failure (the list was failed when it was asked) and never asked for its page. Round 9 (D86): the load queued for the
	// rejected call takes nothing; the next commit's run heals the list and takes its request.
	it("asked again while a commit heals the list from a failed run waits for its page", async () => {
		const { rows, screen, store, close } = await hosted(2, 8);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const paired = read!.plan.paired.bind(read!.plan);
		read!.plan.paired = () => {
			read!.plan.paired = paired;
			return { sql: "SELECT * FROM missing_once", params: [] };
		};
		const failing = holdNextCommit(store);
		const touched = rows.touch({ id: 8, at: 10 }, context);
		await failing.entered;
		const first = screen.more(context).then(
			() => "shown",
			(error: unknown) => (error as Error).message,
		);
		await flushed();
		failing.release();
		await touched;
		expect(await first).toContain("missing_once");
		expect(() => screen.list.value).toThrow("missing_once");
		const healing = holdNextCommit(store);
		const healed = rows.touch({ id: 1, at: 1 }, context);
		await healing.entered;
		const again = screen.more(context).then(
			() => "shown",
			(error: unknown) => (error as Error).message,
		);
		await flushed();
		healing.release();
		await healed;
		expect(await again).toBe("shown");
		expect(ids(screen.list.value)).toEqual([8, 7, 6, 5, 4, 3]);
		await close();
	});

	it("waiting while the arguments switch to ones the provider refuses rejects, and so does a later one", async () => {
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
			await flushed();
			expect(() => screen.list.value).toThrow(/args/);
			expect(await outcome).toMatch(/args/);
			await expect(screen.more(context)).rejects.toThrow(/args/);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});
	// Round 4 (Astra 3): the request was served before the rows were decoded; a mapping that throws on a loaded row
	// failed the list and `more` resolved.
	it("rejects when a row it loaded cannot be mapped; the list heals through its end", async () => {
		const { rows, screen, close } = await hosted(2, 6, undefined, { unmapped: 4 });
		expect(ids(screen.list.value)).toEqual([6, 5]);
		const outcome = await screen.more(context).then(
			() => "shown",
			(error: unknown) => (error as Error).message,
		);
		expect(outcome).toBe("a row the mapping cannot read");
		expect(() => screen.list.value).toThrow("a row the mapping cannot read");
		await rows.drop(4, context);
		expect(ids(screen.list.value)).toEqual([6, 5, 3]);
		await close();
	});

	// Round 4 (Astra 3): a `more` waiting for a new target's first run resolved when that run failed.
	it("waiting for a new target's first run rejects when that run fails", async () => {
		const { rows, screen, close } = await hosted(2, 6);
		await rows.write(
			[4, 3, 2, 1].map((n) => ({ put: { id: 10 + n, group: "b", touched: n } })),
			context,
		);
		const fetch = Read.prototype.fetch;
		const release = Promise.withResolvers<void>();
		Read.prototype.fetch = async function (this: Read, ...args) {
			if (this.what.kind !== "window" || args[2]?.kind === "step") return fetch.apply(this, args);
			Read.prototype.fetch = fetch;
			await release.promise;
			return { kind: "failed", error: new Error("the new target's first run") };
		};
		try {
			await screen.show("b", context);
			const outcome = screen.more(context).then(
				() => "resolved",
				(error: unknown) => (error as Error).message,
			);
			await flushed();
			release.resolve();
			expect(await outcome).toBe("the new target's first run");
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			await close();
		}
	});

	// Round 3 (Astra 2): a load that read the rows behind the end before a delete of one of them showed it.
	it("shows no row deleted while its load read: the load runs between commits", async () => {
		const { rows, screen, store, close } = await hosted(2, 4);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		const read_ = Promise.withResolvers<void>();
		const deliver = Promise.withResolvers<void>();
		read!.fetch = async (...args) => {
			const run = await fetch(...args);
			if (args[2]?.kind === "step") return run;
			read!.fetch = fetch;
			read_.resolve();
			await deliver.promise;
			return run;
		};
		try {
			const more = screen.more(context);
			await read_.promise;
			const dropped = rows.drop(2, context);
			await flushed();
			deliver.resolve();
			await Promise.all([more, dropped]);
			await flushed();
			// Either order (more then delete, delete then more) leaves these rows, the whole order.
			expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[4, 3, 1], false]);
		} finally {
			deliver.resolve();
			await close();
		}
	});

	// Round 3 (Astra 7): a load's run that was dropped (its window replaced while it read) stayed reachable, with the
	// rows it extended.
	it("keeps nothing of a load's run that was dropped", async () => {
		const { screen, store, close } = await hosted(50, 2000);
		for (let page = 0; page < 19; page++) await screen.more(context);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const fetch = read!.fetch.bind(read);
		const loaded = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		let dropped: WeakRef<object> | undefined;
		read!.fetch = async (...args) => {
			read!.fetch = fetch;
			const run = await fetch(...args);
			dropped = new WeakRef(run);
			loaded.resolve();
			await go.promise;
			return run;
		};
		try {
			const more = screen.more(context).catch(() => {});
			await loaded.promise;
			// Other arguments: the window the load extends is replaced, its run is dropped.
			await screen.show("b", context);
			go.resolve();
			await more;
			await flushed();
			expect(screen.list.value.rows).toHaveLength(0);
			await expectCollected(dropped!);
		} finally {
			go.resolve();
			await close();
		}
	});

	// Round 3 (Astra 6): a commit's run that failed released the waiting `more` as if its rows were shown.
	it("rejects with a failed run's error; its request stays, and the run that heals the list takes it", async () => {
		const { rows, screen, store, close } = await hosted(2, 6);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const follow = read!.refresh.bind(read);
		read!.refresh = async () => {
			read!.refresh = follow;
			return { kind: "failed", error: new Error("a failed run") };
		};
		const held = holdNextCommit(store);
		const touched = rows.touch({ id: 6, at: 8 }, context);
		await held.entered;
		const more = screen.more(context).then(
			() => "shown",
			(error: unknown) => (error as Error).message,
		);
		await flushed();
		held.release();
		await touched;
		expect(await more).toBe("a failed run");
		await flushed();
		// D86: the load queued for the rejected call takes nothing; the list stays failed until a new trigger.
		expect(() => screen.list.value).toThrow("a failed run");
		await rows.touch({ id: 1, at: 1 }, context);
		await flushed();
		expect([ids(screen.list.value), screen.list.value.moreAfter]).toEqual([[6, 5, 4, 3], true]);
		await close();
	});

	// Round 2 (Astra 7): a warm `more` read every loaded row again, then the page: quadratic over a scroll.
	it("reads only the next page and its witness beside no commit", async () => {
		const { screen, store, close } = await hosted(50, 2000);
		for (let page = 0; page < 19; page++) await screen.more(context);
		expect(screen.list.value.rows).toHaveLength(1000);
		const [read] = [...store.reads.on("app.rows:rows")!];
		const select = read!.plan.select.bind(read!.plan);
		const limits: number[] = [];
		read!.plan.select = (range) => {
			limits.push(range.limit);
			return select(range);
		};
		await screen.more(context);
		expect(screen.list.value.rows).toHaveLength(1050);
		expect(limits).toEqual([51]);
		await close();
	});

	// Round 2 (Astra 3): a switch's load still running when the next switch replaced it failed late; its error reached
	// the store's guard and stopped the store.
	it("of a window another switch replaced, failing late, is no failure of the store", async () => {
		const { rows, screen, store, close } = await hosted(2, 4);
		await rows.write([{ put: { id: 99, group: "c", touched: 10 } }], context);
		const fetch = Read.prototype.fetch;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let gate = true;
		Read.prototype.fetch = async function (this: Read, ...args) {
			const run = await fetch.apply(this, args);
			if (this.what.kind !== "window" || !gate) return run;
			gate = false;
			entered.resolve();
			await release.promise;
			throw new Error("a late failure of the old statement");
		};
		try {
			await screen.show("b", context);
			await entered.promise;
			await screen.show("c", context);
			// The replaced window's load fails late (aborted: no failure of the store); the new one's first load shows c.
			release.resolve();
			await flushed();
			expect(() => store.assertUsable()).not.toThrow();
			expect(ids(screen.list.value)).toEqual([99]);
			await rows.touch({ id: 1, at: 12 }, context);
			expect(ids(screen.list.value)).toEqual([99]);
		} finally {
			release.resolve();
			Read.prototype.fetch = fetch;
			await close();
		}
	});
});
