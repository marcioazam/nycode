// Lists over an ordered source of the owner's values (`self.ordered(attach, { project })`, ERNDL-1381; design §11
// "Lists over an ordered source"), the model test: the source's array holds records, kept in the order of their
// projections (a row's order fields are its record's and the viewer's marks) and spliced in place. A list over it shows
// what the same list over a plain source of the projected rows shows, through every change, `more`, kept end and
// restart; a projection changed by a mark is told as a splice of that record; the attachment's calls are typed by the
// owner's values, any values. (The source's, the window's and the list's own rules: `ordered-source.test.ts`,
// `ordered-window.test.ts`, `ordered-list.test.ts`.) The window's own projections (only the values it shows, the first
// past its end and a search's probes) are the last `describe`, moved from `ordered-window.test.ts` (800-line limit).

import { describe, expect, expectTypeOf, it } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import type { OrderedRows } from "../../../src/contracts/index.ts";
import type { FollowAttach, FollowAttachment, OrderedValueAttach, Self } from "../../../src/host/index.ts";
import { OrderedSource, type Projection } from "../../../src/host/ordered/ordered-source.ts";
import { OrderedWindow, type WindowFailure } from "../../../src/host/ordered/ordered-window.ts";
import { Batch } from "../../../src/state/internal.ts";
import { chordMetrics } from "../../../src/telemetry.ts";
import { expectCollected, flushed, following } from "../../support/observation.ts";
import { fixed, idsOf, type Row, Rows, Screen } from "../fixtures/worlds/ordered.ts";
import { generator, pairValues, projectedWorld, Records } from "../fixtures/worlds/records.ts";

describe("a list over the owner's records", () => {
	for (const seed of [3, 11, 29]) {
		it(`shows what the same list over the projected rows shows, through random changes, more and restarts (seed ${seed})`, async () => {
			const random = generator(seed);
			const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
			const w = await projectedWorld(3);
			const ids = [..."abcdefghijklmnop"];
			for (const id of ids.slice(0, 8)) w.records.put({ id, name: id });
			w.mirror();
			const screens = [await w.pair("one"), await w.pair("two")];
			await flushed();
			for (let at = 0; at < 120; at++) {
				const id = pick(ids);
				switch (pick(["put", "put", "drop", "mark", "mark", "more", "restart"] as const)) {
					case "put":
						w.records.put({ id, name: pick(["a", "f", "k", "p", "z"]) + id });
						break;
					case "drop":
						w.records.drop(id);
						break;
					case "mark":
						w.records.mark(id, random() < 0.5);
						break;
					case "more": {
						const screen = pick(screens);
						await screen.records.more(context);
						await screen.plain.more(context);
						break;
					}
					case "restart":
						await (random() < 0.5 ? w.restartSource() : w.restartScreens());
						break;
				}
				w.mirror();
				await flushed();
				for (const screen of screens) {
					const { records, plain } = pairValues(screen);
					expect(records, `seed ${seed}, step ${at}`).toEqual(plain);
				}
			}
			expect(w.errors).toEqual([]);
			await w.host.close(context);
		});
	}

	it("keeps every window exact when a mark changes a row's projection, told as a splice of its record", async () => {
		const w = await projectedWorld(2);
		for (const id of "abcde") w.records.put({ id, name: id });
		w.mirror();
		const [one, two] = [await w.pair("one"), await w.pair("two")];
		await two.records.more(context);
		await two.plain.more(context);
		await flushed();
		expect([idsOf(one.records.list.value), idsOf(two.records.list.value)]).toEqual(["ab", "abcd"]);
		// "a" hidden: its row sorts last now (shown rows first), behind both windows' ends.
		w.records.mark("a", true);
		w.mirror();
		await flushed();
		for (const pair of [one, two]) expect(pairValues(pair).records).toEqual(pairValues(pair).plain);
		expect([idsOf(one.records.list.value), idsOf(two.records.list.value)]).toEqual(["b", "bcd"]);
		// "d" hidden too, then "a" shown again: back in front.
		w.records.mark("d", true);
		w.records.mark("a", false);
		w.mirror();
		await flushed();
		for (const pair of [one, two]) expect(pairValues(pair).records).toEqual(pairValues(pair).plain);
		expect([idsOf(one.records.list.value), idsOf(two.records.list.value)]).toEqual(["ab", "abc"]);
		await w.host.close(context);
	});
});

describe("the attachment of an ordered source over the owner's values", () => {
	/** A value that is no JSON: a class with a method. */
	class Ticket {
		readonly id: string;
		constructor(id: string) {
			this.id = id;
		}
		label(): string {
			return this.id.toUpperCase();
		}
	}

	it("is typed by its values, any values: typed as a whole, or inline by its return type or project's parameter", () => {
		const declared: OrderedValueAttach<Ticket> = async (observer, ctx) => {
			const tickets = [new Ticket("t1")];
			observer.advance({ kind: "value", value: tickets, ops: [["p", [], 0, 0, tickets]], retired: false }, ctx);
			return { value: tickets, detach: () => {} };
		};
		const typed = (self: Self) =>
			self.ordered(declared, { project: (ticket) => ({ id: ticket.id, label: ticket.label() }) });
		const returning = (self: Self, ctx: Context) =>
			self.ordered(
				async (observer): Promise<FollowAttachment<readonly Ticket[]>> => {
					const tickets = [new Ticket("t1")];
					observer.advance({ kind: "value", value: tickets, ops: [["r", tickets]], retired: false }, ctx);
					return { value: tickets, detach: () => {} };
				},
				{ project: (ticket) => ({ id: ticket.id, label: ticket.label() }) },
			);
		const projecting = (self: Self, ctx: Context) =>
			self.ordered(
				async (observer) => {
					const tickets = [new Ticket("t1")];
					observer.advance(
						{ kind: "value", value: tickets, ops: [["p", [], 0, 0, tickets]], retired: false },
						ctx,
					);
					return { value: tickets, detach: () => {} };
				},
				{ project: (ticket: Ticket) => ({ id: ticket.id, label: ticket.label() }) },
			);
		for (const declare of [typed, returning, projecting]) {
			expectTypeOf(declare).returns.toEqualTypeOf<OrderedRows<{ id: string; label: string }>>();
		}
	});

	it("refuses calls of other values, a project of other values, and a projection that is no JSON", () => {
		const tickets = [new Ticket("t1")];
		const wrong: OrderedValueAttach<Ticket> = async (observer, ctx) => {
			// @ts-expect-error A string is no Ticket: a splice puts in the attachment's values.
			observer.advance({ kind: "value", value: tickets, ops: [["p", [], 0, 0, ["bad"]]], retired: false }, ctx);
			// @ts-expect-error The values whole are Tickets, not numbers.
			observer.advance({ kind: "value", value: [123], ops: [["r", [123]]], retired: false }, ctx);
			return { value: tickets, detach: () => {} };
		};
		const inline = (self: Self, ctx: Context) =>
			self.ordered(
				async (observer) => {
					const ops = [["p", [], 0, 0, ["bad"]]] as const;
					// @ts-expect-error A string is no Ticket, inline too (the values are `project`'s parameter's).
					observer.advance({ kind: "value", value: tickets, ops, retired: false }, ctx);
					return { value: tickets, detach: () => {} };
				},
				{ project: (ticket: Ticket) => ({ id: ticket.id }) },
			);
		const mismatched = (self: Self) =>
			self.ordered(
				// @ts-expect-error The attachment's values are Tickets: a project of strings does not take them.
				async (): Promise<FollowAttachment<readonly Ticket[]>> => ({ value: tickets, detach: () => {} }),
				{ project: (id: string) => ({ id }) },
			);
		const unrowed = (self: Self) =>
			self.ordered(wrong, {
				// @ts-expect-error A Ticket (a method in it) is no member row: the projection must make JSON.
				project: (ticket) => ticket,
			});
		for (const declare of [inline, mismatched, unrowed]) expectTypeOf(declare).toBeFunction();
	});
});

describe("projections of a source over the owner's values (ERNDL-1381)", () => {
	it("are made only for the records a window shows, the first past its end and a search's probes", async () => {
		const w = await projectedWorld(3);
		const ids = Array.from({ length: 1000 }, (_, at) => `r${String(at).padStart(4, "0")}`);
		for (const id of ids) w.records.put({ id, name: id });
		const screen = await following(await w.host.get(Screen, { view: "v", group: "records" }, context), "list");
		const { list } = screen;
		await flushed();
		// The first page: three records.
		expect([idsOf(list.value), w.projected()]).toEqual(["r0000r0001r0002", 3]);
		// A change behind the window projects nothing; one inside it projects the record put in.
		w.records.put({ id: "r0500", name: "r0500x" });
		await flushed();
		expect(w.projected()).toBe(3);
		w.records.put({ id: "r0001", name: "r0001x" });
		await flushed();
		expect([idsOf(list.value), w.projected()]).toEqual(["r0000r0001r0002", 4]);
		// A record put in right behind the window's last row: compared with the end, one projection, not shown.
		w.records.put({ id: "r0002a", name: "r0002a" });
		await flushed();
		expect([idsOf(list.value), w.projected()]).toEqual(["r0000r0001r0002", 5]);
		// A more: the next three.
		await screen.more(context);
		expect([list.value.rows.length, w.projected()]).toEqual([6, 8]);
		// The screens' restart opens through the kept end: its rows, and the probes of one binary search.
		const before = w.projected();
		await w.restartScreens();
		await flushed();
		const probes = w.projected() - before - 6;
		expect(probes).toBeGreaterThan(0);
		expect(probes).toBeLessThanOrEqual(Math.ceil(Math.log2(ids.length + 2)));
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});

	it("are one for a record moving up into the window, told as ascending splices, and none for one moving out", async () => {
		const w = await projectedWorld(3);
		const ids = Array.from({ length: 1000 }, (_, at) => `r${String(at).padStart(4, "0")}`);
		for (const id of ids) w.records.put({ id, name: id });
		const { list } = await following(await w.host.get(Screen, { view: "v", group: "records" }, context), "list");
		await flushed();
		const before = w.projected();
		// r0500 renamed to sort second: in at 1 first, then out at 501 behind the window; it joins before the kept end.
		w.records.put({ id: "r0500", name: "r0000a" });
		await flushed();
		expect([idsOf(list.value), w.projected() - before]).toEqual(["r0000r0500r0001r0002", 1]);
		// r0500 renamed to sort last: out of the window, in behind it; nothing projected.
		w.records.put({ id: "r0500", name: "r9999" });
		await flushed();
		expect([idsOf(list.value), w.projected() - before]).toEqual(["r0000r0001r0002", 1]);
		await w.host.close(context);
	});

	it("are the window's rows and a search's probes when a move up is told out first: no ascending splices", async () => {
		const w = await projectedWorld(3);
		const ids = Array.from({ length: 1000 }, (_, at) => `r${String(at).padStart(4, "0")}`);
		for (const id of ids) w.records.put({ id, name: id });
		const { list } = await following(await w.host.get(Screen, { view: "v", group: "records" }, context), "list");
		await flushed();
		const before = w.projected();
		w.records.outFirst = true;
		w.records.put({ id: "r0500", name: "r0000a" });
		await flushed();
		const projected = w.projected() - before;
		expect(idsOf(list.value)).toBe("r0000r0500r0001r0002");
		// The rows through its kept end, read whole: its four rows and the probes of one binary search.
		expect(projected).toBeGreaterThan(4);
		expect(projected).toBeLessThanOrEqual(4 + Math.ceil(Math.log2(ids.length + 2)));
		await w.host.close(context);
	});

	it("are held only for the rows windows show: the source keeps none, and what a comparison made goes", async () => {
		const w = await projectedWorld(3);
		const ids = Array.from({ length: 200 }, (_, at) => `r${String(at).padStart(4, "0")}`);
		for (const id of ids) w.records.put({ id, name: id });
		const { list } = await following(await w.host.get(Screen, { view: "v", group: "records" }, context), "list");
		await flushed();
		w.records.recording = true;
		// A comparison with the end (a record put in right behind the window), and a restart's search through it.
		w.records.put({ id: "r0002a", name: "r0002a" });
		await flushed();
		await w.restartScreens();
		await flushed();
		w.records.recording = false;
		const shown = new Set(list.value.rows.map(({ id }) => id));
		const unshown = w.records.made.filter(({ id }) => !shown.has(id)).map(({ row }) => row);
		expect(unshown.length).toBeGreaterThan(0);
		await expectCollected(...unshown);
		await w.host.close(context);
	});

	it("count each projection as it is made: a page that fails on its second row counts both", async () => {
		const w = await projectedWorld(3);
		for (const id of "abcdefg") w.records.put({ id, name: id });
		const screen = await following(await w.host.get(Screen, { view: "v", group: "records" }, context), "list");
		await flushed();
		const made = { before: w.records.calls, counted: w.projected() };
		w.records.refused.add("e");
		await expect(screen.more(context)).rejects.toThrow(/no row for e/);
		expect([w.records.calls - made.before, w.projected() - made.counted]).toEqual([2, 2]);
		await w.host.close(context);
	});

	it("shows a first page once it heals when its first page's projection threw", async () => {
		const records = new Records();
		for (const id of "bdfh") records.put({ id, name: id });
		records.refused.add("d");
		const batch = new Batch(() => {}, undefined);
		const owner = { label: "app.source", context, metrics: chordMetrics(undefined), report: () => {}, batch };
		const source = new OrderedSource(
			fixed(records.attach as FollowAttach<unknown[]>),
			owner,
			records.project as Projection,
		);
		const read = {
			kind: "ordered",
			provider: "app.source(g)",
			member: "rows",
			order: Rows.data,
			input: undefined,
		} as const;
		const failures: string[] = [];
		const failed = (_window: OrderedWindow, { error }: WindowFailure) => void failures.push((error as Error).message);
		const window = new OrderedWindow(
			source,
			read,
			{ kind: "pages", first: 2 },
			{ kind: "first" },
			0,
			{ shown() {}, failed, retired() {}, restarted() {} },
			context,
		);
		batch.within(() => window.open(), context);
		await flushed();
		expect([failures, window.rows]).toEqual([["no row for d"], undefined]);
		records.refused.delete("d");
		records.put({ id: "a", name: "a" });
		expect([idsOf({ rows: window.rows as Row[] }), window.moreAfter]).toEqual(["ab", true]);
		source.detach();
	});
});
