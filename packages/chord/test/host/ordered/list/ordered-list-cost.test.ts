// Lists over a link, their cost (op visits included), memory, a project that throws (ERNDL-1381) and a whole list
// (ERNDL-1411); split from `ordered-list.test.ts` for the 800-line limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { hostKind, listOf, local, method, remote } from "../../../../src/contracts/index.ts";
import { applyImmutable, type Op } from "../../../../src/delta/index.ts";
import {
	createHost,
	defineFacet,
	type FollowAttach,
	type FollowAttachment,
	type FollowObserver,
	type Host,
	type HostError,
} from "../../../../src/host/index.ts";
import { memoryLinkPair } from "../../../../src/link/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { transported } from "../../../support/links.ts";
import {
	valuesOf as callValues,
	changesOf,
	delivered,
	expectCollected,
	flushed,
	following,
	metered,
} from "../../../support/observation.ts";
import {
	idsOf,
	orderedWorld,
	Row,
	Runtime,
	row,
	rowsOf,
	Screen,
	Source,
	screenPlugin,
	slicesOf,
	sourcePlugin,
} from "../../fixtures/worlds/ordered.ts";
import { projectedWorld } from "../../fixtures/worlds/records.ts";
import { world } from "./ordered-list-fixtures.ts";

describe("over a link", () => {
	it("sends a remote list's frames as their splices", async () => {
		const Server = hostKind("server");
		const Board = remote("app.board", {
			version: 1,
			params: {},
			hostAddress: () => Server(),
			state: { list: listOf(Row) },
			methods: { more: method() },
		});
		const runtime = new Runtime(rowsOf("bcdef"));
		const errors: HostError[] = [];
		const server: Host = createHost({
			address: Server(),
			principal: { kind: "server" },
			onError: (e) => errors.push(e),
		});
		const board = defineFacet((h) =>
			h.serve(Board, (_params, _principal, self) => {
				const list = self.list("rows", self.get(Source, { group: "g" }).rows, { first: 3 });
				return { list: list.value, more: (ctx) => list.more(ctx) };
			}),
		);
		await server.load(
			[sourcePlugin(new Map([["g", runtime]]), { sources: 0, screens: 0 }), { name: "@test/board", facet: board }],
			context,
		);
		const client: Host = createHost({ onError: (error) => errors.push(error) });
		await client.load([], context);
		const [up, down] = memoryLinkPair();
		server.accept(up, { principal: { kind: "owner" } }, context);
		client.connect(down, { principal: { kind: "server" } }, context);
		const held = await following(await client.get(Board, {}, context), "list");
		await transported();
		expect(idsOf(held.list.value)).toBe("bcd");
		runtime.set([...runtime.rows, row("a"), row("z")]);
		await transported();
		expect(idsOf(held.list.value)).toBe("abcd");
		await held.more(context);
		await transported();
		expect([idsOf(held.list.value), held.list.value.moreAfter]).toEqual(["abcdefz", false]);
		expect(errors).toEqual([]);
		held.release();
		await client.close(context);
		await server.close(context);
	});
});

describe("cost", () => {
	it("copies no row and sends no frame for a change behind every window", async () => {
		const runtime = new Runtime(Array.from({ length: 200 }, (_, at) => row(`r${String(at).padStart(3, "0")}`)));
		const { telemetry, counts } = await metered();
		const errors: HostError[] = [];
		const counted = { sources: 0, screens: 0 };
		const host: Host = createHost({ telemetry, onError: (error) => errors.push(error) });
		await host.load([sourcePlugin(new Map([["g", runtime]]), counted), screenPlugin(50, counted)], context);
		const screens = await Promise.all(
			Array.from({ length: 30 }, async (_, at) =>
				following(await host.get(Screen, { view: `v${at}`, group: "g" }, context), "list"),
			),
		);
		const frames: number[] = [];
		for (const screen of screens) {
			(await screen.list.watch(context)).start(async () => void frames.push(1));
		}
		const copied = counts()["chord.ordered.rows_copied"] ?? 0;
		runtime.set([...runtime.rows, row("zzz")]);
		await delivered();
		expect(counts()["chord.ordered.rows_copied"] ?? 0).toBe(copied);
		expect(frames).toEqual([]);
		// Inside every window: each copies its 50 rows once and sends one frame.
		runtime.set([...runtime.rows, row("a")]);
		await delivered();
		expect((counts()["chord.ordered.rows_copied"] ?? 0) - copied).toBe(30 * 51);
		expect(frames).toHaveLength(30);
		expect(counts()["chord.ordered.attaches"]).toBe(1);
		await host.close(context);
	});
});

describe("cost: op visits", () => {
	it("reads a change's splices once at the source, each window only up to the first past it", async () => {
		const rows = Array.from({ length: 128 }, (_, at) => row(String(at).padStart(3, "0")));
		const runtime = new Runtime(rows);
		const w = await orderedWorld(new Map([["g", runtime]]), 2);
		await Promise.all(Array.from({ length: 10 }, (_, at) => w.screen(`v${at}`)));
		const after = [...runtime.rows];
		const ops: Op[] = [];
		// 62 splices, every one behind every window's end (rows 0 and 1 shown).
		for (let at = 4; at < 128; at += 2) {
			const changed = { ...after[at]!, name: `${after[at]!.name}a` };
			after[at] = changed;
			ops.push(["p", [], at, 1, [changed]]);
		}
		let visits = 0;
		const counted = new Proxy(ops, {
			get(target, key) {
				if (typeof key === "string" && /^\d+$/.test(key)) visits++;
				return Reflect.get(target, key);
			},
		});
		runtime.change(after, counted);
		await flushed();
		// One pass over the ops at the source; the windows walk the splices it made, not the ops.
		expect(visits).toBe(ops.length);
		await w.host.close(context);
	});

	it("slices the new rows once per run several ops brought, whatever the lists, and not for one op's rows", async () => {
		const before = rowsOf("agmqz");
		const [b, d, h, j, s1] = [rowsOf("bc"), rowsOf("de"), rowsOf("hi"), rowsOf("jk"), rowsOf("st")];
		// b and d touch (one run of two ops), h and j too; s alone.
		const ops: Op[] = [
			["p", [], 1, 0, b],
			["p", [], 3, 0, d],
			["p", [], 6, 0, h],
			["p", [], 8, 0, j],
			["p", [], 12, 0, s1],
		];
		const after = applyImmutable(before, ops) as Row[];
		const { rows: counted, slices } = slicesOf(after);
		const runtime = new Runtime(before);
		const w = await orderedWorld(new Map([["g", runtime]]), 1);
		const screens = await Promise.all(Array.from({ length: 8 }, (_, at) => w.screen(`v${at}`)));
		runtime.change(counted, ops);
		await delivered();
		expect(screens.map((screen) => idsOf(screen.list.value))).toEqual(Array(8).fill("a"));
		expect(slices).toEqual([
			[1, 5],
			[6, 10],
		]);
		await w.host.close(context);
	});

	it("compares one row per window for a run put in at the windows' end, behind it", async () => {
		const w = await world("abz", 2);
		const screens = await Promise.all(Array.from({ length: 10 }, (_, at) => w.screen(`v${at}`)));
		let reads = 0;
		const run = Array.from(
			{ length: 62 },
			(_, at) =>
				new Proxy(row(`c${String(at).padStart(3, "0")}`), {
					get(target, key, receiver) {
						if (key === "name") reads++;
						return Reflect.get(target, key, receiver);
					},
				}),
		);
		// 62 rows in, each at the next place: of the rows before, every one at 2, every window's length.
		const ops: Op[] = run.map((each, at) => ["p", [], 2 + at, 0, [each]]);
		const [a, b, z] = w.runtime.rows;
		w.runtime.change([a!, b!, ...run, z!], ops);
		await delivered();
		expect(screens.every((screen) => idsOf(screen.list.value) === "ab")).toBe(true);
		expect(reads).toBe(screens.length);
		await w.host.close(context);
	});
});

describe("memory", () => {
	it("lets go of a released screen's window and list; its source lets go of its runtime", async () => {
		const w = await world("abcd", 2);
		const screen = await w.screen("v");
		const list = new WeakRef(screen.list.value as object);
		screen.release();
		await flushed();
		await flushed();
		expect(w.runtime.attached).toEqual([]);
		await expectCollected(list);
		await w.host.close(context);
	});

	it("lets go of its closed host while a provider keeps an observer of an attachment that settled", async () => {
		const kept: FollowObserver<unknown>[] = [];
		let detaches = 0;
		const closedHost = async (attach: FollowAttach<Row[]>) => {
			const host = createHost({ onError: () => {} });
			const source = defineFacet((h) =>
				h.serve(Source, (_params, self) => ({ rows: self.ordered<Row>(attach), touch: async () => null })),
			);
			await host.load(
				[{ name: "@test/source", facet: source }, screenPlugin(2, { screens: 0, sources: 0 })],
				context,
			);
			await following(await host.get(Screen, { view: "v", group: "g" }, context), "list");
			await host.close(context);
			await flushed();
			return new WeakRef(host);
		};
		const host = await closedHost(async (observer) => {
			kept.push(observer);
			return { value: rowsOf("abc"), detach: () => void detaches++ };
		});
		expect([detaches, kept.length]).toEqual([1, 1]);
		// The observer holds its attachment's token, cut: neither the source nor anything of the host.
		await expectCollected(host);
		kept[0]!.end({ kind: "failed", error: "stale" });
	});

	it("lets go of a provider's source superseded while its own attachment is still pending", async () => {
		const host = createHost({ onError: () => {} });
		const made: WeakRef<object>[] = [];
		const screens = screenPlugin(2, { screens: 0, sources: 0 });
		const provider = (attach: FollowAttach<Row[]>) => ({
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_params, self) => {
					const source = self.ordered<Row>(attach);
					made.push(new WeakRef(source));
					return { rows: source, touch: async () => null };
				}),
			),
		});
		const rowsNow =
			(letters: string): FollowAttach<Row[]> =>
			async () => ({ value: rowsOf(letters), detach: () => {} });
		const gate = Promise.withResolvers<FollowAttachment<Row[]>>();
		let detaches = 0;
		await host.load([provider(rowsNow("abcd")), screens], context);
		const screen = await following(await host.get(Screen, { group: "g", view: "v" }, context), "list");
		// The second provider's attach answers a promise it settles later, keeping nothing of its observer.
		await host.reload([provider(() => gate.promise), screens], context);
		await flushed();
		const superseded = made.at(-1)!;
		await host.reload([provider(rowsNow("abce")), screens], context);
		await flushed();
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abce");
		// Its attachment has not settled: its settlement holds the attachment's token alone.
		await expectCollected(superseded);
		gate.resolve({ value: [], detach: () => void detaches++ });
		await flushed();
		expect(detaches).toBe(1);
		await host.close(context);
	});

	it("lets go of a retired provider's source while its successor's attachment is still pending", async () => {
		const runtime = new Runtime(rowsOf("abcdef"));
		const made: WeakRef<object>[] = [];
		const provider = () => ({
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_params, self) => {
					const rows = self.ordered<Row>(runtime.attach);
					made.push(new WeakRef(rows));
					return { rows, touch: async () => null };
				}),
			),
		});
		// The screens' plugin unchanged across the reload: only the provider restarts.
		const screens = screenPlugin(2, { sources: 0, screens: 0 });
		const host: Host = createHost({ onError: () => {} });
		await host.load([provider(), screens], context);
		const screen = await following(await host.get(Screen, { view: "v", group: "g" }, context), "list");
		const old = made.at(-1)!;
		const gate = Promise.withResolvers<void>();
		runtime.gate = gate.promise;
		await host.reload([provider(), screens], context);
		await flushed();
		expect(idsOf(screen.list.value)).toBe("ab");
		expect(runtime.attaches).toBe(2);
		await expectCollected(old);
		gate.resolve();
		await flushed();
		await host.close(context);
	});

	it("collects an ended provider attempt's source and its rows: a list's kept end holds neither", async () => {
		const runtime = new Runtime(rowsOf("abcd"));
		const made: WeakRef<object>[] = [];
		const provider = () => ({
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_params, self) => {
					const rows = self.ordered<Row>(runtime.attach);
					made.push(new WeakRef(rows));
					return { rows, touch: async () => null };
				}),
			),
		});
		const counts = { sources: 0, screens: 0 };
		const host: Host = createHost({ onError: () => {} });
		await host.load([provider(), screenPlugin(2, counts)], context);
		const screen = await following(await host.get(Screen, { view: "v", group: "g" }, context), "list");
		const first = made.at(-1)!;
		const rows = new WeakRef(runtime.rows);
		runtime.set(rowsOf("Aabcd"));
		await delivered();
		await host.reload([provider(), screenPlugin(2, counts)], context);
		await flushed();
		expect(idsOf(screen.list.value)).toBe("Aab");
		expect(first.deref()).not.toBe(made.at(-1)!.deref());
		await expectCollected(first, rows);
		await host.close(context);
	});
});

describe("a project that throws (ERNDL-1381)", () => {
	/** The messages of the host errors of `kind`. */
	const reports = (errors: readonly HostError[], kind: string) =>
		errors.filter((error) => error.kind === kind).map((error) => (error as { error: Error }).error.message);

	it("fails the list whose window it fills, keeping its last rows, reported once per episode; the next value heals it", async () => {
		const w = await projectedWorld(2);
		for (const id of "bdf") w.records.put({ id, name: id });
		const narrow = await following(await w.host.get(Screen, { view: "narrow", group: "records" }, context), "list");
		const wide = await w.host.get(Screen, { view: "wide", group: "records" }, context);
		const calls = changesOf(await wide.list.watch(context));
		await wide.more(context);
		await flushed();
		expect([idsOf(narrow.list.value), idsOf(wide.list.value)]).toEqual(["bd", "bdf"]);
		// "e", named to sort behind "f", enters only the wide window (the narrow one's splices stop before it): its
		// projection throws there, twice: one failure episode, one report.
		w.records.refused.add("e");
		w.records.put({ id: "e", name: "g" });
		w.records.put({ id: "e", name: "h" });
		await flushed();
		const told = callValues(calls);
		expect(told.at(-1)).toEqual({ failed: "no row for e" });
		expect(told.at(-2)).toMatchObject({ rows: [{ id: "b" }, { id: "d" }, { id: "f" }] });
		expect(idsOf(narrow.list.value)).toBe("bd");
		expect(reports(w.errors, "query_failed")).toEqual(["no row for e"]);
		// Fixed, the next value heals it, taken whole.
		w.records.refused.delete("e");
		w.records.put({ id: "a", name: "a" });
		await flushed();
		expect([idsOf(wide.list.value), idsOf(narrow.list.value)]).toEqual(["abdfe", "abd"]);
		// Throwing again is a new episode: reported again.
		w.records.refused.add("c");
		w.records.put({ id: "c", name: "i" });
		await flushed();
		expect(reports(w.errors, "query_failed")).toEqual(["no row for e", "no row for c"]);
		expect(reports(w.errors, "follow_failed")).toEqual([]);
		await w.host.close(context);
	});

	it("rejects a more whose page it fills and leaves the window as it was; the healed value reads its page", async () => {
		const w = await projectedWorld(2);
		for (const id of "bdfh") w.records.put({ id, name: id });
		const screen = await w.host.get(Screen, { view: "v", group: "records" }, context);
		const calls = changesOf(await screen.list.watch(context));
		await flushed();
		expect(idsOf(screen.list.value)).toBe("bd");
		w.records.refused.add("f");
		await expect(screen.more(context)).rejects.toThrow(/no row for f/);
		await flushed();
		// Its one call: the failure (no rows changed before it).
		expect(callValues(calls)).toEqual([{ failed: "no row for f" }]);
		w.records.refused.delete("f");
		w.records.put({ id: "a", name: "a" });
		await flushed();
		// The page asked while it failed is read by the value that heals it.
		expect(idsOf(screen.list.value)).toBe("abdfh");
		expect(reports(w.errors, "query_failed")).toEqual(["no row for f"]);
		await w.host.close(context);
	});

	it("leaves a source's failure to the source: reported once as its own, its lists quiet", async () => {
		const w = await projectedWorld(2);
		for (const id of "bdf") w.records.put({ id, name: id });
		const one = await following(await w.host.get(Screen, { view: "one", group: "records" }, context), "list");
		const two = await w.host.get(Screen, { view: "two", group: "records" }, context);
		const calls = changesOf(await two.list.watch(context));
		await flushed();
		w.records.fail(new Error("the view is down"));
		await flushed();
		expect(callValues(calls).at(-1)).toEqual({ failed: "the view is down" });
		expect(() => one.list.value).toThrow(/the view is down/);
		expect([reports(w.errors, "follow_failed"), reports(w.errors, "query_failed")]).toEqual([
			["the view is down"],
			[],
		]);
		await w.host.close(context);
	});
});

describe("a whole list (ERNDL-1411)", () => {
	/**
	 * The screens' plugin reading the whole list (`self.list(name, rows)`, no options); `handles` gets each list
	 * handle's keys. `Screen`'s `more` answers `null`: a whole list has none.
	 */
	function wholePlugin(handles: string[][] = []) {
		return {
			name: "@test/screen",
			facet: defineFacet((h) => {
				h.serve(Screen, ({ group }, self) => {
					const list = self.list("rows", self.get(Source, { group }).rows);
					// @ts-expect-error a whole list has no `more`
					void list.more;
					handles.push(Object.keys(list));
					return { list: list.value, more: async () => null };
				});
			}),
		};
	}

	/** A host serving group "g" over `rows` and whole screens of it. */
	async function wholeWorld(rows: Row[], handles?: string[][]) {
		const runtime = new Runtime(rows);
		const runtimes = new Map([["g", runtime]]);
		const errors: HostError[] = [];
		const counts = { sources: 0, screens: 0 };
		const host: Host = createHost({ onError: (error) => errors.push(error) });
		await host.load([sourcePlugin(runtimes, counts), wholePlugin(handles)], context);
		const screen = async (view: string) => following(await host.get(Screen, { view, group: "g" }, context), "list");
		return { runtime, runtimes, counts, errors, host, screen };
	}

	/** `count` rows named r000, r001, …: their order is their names'. */
	const numbered = (count: number): Row[] =>
		Array.from({ length: count }, (_, at) => row(`r${String(at).padStart(3, "0")}`));

	it("shows every row from its first value, moreAfter false, and its handle has no more", async () => {
		const handles: string[][] = [];
		const rows = numbered(200);
		const w = await wholeWorld(rows, handles);
		const screen = await w.screen("v");
		expect(screen.list.value).toEqual({ rows, moreAfter: false });
		expect(handles).toEqual([["value"]]);
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});

	it("takes every row that arrives, in front, between and behind", async () => {
		const w = await wholeWorld(rowsOf("bdf"));
		const screen = await w.screen("v");
		w.runtime.set([...w.runtime.rows, row("a"), row("c"), row("e"), row("z")]);
		await delivered();
		expect(screen.list.value).toEqual({ rows: rowsOf("abcdefz"), moreAfter: false });
		await w.host.close(context);
	});

	it("sends one frame per change: a row put in, a row's own diff, a row taken out", async () => {
		const w = await wholeWorld(rowsOf("abcdef"));
		const screen = await w.screen("v");
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.ops);
		});
		w.runtime.set([...w.runtime.rows, row("cc")]);
		await delivered();
		w.runtime.set(w.runtime.rows.map((each) => (each.id === "b" ? { ...each, name: "bb" } : each)));
		await delivered();
		w.runtime.set(w.runtime.rows.filter((each) => each.id !== "e"));
		await delivered();
		expect(frames).toEqual([
			[["p", ["rows"], 3, 0, [row("cc")]]],
			[["a", ["rows", 1, "name"], "b"]],
			[["p", ["rows"], 5, 1, []]],
		]);
		expect(screen.list.value.rows).toEqual([
			row("a"),
			{ ...row("b"), name: "bb" },
			row("c"),
			row("cc"),
			row("d"),
			row("f"),
		]);
		await w.host.close(context);
	});

	it("attaches its source only while read: unwatched no window, read again every row", async () => {
		const w = await wholeWorld(rowsOf("abc"));
		const screen = await w.host.get(Screen, { view: "v", group: "g" }, context);
		await flushed();
		expect(w.runtime.attaches).toBe(0);
		const watch = await screen.list.watch(context);
		watch.start(async () => {});
		expect([w.runtime.attaches, idsOf(screen.list.value)]).toEqual([1, "abc"]);
		await watch.stop();
		await flushed();
		await flushed();
		expect([w.runtime.attached, w.runtime.detaches]).toEqual([[], 1]);
		w.runtime.set(rowsOf("abcd"));
		const again = await screen.list.watch(context);
		again.start(async () => {});
		expect([w.runtime.attaches, idsOf(again.value as never)]).toEqual([2, "abcd"]);
		await w.host.close(context);
	});

	it("shows every row when its object's successor reads it whole after pages: the kept end is ignored", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcd", true]);
		await w.host.reload([w.plugins.source, wholePlugin()], context);
		await flushed();
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcdefgh", false]);
		w.runtime.set([...w.runtime.rows, row("z")]);
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abcdefghz");
		await w.host.close(context);
	});

	// Round 1 (Opus S1, Astra): the whole list's object kept "no end", and a paged successor opened through it with
	// every row.
	it("keeps no end: its object's successor reading pages opens a first page", async () => {
		const w = await wholeWorld(rowsOf("abcdefgh"));
		const screen = await w.screen("v");
		expect(screen.list.value).toEqual({ rows: rowsOf("abcdefgh"), moreAfter: false });
		expect(
			(await w.host.reload([sourcePlugin(w.runtimes, w.counts), screenPlugin(2, w.counts)], context)).failed,
		).toEqual([]);
		await flushed();
		expect(screen.list.value).toEqual({ rows: rowsOf("ab"), moreAfter: true });
		await screen.more(context);
		expect(screen.list.value).toEqual({ rows: rowsOf("abcd"), moreAfter: true });
		await w.host.close(context);
	});

	it("forgets an end paged code kept before it: pages, whole, then pages again is a first page", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		await w.host.reload([w.plugins.source, wholePlugin()], context);
		await flushed();
		expect(idsOf(screen.list.value)).toBe("abcdefgh");
		await w.host.reload([w.plugins.source, screenPlugin(2, w.counts)], context);
		await flushed();
		expect(screen.list.value).toEqual({ rows: rowsOf("ab"), moreAfter: true });
		await w.host.close(context);
	});

	// Round 2 (Astra must): the end paged code kept was forgotten only once the whole list published a value; one
	// never followed left it to the next paged successor.
	it("forgets an end paged code kept from its declaration, also never followed: a paged successor opens a first page", async () => {
		const Panel = local("app.panel", {
			version: 1,
			params: {},
			members: { overview: listOf(Row), details: listOf(Row), more: method() },
		});
		const runtime = new Runtime(rowsOf("abcdefgh"));
		const source = sourcePlugin(new Map([["g", runtime]]), { sources: 0, screens: 0 });
		// The same named list, paged in the watched overview, or whole in the details nobody watches.
		const panels = (whole: boolean) => ({
			name: "@test/panel",
			facet: defineFacet((h) =>
				h.serve(Panel, (_params, self) => {
					const rows = self.get(Source, { group: "g" }).rows;
					const none = constant({ rows: [] as Row[], moreAfter: false });
					if (whole) return { overview: none, details: self.list("rows", rows).value, more: async () => null };
					const list = self.list("rows", rows, { first: 2 });
					return { overview: list.value, details: none, more: (ctx) => list.more(ctx) };
				}),
			),
		});
		const host: Host = createHost({ onError: () => {} });
		await host.load([source, panels(false)], context);
		const panel = await following(await host.get(Panel, {}, context), "overview");
		await panel.more(context);
		expect(panel.overview.value).toEqual({ rows: rowsOf("abcd"), moreAfter: true });
		expect((await host.reload([source, panels(true)], context)).failed).toEqual([]);
		await flushed();
		expect([panel.state.value.kind, panel.overview.value.rows, runtime.attached]).toEqual(["live", [], []]);
		expect((await host.reload([source, panels(false)], context)).failed).toEqual([]);
		await flushed();
		expect(panel.overview.value).toEqual({ rows: rowsOf("ab"), moreAfter: true });
		await host.close(context);
	});

	it("keeps its rows while its source failed; the next value heals it whole", async () => {
		const w = await wholeWorld(rowsOf("abcd"));
		const screen = await w.screen("v");
		const calls: string[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			calls.push(call.kind);
		});
		w.runtime.fail(new Error("index down"));
		await delivered();
		expect([calls, w.errors.map((error) => error.kind)]).toEqual([["failed"], ["follow_failed"]]);
		w.runtime.set(rowsOf("Xabcdz"));
		await delivered();
		expect(screen.list.value).toEqual({ rows: rowsOf("Xabcdz"), moreAfter: false });
		expect(calls).toEqual(["failed", "value"]);
		await w.host.close(context);
	});

	it("shows every row of its provider's successor, switching in one frame", async () => {
		const w = await wholeWorld(rowsOf("abcd"));
		const screen = await w.screen("v");
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.ops);
		});
		const gate = Promise.withResolvers<void>();
		w.runtime.gate = gate.promise;
		await w.host.reload([sourcePlugin(w.runtimes, w.counts), wholePlugin()], context);
		await flushed();
		expect(idsOf(screen.list.value)).toBe("abcd");
		w.runtime.rows = rowsOf("Aabcdz");
		gate.resolve();
		await flushed();
		await delivered();
		expect(screen.list.value).toEqual({ rows: rowsOf("Aabcdz"), moreAfter: false });
		expect(frames).toHaveLength(1);
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});
});
