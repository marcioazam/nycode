// Lists over a changing input (ERNDL-1399) and what a list refuses; split from `ordered-list.test.ts` for the
// 800-line limit.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { listOf, local, method, type OrderedRows, str } from "../../../../src/contracts/index.ts";
import {
	createHost,
	defineFacet,
	type FollowAttachment,
	type FollowObserver,
	type Host,
	type HostError,
	type OrderedValueObserver,
} from "../../../../src/host/index.ts";
import { ListRequests, type OrderedRead } from "../../../../src/host/lists/list-requests.ts";
import { expectCollected, fakeTimers, flushed, following, metered } from "../../../support/observation.ts";
import {
	idsOf,
	orderedWorld,
	Row,
	Rows,
	Runtime,
	rowsOf,
	Screen,
	Searched,
	SearchScreen,
	Source,
	screenPlugin,
	searchedPlugin,
	searchedWorld,
	searchScreenPlugin,
} from "../../fixtures/worlds/ordered.ts";
import { world } from "./ordered-list-fixtures.ts";

/** A runtime that makes a new array of its rows for each attachment (`made`) and keeps every observer (`kept`). */
class Fresh extends Runtime {
	readonly made: WeakRef<object>[] = [];
	readonly kept: FollowObserver<unknown>[] = [];

	override readonly attach = async (observer: FollowObserver<unknown>): Promise<FollowAttachment<Row[]>> => {
		this.kept.push(observer);
		const rows = [...this.rows];
		this.made.push(new WeakRef(rows));
		return { value: rows, detach: () => {} };
	};
}

/** Runtimes by the words searched: "" the start, each other one a runtime of its own. */
function searches(byWords: Record<string, string>): Map<string, Runtime> {
	return new Map(Object.entries(byWords).map(([words, rows]) => [words, new Runtime(rowsOf(rows))]));
}

describe("over a changing input (ERNDL-1399)", () => {
	fakeTimers();

	it("starts a list that showed every row again at a first page of the new input, the rest reachable", async () => {
		// Astra's repro: every row loaded, then a search whose rows all sort before the old end.
		const runtimes = searches({ "": "abcdefgh", same: "abcdef" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		for (let at = 0; at < 4; at++) await screen.more(context);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcdefgh", false]);
		await screen.search("same", context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", true]);
		await screen.more(context);
		await screen.more(context);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcdef", false]);
		// Back to the start: a first page of it, not the end it had.
		await screen.search("", context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", true]);
		expect(w.errors).toEqual([]);
		await w.host.close(context);
	});

	it("shows the rows of the input before until the new input's first value, then switches in one frame", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.more(context);
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(call.value);
		});
		const gate = Promise.withResolvers<void>();
		runtimes.get("x")!.gate = gate.promise;
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), frames]).toEqual(["abcd", []]);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(frames).toEqual([{ rows: rowsOf("wx"), moreAfter: true }]);
		await w.host.close(context);
	});

	it("reads a more asked while the new input attaches as a page of it", async () => {
		const runtimes = searches({ "": "abcdef", x: "stuvwxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		const gate = Promise.withResolvers<void>();
		runtimes.get("x")!.gate = gate.promise;
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		let answered = false;
		const more = screen.more(context).then(() => {
			answered = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect([answered, idsOf(screen.list.value)]).toEqual([false, "ab"]);
		gate.resolve();
		await more;
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["stuv", true]);
		await w.host.close(context);
	});

	it("drops the requests asked of the input before: their calls go on, the new input shows a first page", async () => {
		const runtimes = searches({ "": "abcdef", x: "stuvwxyz" });
		runtimes.get("")!.gate = new Promise(() => {});
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.host.get(SearchScreen, { view: "v", group: "g" }, context);
		const watched = following(screen, "list");
		await vi.advanceTimersByTimeAsync(0);
		// The start never attaches: a more asked of it waits.
		const more = screen.more(context);
		await screen.search("x", context);
		await more;
		await watched;
		expect(idsOf(screen.list.value)).toBe("st");
		await w.host.close(context);
	});

	it("lets go of the input before's attachment before the new one attaches: its calls reach no list", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		const old = runtimes.get("")!;
		const [observation] = old.attached;
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		expect(w.log).toEqual(["attach ", "detach ", "attach x"]);
		expect(old.attached).toEqual([]);
		// The runtime calls the observer it kept: nothing reaches the list.
		observation!.observer.advance(
			{ kind: "value", value: rowsOf("A"), ops: [["r", rowsOf("A")]], retired: false },
			context,
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(idsOf(screen.list.value)).toBe("wx");
		await w.host.close(context);
	});

	it("never shows an input overtaken while it attaches; it is detached once it resolves", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz", y: "mnop" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		const gate = Promise.withResolvers<void>();
		runtimes.get("x")!.gate = gate.promise;
		const frames: unknown[] = [];
		(await screen.list.watch(context)).start(async (call) => {
			if (call.kind === "value") frames.push(idsOf(call.value));
		});
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		await screen.search("y", context);
		await vi.advanceTimersByTimeAsync(0);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect([frames, runtimes.get("x")!.attached.length]).toEqual([["mn"], 0]);
		expect(w.log).toEqual(["attach ", "detach ", "attach x", "attach y", "detach x"]);
		await w.host.close(context);
	});

	it("changes nothing for an input set and set back in one turn", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.more(context);
		const source = await w.host.get(Searched, { group: "g" }, context);
		await Promise.all([source.search("x", context), source.search("", context)]);
		await vi.advanceTimersByTimeAsync(0);
		expect([w.log, idsOf(screen.list.value)]).toEqual([["attach "], "abcd"]);
		source.release();
		await w.host.close(context);
	});

	it("fails the list with its last rows when the new input's attachment fails; its retry heals at a first page", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz" });
		runtimes.get("x")!.refuse = "reject";
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.more(context);
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		expect(() => screen.list.value).toThrow("the index is down");
		expect(w.errors.map((error) => error.kind)).toEqual(["follow_failed"]);
		runtimes.get("x")!.refuse = "no";
		await vi.advanceTimersByTimeAsync(1_000);
		expect(idsOf(screen.list.value)).toBe("wx");
		await w.host.close(context);
	});

	it("heals a failed list with the new input's first page", async () => {
		const runtimes = searches({ "": "abcdef", x: "wxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		runtimes.get("")!.fail(new Error("index down"));
		await vi.advanceTimersByTimeAsync(0);
		expect(() => screen.list.value).toThrow("index down");
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["wx", true]);
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("wxyz");
		await w.host.close(context);
	});

	it("opens the list's object's successor through its kept end of the same input, exactly", async () => {
		const runtimes = searches({ "": "abcdef", x: "rstuvwxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("rstu");
		await w.host.reload([w.plugins.searched, searchScreenPlugin(2)], context);
		await vi.advanceTimersByTimeAsync(0);
		expect(idsOf(screen.list.value)).toBe("rstu");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("rstuvw");
		await w.host.close(context);
	});

	it("opens a first page of the initial input when the provider restarts: the input was its attempt's", async () => {
		const runtimes = searches({ "": "abcdef", x: "rstuvwxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		await screen.more(context);
		await w.host.reload([searchedPlugin(runtimes, w.log), w.plugins.screen], context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", true]);
		await w.host.close(context);
	});

	it("lets go of the input before's rows once the new input shows (a kept observer holds none)", async () => {
		const runtimes = searches({ x: "wxyz" });
		const start = new Fresh(rowsOf("abcd"));
		runtimes.set("", start);
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		expect(idsOf(screen.list.value)).toBe("ab");
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), start.kept.length]).toEqual(["wx", 1]);
		vi.useRealTimers();
		await expectCollected(start.made[0]!);
		await w.host.close(context);
	});

	it("opens a first page of the initial input on the provider's restart, the input unchanged: it was the attempt's", async () => {
		const runtimes = searches({ "": "abcdef" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		await screen.more(context);
		expect(idsOf(screen.list.value)).toBe("abcd");
		await w.host.reload([searchedPlugin(runtimes, w.log), w.plugins.screen], context);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["ab", true]);
		await w.host.close(context);
	});

	it("reads a more asked right after a search in the same turn from the new input", async () => {
		const runtimes = searches({ "": "abcdef", x: "stuvwxyz" });
		const w = await searchedWorld(runtimes, 2);
		const screen = await w.screen("v");
		const searched = await w.host.get(Searched, { group: "g" }, context);
		await Promise.all([searched.search("x", context), screen.more(context)]);
		await vi.advanceTimersByTimeAsync(0);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["stuv", true]);
		searched.release();
		await w.host.close(context);
	});

	it("keeps nothing of an input a paused list read: the provider's input before is collected", async () => {
		let old: WeakRef<object> | undefined;
		const provider = {
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_params, self) => {
					const words = self.writable({ query: "", index: new Map<string, string>() });
					old = new WeakRef(words.value);
					return {
						rows: self.ordered(words, async () => ({ value: rowsOf("abc"), detach: () => {} })),
						touch: async () => {
							words.set({ query: "x", index: new Map() });
							return null;
						},
					};
				}),
			),
		};
		const host: Host = createHost({ onError: () => {} });
		await host.load([provider, screenPlugin(2, { sources: 0, screens: 0 })], context);
		const screen = await host.get(Screen, { group: "g", view: "v" }, context);
		const source = await host.get(Source, { group: "g" }, context);
		const watch = await screen.list.watch(context);
		watch.start(async () => {});
		expect(idsOf(screen.list.value)).toBe("ab");
		await watch.stop();
		await vi.advanceTimersByTimeAsync(0);
		await source.touch(context);
		await vi.advanceTimersByTimeAsync(0);
		vi.useRealTimers();
		await expectCollected(old!);
		expect(screen.state.value.kind).toBe("live");
		await host.close(context);
	});

	it("keeps nothing of the read a paused list's requests were asked of", async () => {
		const requests = new ListRequests();
		let read: OrderedRead | undefined = {
			kind: "ordered",
			provider: "p",
			member: "rows",
			order: Rows.data,
			input: {},
		};
		requests.reading(read);
		const ref = new WeakRef(read);
		read = undefined;
		requests.ended();
		vi.useRealTimers();
		await expectCollected(ref);
	});

	it("restarts a source of the owner's values over a changing input at a first page of the new input's projections", async () => {
		type Record = { readonly id: string; readonly name: string };
		const records = (names: string): Record[] => [...names].map((name) => ({ id: name, name }));
		const byInput: { [input: string]: Record[] } = { "": records("abcdef"), x: records("wxyz") };
		const { telemetry, counts } = await metered();
		const host: Host = createHost({ telemetry, onError: () => {} });
		const provider = {
			name: "@test/searched",
			facet: defineFacet((h) =>
				h.serve(Searched, (_params, self) => {
					const words = self.writable("");
					// Typed by its values: the attach's observer takes calls of records, `project` makes each one's row.
					const rows = self.ordered(
						words,
						async (input: string, _observer: OrderedValueObserver<Record>) => ({
							value: byInput[input]!,
							detach: () => {},
						}),
						{ project: (record: Record) => ({ id: record.id, name: record.name, hidden: false }) },
					);
					return {
						rows,
						search: async (input) => {
							words.set(input);
							return null;
						},
					};
				}),
			),
		};
		await host.load([provider, searchScreenPlugin(2)], context);
		const screen = await following(await host.get(SearchScreen, { view: "v", group: "g" }, context), "list");
		await screen.more(context);
		expect([idsOf(screen.list.value), screen.list.value.moreAfter]).toEqual(["abcd", true]);
		const projected = counts()["chord.ordered.projected"] ?? 0;
		await screen.search("x", context);
		await vi.advanceTimersByTimeAsync(0);
		// A first page of the new input: its two records projected as they enter the window, none of the input before.
		expect([
			idsOf(screen.list.value),
			screen.list.value.moreAfter,
			(counts()["chord.ordered.projected"] ?? 0) - projected,
		]).toEqual(["wx", true, 2]);
		await host.close(context);
	});

	it("refuses an input that is no writable at activation and in a reload's staging, keeping the old code", async () => {
		const Bad = local("app.bad", { version: 1, params: {}, members: { rows: Rows } });
		const empty = async () => ({ value: [], detach: () => {} });
		const writable = defineFacet((h) =>
			h.serve(Bad, (_params, self) => ({ rows: self.ordered(self.writable(""), empty) })),
		);
		// Plugin code is bundled without type checks: a constant is no writable.
		const constant = defineFacet((h) =>
			h.serve(Bad, (_params, self) => ({ rows: self.ordered({ value: "x" } as never, empty) })),
		);
		const host: Host = createHost({ onError: () => {} });
		await host.load([{ name: "@test/bad", facet: constant }], context);
		await expect(host.get(Bad, {}, context)).rejects.toThrow("self.ordered(over, attach) takes a writable");
		await host.reload([{ name: "@test/bad", facet: writable }], context);
		const held = await host.get(Bad, {}, context);
		const report = await host.reload([{ name: "@test/bad", facet: constant }], context);
		expect(report.failed.map(({ error }) => (error as Error).message)).toEqual([
			expect.stringContaining("app.bad: self.ordered(over, attach) takes a writable as its input"),
		]);
		expect(held.state.value.kind).toBe("live");
		await host.close(context);
	});
});

describe("refusals", () => {
	it("refuses a list over its object's own ordered source", async () => {
		const Own = local("app.own", {
			version: 1,
			params: {},
			members: { rows: Rows, list: listOf(Row), more: method() },
		});
		const errors: HostError[] = [];
		const host: Host = createHost({ onError: (error) => errors.push(error) });
		const facet = defineFacet((h) =>
			h.serve(Own, (_params, self) => {
				const rows = self.ordered<Row>(new Runtime().attach);
				const list = self.list("rows", rows, { first: 2 });
				return { rows, list: list.value, more: (ctx) => list.more(ctx) };
			}),
		);
		await host.load([{ name: "@test/own", facet }], context);
		expect(errors.map((error) => (error.kind === "activation_failed" ? error.failure.error : error))).toEqual([
			expect.objectContaining({
				message: expect.stringContaining(
					"self.list reads a reference's ordered member, not this object's own self.ordered source",
				),
			}),
		]);
		await host.close(context);
	});

	it("refuses a facade re-exposing a reference's ordered member, and a member that is no ordered source", async () => {
		const Facade = local("app.facade", { version: 1, params: { group: str() }, members: { rows: Rows } });
		const runtime = new Runtime(rowsOf("ab"));
		const w = await orderedWorld(new Map([["g", runtime]]), 2);
		const facade = defineFacet((h) =>
			h.serve(Facade, ({ group }, self) => ({ rows: self.get(Source, { group }).rows })),
		);
		await w.host.reload([w.plugins.source, w.plugins.screen, { name: "@test/facade", facet: facade }], context);
		await expect(w.host.get(Facade, { group: "g" }, context)).rejects.toThrow(
			"rows: an ordered member is what self.ordered returned, not a reference's ordered member",
		);
		await w.host.close(context);
	});

	it("refuses an ordered member's implementation that another attempt's self.ordered made", async () => {
		const Thief = local("app.thief", { version: 1, params: {}, members: { rows: Rows } });
		let stolen: unknown;
		const host: Host = createHost({ onError: () => {} });
		const facet = defineFacet((h) => {
			h.serve(Source, (_params, self) => {
				stolen = self.ordered<Row>(new Runtime().attach);
				return { rows: stolen as never, touch: async () => null };
			});
			h.serve(Thief, () => ({ rows: stolen as never }));
		});
		await host.load([{ name: "@test/thief", facet }], context);
		await host.get(Source, { group: "g" }, context);
		await expect(host.get(Thief, {}, context)).rejects.toThrow(
			"rows: an ordered member is what this factory's self.ordered returned",
		);
		await host.close(context);
	});

	it("refuses a facade re-exposing an ordered member in a reload's staging, keeping the old code", async () => {
		const Facade = local("app.facade", { version: 1, params: { group: str() }, members: { rows: Rows } });
		const runtime = new Runtime(rowsOf("ab"));
		const w = await orderedWorld(new Map([["g", runtime]]), 2);
		const ownSource = defineFacet((h) =>
			h.serve(Facade, (_params, self) => ({ rows: self.ordered<Row>(runtime.attach) })),
		);
		await w.host.reload([w.plugins.source, w.plugins.screen, { name: "@test/facade", facet: ownSource }], context);
		const held = await w.host.get(Facade, { group: "g" }, context);
		const reexposing = defineFacet((h) =>
			h.serve(Facade, ({ group }, self) => ({ rows: self.get(Source, { group }).rows })),
		);
		const report = await w.host.reload(
			[w.plugins.source, w.plugins.screen, { name: "@test/facade", facet: reexposing }],
			context,
		);
		await flushed();
		expect(report.failed.map(({ error }) => (error as Error).message)).toEqual([
			expect.stringContaining(
				"rows: an ordered member is what self.ordered returned, not a reference's ordered member",
			),
		]);
		expect(held.state.value.kind).toBe("live");
		await w.host.close(context);
	});

	it("refuses in a reload's staging an ordered member another object's factory made, keeping the old code", async () => {
		const runtime = new Runtime(rowsOf("ab"));
		const w = await orderedWorld(
			new Map([
				["g", runtime],
				["h", runtime],
			]),
			2,
		);
		await w.host.get(Source, { group: "g" }, context);
		const held = await w.host.get(Source, { group: "h" }, context);
		// The factory of g keeps its own source, which h's then returns as its own.
		let kept: unknown;
		const stealing = defineFacet((h) =>
			h.serve(Source, ({ group }, self) => {
				if (group === "g") kept = self.ordered<Row>(runtime.attach);
				return { rows: kept as never, touch: async () => null };
			}),
		);
		const report = await w.host.reload([{ name: "@test/source", facet: stealing }, w.plugins.screen], context);
		await flushed();
		expect(report.failed.map(({ plugin, error }) => [plugin, (error as Error).message])).toEqual([
			[
				"@test/source",
				expect.stringContaining("rows: an ordered member is what this factory's self.ordered returned"),
			],
		]);
		expect(held.state.value.kind).toBe("live");
		await w.host.close(context);
	});

	it("refuses in a reload's staging a list over another factory's self.ordered source, keeping the old code", async () => {
		const w = await orderedWorld(new Map([["g", new Runtime(rowsOf("abc"))]]), 2);
		const held = await w.host.get(Screen, { view: "v", group: "g" }, context);
		// The source's factory keeps its own source, which the screen's factory (recorded after it) then lists.
		let kept: OrderedRows<Row> | undefined;
		const source = defineFacet((h) =>
			h.serve(Source, (_params, self) => {
				kept = self.ordered<Row>(new Runtime().attach);
				return { rows: kept, touch: async () => null };
			}),
		);
		const screen = defineFacet((h) =>
			h.serve(Screen, (_params, self) => {
				self.get(Source, { group: "g" });
				const list = self.list("rows", kept!, { first: 2 });
				return { list: list.value, more: (ctx) => list.more(ctx) };
			}),
		);
		const report = await w.host.reload(
			[
				{ name: "@test/source", facet: source },
				{ name: "@test/screen", facet: screen },
			],
			context,
		);
		await flushed();
		expect(report.failed.map(({ plugin }) => plugin)).toContain("@test/screen");
		expect(held.state.value.kind).toBe("live");
		await w.host.close(context);
	});

	it("refuses a list over its own source in a reload's staging, keeping the old code", async () => {
		const w = await world("ab", 2);
		await w.screen("v");
		const bad = {
			name: "@test/screen",
			facet: defineFacet((h) =>
				h.serve(Screen, (_params, self) => {
					const list = self.list("rows", self.ordered<Row>(new Runtime().attach), { first: 2 });
					return { list: list.value, more: (ctx) => list.more(ctx) };
				}),
			),
		};
		const report = await w.host.reload([w.plugins.source, bad], context);
		expect(report.failed.map(({ error }) => (error as Error).message)).toEqual([
			expect.stringContaining(
				"self.list reads a reference's ordered member, not this object's own self.ordered source",
			),
		]);
		await w.host.close(context);
	});
});
