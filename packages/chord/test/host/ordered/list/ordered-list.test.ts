// Lists over an ordered source (`self.list(name, ref.rows, { first })`, `ordered-list.ts`; ERNDL-1317, design §11
// "Lists over an ordered source"): a reference's ordered member's rows from the start through one end, kept by the
// provider in memory. Rows arriving in front and between join, behind the end they do not; `more` reads the source's
// rows at its call; `moreAfter` is exact; a paused list lets its source go; the list's object and the provider restart
// through the kept end; a failure keeps the last rows and the next value heals; screens of one provider share one
// source; a list over the object's own source and a re-exposed ordered member are refused. Over a source of the owner's
// values (ERNDL-1381), a `project` that throws fails the lists it was making rows for, as a list's mapping. Over a
// changing input (ERNDL-1399), a new input starts the window again from a first page within the same list. A whole list
// (ERNDL-1411, no options) shows every row from its first value, with no end and no `more`.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { listOf, local, method, ordered, str } from "../../../../src/contracts/index.ts";
import { applyImmutable, type Op } from "../../../../src/delta/index.ts";
import { createHost, defineFacet, type Host } from "../../../../src/host/index.ts";
import { OrderedList } from "../../../../src/host/ordered/ordered-list.ts";
import type { ReferenceOrdered } from "../../../../src/host/ordered/ordered-member.ts";
import { Batch } from "../../../../src/state/internal.ts";
import { delivered, fakeTimers, flushed, following, metered } from "../../../support/observation.ts";
import {
	idsOf,
	orderedWorld,
	Row,
	Rows,
	Runtime,
	row,
	rowsOf,
	Screen,
	Source,
	screenPlugin,
	sourcePlugin,
} from "../../fixtures/worlds/ordered.ts";
import { world } from "./ordered-list-fixtures.ts";

describe("rows through one end", () => {
	it("shows a first page and joins rows in front and between, not behind the end", async () => {
		const w = await world("bdfhj", 3);
		const screen = await w.screen("v");
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["bdf", true]);
		w.runtime.set([...w.runtime.rows, row("a"), row("e"), row("g"), row("z")]);
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abdef");
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});

	it("loses a row only when it left the source or moved behind the end", async () => {
		const w = await world("abcdef", 4);
		const screen = await w.screen("v");
		w.runtime.set(rowsOf("abdef"));
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abd");
		w.runtime.set([row("a"), row("b"), { ...row("d"), name: "zz" }, row("e"), row("f")]);
		await delivered();
		expect(idsOf(screen.list.value)).toBe("ab");
		await w.host.close(context);
	});

	it("takes in a row put in where a removal across the end stopped, as a change of split splices tells it", async () => {
		const w = await world("abcd", 2);
		const screen = await w.screen("v");
		const aa = row("aa");
		const ops: Op[] = [
			["p", [], 1, 2, []],
			["p", [], 1, 0, [aa]],
		];
		const after = [row("a"), aa, row("d")];
		expect(applyImmutable(w.runtime.rows, ops)).toEqual(after);
		w.runtime.change(after, ops);
		await delivered();
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["aaa", true]);
		await w.host.close(context);
	});

	it("takes a change whole when a splice is followed by another op kind or an overlapping splice", async () => {
		const w = await world("abcde", 2);
		const screen = await w.screen("v");
		for (const op of [
			["s", [0, "name"], "A"],
			["p", [], 0, 1, [row("0")]],
		] as Op[]) {
			const ops: Op[] = [["p", [], 4, 1, [row("z")]], op];
			const after = applyImmutable(w.runtime.rows, ops) as Row[];
			w.runtime.change(after, ops);
			await delivered();
			expect(screen.list.value.rows).toEqual(after.slice(0, 2));
		}
		await w.host.close(context);
	});

	it("sends one frame per change, the splices and a changed row's own diff", async () => {
		const w = await world("abcdef", 3);
		const screen = await w.screen("v");
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.ops);
		});
		w.runtime.set([...w.runtime.rows, row("Ab")]);
		await delivered();
		w.runtime.set(w.runtime.rows.map((each) => (each.id === "b" ? { ...each, name: "bb" } : each)));
		await delivered();
		// Two calls in one turn are one batch: one frame.
		w.runtime.set([...w.runtime.rows, row("A")]);
		w.runtime.set(w.runtime.rows.filter((each) => each.id !== "a"));
		await delivered();
		expect(frames).toEqual([
			[["p", ["rows"], 0, 0, [row("Ab")]]],
			[["a", ["rows", 2, "name"], "b"]],
			[
				["p", ["rows"], 0, 0, [row("A")]],
				["p", ["rows"], 2, 1, []],
			],
		]);
		await w.host.close(context);
	});

	it("knows exactly whether rows follow: moreAfter turns with the rows behind the end", async () => {
		const w = await world("abcd", 2);
		const screen = await w.screen("v");
		expect(screen.list.value.moreAfter).toBe(true);
		w.runtime.set(rowsOf("ab"));
		await delivered();
		expect(screen.list.value.moreAfter).toBe(false);
		w.runtime.set(rowsOf("abz"));
		await delivered();
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", true]);
		await w.host.close(context);
	});
});

describe("more", () => {
	it("reads the next page from the source's rows now, the end gone when none follows", async () => {
		const w = await world("abcdefg", 3);
		const screen = await w.screen("v");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcdef");
		// A row arriving behind the end now joins the window it falls in.
		w.runtime.set([...w.runtime.rows, row("dd")]);
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abcdddef");
		await screen.more(context);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcdddefg", false]);
		// Showing every row now: a row behind joins.
		w.runtime.set([...w.runtime.rows, row("z")]);
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abcdddefgz");
		// Nothing to extend: answered at once.
		expect(await screen.more(context)).toBeNull();
		await w.host.close(context);
	});

	it("serves two calls in one turn with two pages, each resolving once its rows show", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await Promise.all([screen.more(context), screen.more(context)]);
		expect(idsOf(screen.list.value)).toBe("abcdef");
		await w.host.close(context);
	});
});

describe("demand", () => {
	it("attaches the source only while a list reads it, and opens a first page when read again", async () => {
		const w = await world("abcdef", 2);
		const screen = await w.host.get(Screen, { view: "v", group: "g" }, context);
		await flushed();
		expect(w.runtime.attaches).toBe(0);
		const watch = await screen.list.watch(context);
		watch.start(async () => {});
		expect(w.runtime.attaches).toBe(1);
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		await watch.stop();
		await flushed();
		await flushed();
		expect(w.runtime.attached).toEqual([]);
		const again = await screen.list.watch(context);
		again.start(async () => {});
		expect(idsOf(again.value as never)).toBe("ab");
		expect(w.runtime.attaches).toBe(2);
		await w.host.close(context);
	});

	it("answers a paused list's more with null and asks nothing: read again, it is a first page (D3)", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.host.get(Screen, { view: "v", group: "g" }, context);
		const watch = await screen.list.watch(context);
		watch.start(async () => {});
		await screen.more(context);
		await watch.stop();
		await flushed();
		await flushed();
		expect(w.runtime.attached).toEqual([]);
		expect(await screen.more(context)).toBeNull();
		expect(await screen.more(context)).toBeNull();
		const again = await screen.list.watch(context);
		again.start(async () => {});
		expect(idsOf(again.value as never)).toBe("ab");
		await w.host.close(context);
	});

	it("answers a more with null at once on a list paused in its provider's gap: followed again, a first page (D3)", async () => {
		const runtime = new Runtime(rowsOf("abcdefgh"));
		const [opening, opened] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const provider = (slow: boolean) => ({
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_params, self) => {
					// The successor waits in its open: the list's window retired with the old attempt, a gap.
					if (slow) {
						self.open(
							async () => {
								opening.resolve();
								await opened.promise;
								return null;
							},
							() => {},
						);
					}
					return { rows: self.ordered<Row>(runtime.attach), touch: async () => null };
				}),
			),
		});
		const screens = screenPlugin(2, { sources: 0, screens: 0 });
		const host: Host = createHost({ onError: () => {} });
		await host.load([provider(false), screens], context);
		const screen = await host.get(Screen, { view: "v", group: "g" }, context);
		const watch = await screen.list.watch(context);
		watch.start(async () => {});
		await flushed();
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		const reloaded = host.reload([provider(true), screens], context);
		await opening.promise;
		await flushed();
		await watch.stop();
		await flushed();
		await flushed();
		let answered = false;
		const more = screen.more(context).then(() => {
			answered = true;
		});
		await delivered();
		expect(answered, "a paused list's more answers at once").toBe(true);
		opened.resolve();
		await reloaded;
		await more;
		const again = await screen.list.watch(context);
		again.start(async () => {});
		await flushed();
		await delivered();
		expect(idsOf(again.value as never), "followed again: a first page").toBe("ab");
		await again.stop();
		await host.close(context);
	});

	it("shares one source between the screens of one provider object, a window each", async () => {
		const { context: counting, counts } = await metered();
		const runtime = new Runtime(rowsOf("abcdef"));
		const other = new Runtime(rowsOf("xyz"));
		const runtimes = new Map([
			["g", runtime],
			["h", other],
		]);
		const w = await orderedWorld(runtimes, 2);
		const screens = await Promise.all(Array.from({ length: 30 }, (_, at) => w.screen(`v${at}`)));
		const third = await w.screen("w", "h");
		expect(runtime.attaches).toBe(1);
		expect(other.attaches).toBe(1);
		expect(w.counts.sources).toBe(2);
		await screens[0]!.more(context);
		expect(idsOf(screens[0]!.list.value)).toBe("abcd");
		expect(idsOf(screens[1]!.list.value)).toBe("ab");
		expect(idsOf(third.list.value)).toBe("xy");
		void counting;
		void counts;
		await w.host.close(context);
	});
});

describe("restarts", () => {
	it("opens the list's object's successor through the kept end, exactly", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		w.runtime.set(rowsOf("abdefgh"));
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abd");
		const factories = w.counts.screens;
		await w.host.reload([w.plugins.source, screenPlugin(2, w.counts)], context);
		await flushed();
		// Staging's rehearsal and the successor.
		expect(w.counts.screens).toBe(factories + 2);
		expect(idsOf(screen.list.value)).toBe("abd");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abdef");
		await w.host.close(context);
	});

	it("opens a first page when its object's successor reads another provider object of the same type", async () => {
		const runtimes = new Map([
			["g", new Runtime(rowsOf("abcdef"))],
			["h", new Runtime(rowsOf("bcdefg"))],
		]);
		const w = await orderedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		const toH = {
			name: "@test/screen",
			facet: defineFacet((h) =>
				h.serve(Screen, (_params, self) => {
					const list = self.list("rows", self.get(Source, { group: "h" }).rows, { first: 2 });
					return { list: list.value, more: (ctx) => list.more(ctx) };
				}),
			),
		};
		await w.host.reload([w.plugins.source, toH], context);
		await flushed();
		expect(runtimes.get("h")!.attaches).toBe(1);
		expect(idsOf(screen.list.value)).toBe("bc");
		await w.host.close(context);
	});

	it("opens a first page when its object's successor reads another ordered member of the same provider", async () => {
		const Pair = local("app.pair", { version: 1, params: {}, members: { rows: Rows, others: Rows } });
		const rows = new Runtime(rowsOf("abcdef"));
		const others = new Runtime(rowsOf("abcdef"));
		const reading = (member: "rows" | "others") => ({
			name: "@test/screen",
			facet: defineFacet((h) =>
				h.serve(Screen, (_params, self) => {
					const list = self.list("rows", self.get(Pair, {})[member], { first: 2 });
					return { list: list.value, more: (ctx) => list.more(ctx) };
				}),
			),
		});
		const pair = {
			name: "@test/pair",
			facet: defineFacet((h) =>
				h.serve(Pair, (_params, self) => ({
					rows: self.ordered<Row>(rows.attach),
					others: self.ordered<Row>(others.attach),
				})),
			),
		};
		const host: Host = createHost({ onError: () => {} });
		await host.load([pair, reading("rows")], context);
		const screen = await following(await host.get(Screen, { view: "v", group: "g" }, context), "list");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		await host.reload([pair, reading("others")], context);
		await flushed();
		expect(others.attaches).toBe(1);
		expect(idsOf(screen.list.value)).toBe("ab");
		await host.close(context);
	});

	it("keeps an end that went with no row behind it across its object's restart: rows behind join after it", async () => {
		const w = await world("abcd", 2);
		const screen = await w.screen("v");
		w.runtime.set(rowsOf("ab"));
		await delivered();
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", false]);
		// Nothing behind the end: no frame, the end goes.
		await screen.more(context);
		await w.host.reload([w.plugins.source, screenPlugin(2, w.counts)], context);
		await flushed();
		w.runtime.set(rowsOf("abz"));
		await delivered();
		expect(idsOf(screen.list.value)).toBe("abz");
		await w.host.close(context);
	});

	it("keeps the rows while its provider restarts, serves a more asked meanwhile, and switches in one frame", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.ops);
		});
		const gate = Promise.withResolvers<void>();
		w.runtime.gate = gate.promise;
		const reloaded = w.host.reload([sourcePlugin(w.runtimes, w.counts), w.plugins.screen], context);
		await reloaded;
		await flushed();
		expect(w.runtime.attaches).toBe(2);
		expect(idsOf(screen.list.value)).toBe("ab");
		const asked = screen.more(context);
		w.runtime.rows = [row("A"), ...w.runtime.rows];
		gate.resolve();
		await asked;
		expect(idsOf(screen.list.value)).toBe("Aabcd");
		expect(frames).toHaveLength(1);
		expect(w.runtime.attached).toHaveLength(1);
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});
});

describe("restarts of both", () => {
	it("opens the successors' list through the kept end once the new source has rows, in one frame", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.ops);
		});
		const gate = Promise.withResolvers<void>();
		w.runtime.gate = gate.promise;
		await w.host.reload([sourcePlugin(w.runtimes, w.counts), screenPlugin(2, w.counts)], context);
		await flushed();
		expect(idsOf(screen.list.value)).toBe("abcd");
		w.runtime.rows = [...rowsOf("Aabc"), ...rowsOf("defgh")];
		gate.resolve();
		await flushed();
		await delivered();
		expect(idsOf(screen.list.value)).toBe("Aabcd");
		expect(frames).toHaveLength(1);
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});

	it("activates a successor whose wanted list waits for its source's first rows only once they came", async () => {
		const w = await world("abcdef", 2);
		const screen = await w.screen("v");
		const gate = Promise.withResolvers<void>();
		w.runtime.gate = gate.promise;
		const states: string[] = [];
		const watching = await screen.state.watch(context);
		watching.start(async (call) => {
			if (call.kind === "value") states.push(call.value.kind);
		});
		await w.host.reload([sourcePlugin(w.runtimes, w.counts), screenPlugin(2, w.counts)], context);
		await flushed();
		// The list's holder follows it: the successor opens it at its reader step and waits there.
		expect(screen.state.value.kind).toBe("loading");
		gate.resolve();
		await flushed();
		await delivered();
		expect(screen.state.value.kind).toBe("live");
		expect(states.at(-1)).toBe("live");
		expect(idsOf(screen.list.value)).toBe("ab");
		await watching.stop();
		await w.host.close(context);
	});

	it("opens a first page when the member's order changed", async () => {
		const RowsDown = ordered(Row, { key: ["id"], order: ["hidden", "name"], direction: "desc" });
		const SourceV2 = local("app.source", {
			version: 2,
			params: { group: str() },
			members: { rows: RowsDown, touch: method() },
		});
		const ScreenV2 = local("app.screen", {
			version: 2,
			params: { view: str(), group: str() },
			members: { list: listOf(Row), more: method() },
		});
		const w = await world("abcdef", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		const down = new Runtime();
		down.rows = rowsOf("fedcba");
		const plugins = [
			{
				name: "@test/source",
				facet: defineFacet((h) =>
					h.serve(SourceV2, (_params, self) => ({
						rows: self.ordered<Row>(down.attach),
						touch: async () => null,
					})),
				),
			},
			{
				name: "@test/screen",
				facet: defineFacet((h) =>
					h.serve(ScreenV2, ({ group }, self) => {
						const list = self.list("rows", self.get(SourceV2, { group }).rows, { first: 2 });
						return { list: list.value, more: (ctx) => list.more(ctx) };
					}),
				),
			},
		];
		await w.host.reload(plugins, context);
		const next = await following(await w.host.get(ScreenV2, { view: "v", group: "g" }, context), "list");
		expect(idsOf(next.list.value)).toBe("fe");
		screen.release();
		await w.host.close(context);
	});
});

describe("failures", () => {
	fakeTimers();

	it("keeps its rows while its source failed; a more with an end rejects and its page is read at the heal", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		const calls: string[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			calls.push(call.kind);
		});
		w.runtime.fail(new Error("index down"));
		await vi.advanceTimersByTimeAsync(0);
		expect(calls).toEqual(["failed"]);
		expect(w.errors.map((error) => error.kind)).toEqual(["follow_failed"]);
		await expect(screen.more(context)).rejects.toThrow("index down");
		w.runtime.set(rowsOf("Xabcdefgh"));
		await vi.advanceTimersByTimeAsync(0);
		// Through the end (X, a, b) and the page the rejected call asked.
		expect(idsOf(screen.list.value)).toBe("Xabcd");
		expect(calls).toEqual(["failed", "value"]);
		await w.host.close(context);
	});

	it("reads a more asked after its provider's successor failed to attach behind the kept end, at the heal", async () => {
		const w = await world("abcdefgh", 2);
		const screen = await w.screen("v");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		w.runtime.refuse = "reject";
		await w.host.reload([sourcePlugin(w.runtimes, w.counts), w.plugins.screen], context);
		await vi.advanceTimersByTimeAsync(0);
		await expect(screen.more(context)).rejects.toThrow("the index is down");
		w.runtime.refuse = "no";
		await vi.advanceTimersByTimeAsync(1_000);
		expect(idsOf(screen.list.value)).toBe("abcdef");
		await w.host.close(context);
	});

	it("rejects a more on a list whose path failed (no window to read), as the SQL list does", async () => {
		const w = await world("abcd", 2);
		const ref = await w.host.get(Source, { group: "g" }, context);
		const kept = {
			name: "rows",
			pages: { kind: "pages", first: 2 } as const,
			memory: { memory: { kind: "none" } as const },
			serving: () => true,
		};
		const owner = { label: "app.screen", report: () => {} };
		const list = new OrderedList(
			new Batch(() => {}, undefined),
			owner,
			ref.rows as unknown as ReferenceOrdered,
			kept,
		);
		// What a reader does when its path failed (the provider failed or ended): the list fails, its windows closed.
		list.fail(new Error("the provider broke"), context);
		await expect(list.more(context)).rejects.toThrow("the provider broke");
		list.detach(new Error("ended"));
		await w.host.close(context);
	});

	it("rejects a more at once on a failed list without an end", async () => {
		const w = await world("ab", 5);
		const screen = await w.screen("v");
		w.runtime.fail(new Error("index down"));
		await vi.advanceTimersByTimeAsync(0);
		await expect(screen.more(context)).rejects.toThrow("index down");
		await w.host.close(context);
	});

	it("attaches again after the backoff when its attachment failed, healing the lists", async () => {
		const runtime = new Runtime(rowsOf("abcd"));
		runtime.refuse = "reject";
		const w = await orderedWorld(new Map([["g", runtime]]), 2);
		const screen = await w.host.get(Screen, { view: "v", group: "g" }, context);
		const watch = screen.list.watch(context).then(
			() => "opened",
			(error: Error) => error.message,
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(await watch).toBe("the index is down");
		expect(w.errors.map((error) => error.kind)).toEqual(["follow_failed"]);
		const held = following(screen, "list");
		runtime.refuse = "no";
		await vi.advanceTimersByTimeAsync(1_000);
		await held;
		expect(idsOf(screen.list.value)).toBe("ab");
		await w.host.close(context);
	});
});
