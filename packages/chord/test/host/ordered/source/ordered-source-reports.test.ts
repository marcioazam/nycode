// Ordered sources over the owner's values and their reports (ERNDL-1381): a report's handler that corrects the
// source, and the reports of a source and its lists on microtasks; split from `ordered-source.test.ts` (800 lines).

import { describe, expect, it, vi } from "vitest";
import { type Context, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type {
	FollowAttach,
	OrderedValueAttach,
	OrderedValueObserver,
	OrderedValueOp,
} from "../../../../src/host/index.ts";
import { createHost, defineFacet, type HostError } from "../../../../src/host/index.ts";
import { type OrderedOwner, OrderedSource } from "../../../../src/host/ordered/ordered-source.ts";
import { OrderedWindow } from "../../../../src/host/ordered/ordered-window.ts";
import { Batch } from "../../../../src/state/internal.ts";
import { chordMetrics } from "../../../../src/telemetry.ts";
import { flushed, following } from "../../../support/observation.ts";
import {
	fixed,
	idsOf,
	type Row,
	Rows,
	Runtime,
	row,
	rowsOf,
	Screen,
	Source,
	screenPlugin,
} from "../../fixtures/worlds/ordered.ts";
import { projectedPlugins, Records } from "../../fixtures/worlds/records.ts";

/**
 * A source over the owner's values (ids, projected through the owner's marks to rows named by the mark) and one window
 * of `first` over it: what the owner tells, and what the window shows.
 */
async function projectedOn(values: string[], first: number) {
	const batch = new Batch((error) => {
		throw error;
	}, undefined);
	const marks = new Map<string, string>();
	let observer: OrderedValueObserver<unknown> | undefined;
	const attach: OrderedValueAttach<string> = async (attached) => {
		observer = attached;
		return { value: values, detach: () => {} };
	};
	const owner: OrderedOwner = {
		label: "app.source",
		context,
		metrics: chordMetrics(undefined),
		batch,
		report: () => {},
	};
	const project = (value: unknown): Row => ({
		id: value as string,
		name: marks.get(value as string) ?? (value as string),
		hidden: false,
	});
	const source = new OrderedSource(fixed(attach as FollowAttach<unknown[]>), owner, project);
	const read = {
		kind: "ordered",
		provider: "app.source(g)",
		member: "rows",
		order: Rows.data,
		input: undefined,
	} as const;
	const commits = vi.spyOn(batch, "commit");
	const window = new OrderedWindow(
		source,
		read,
		{ kind: "pages", first },
		{ kind: "first" },
		0,
		{ shown() {}, failed() {}, retired() {}, restarted() {} },
		context,
	);
	batch.within(() => window.open(), context);
	await flushed();
	return {
		marks,
		window,
		commits,
		source,
		tell: (value: readonly string[], ops: readonly OrderedValueOp<string>[]) =>
			observer!.advance({ kind: "value", value, ops, retired: false }, context),
		inside: (work: () => void) => batch.within(work, context),
		ask: () => batch.within(() => window.ask(), context),
		ids: () => idsOf({ rows: window.rows as Row[] }),
	};
}

describe("a source over the owner's values (ERNDL-1381)", () => {
	it("applies a call outside a batch at once, in a commit of its own: a page asked in the same turn reads it", async () => {
		const values = [..."bdfh"];
		const w = await projectedOn(values, 2);
		w.commits.mockClear();
		values.splice(0, 0, "a");
		w.tell(values, [["p", [], 0, 0, ["a"]]]);
		expect([w.ids(), w.commits.mock.calls.length]).toEqual(["abd", 1]);
		values.splice(2, 0, "c");
		w.tell(values, [["p", [], 2, 0, ["c"]]]);
		w.ask();
		expect([w.ids(), w.window.moreAfter]).toEqual(["abcdfh", false]);
		w.source.detach();
	});

	it("reads each call against the projections at that call: a mark told in a later batch moves only what it moved", async () => {
		const w = await projectedOn([..."adfg"], 2);
		// The end row d goes: a | f g, the kept end still d.
		w.inside(() => w.tell([..."afg"], [["p", [], 1, 1, []]]));
		// Outside a batch, b and c in before the end (a new array); then, in a batch, b marked to sort last.
		w.tell([..."abcfg"], [["p", [], 1, 0, ["b", "c"]]]);
		w.inside(() => {
			w.marks.set("b", "z");
			w.tell(
				[..."acfgb"],
				[
					["p", [], 1, 1, []],
					["p", [], 4, 0, ["b"]],
				],
			);
		});
		await flushed();
		expect([w.ids(), w.window.moreAfter]).toEqual(["ac", true]);
		w.source.detach();
	});

	it("takes a new array told outside a batch, then spliced again in place in the same turn, once", async () => {
		const w = await projectedOn([..."bdfh"], 2);
		const rebuilt = [..."bcfh"];
		// Two touching splices, each with an array of its own that is never changed.
		w.tell(rebuilt, [
			["p", [], 0, 1, ["b"]],
			["p", [], 1, 1, ["c"]],
		]);
		rebuilt.unshift("a");
		w.tell(rebuilt, [["p", [], 0, 0, ["a"]]]);
		const now = w.ids();
		await flushed();
		expect([now, w.ids()]).toEqual(["abc", "abc"]);
		w.source.detach();
	});

	it("takes a rebuild handed whole as a new array outside a batch, then splices of it in place, each at once", async () => {
		const w = await projectedOn([..."bdfh"], 10);
		const rebuilt = [..."abdfh"];
		w.tell(rebuilt, [["r", rebuilt]]);
		expect(w.ids()).toBe("abdfh");
		rebuilt.splice(2, 0, "c");
		w.tell(rebuilt, [["p", [], 2, 0, ["c"]]]);
		expect(w.ids()).toBe("abcdfh");
		w.inside(() => {
			rebuilt.splice(4, 1);
			w.tell(rebuilt, [["p", [], 4, 1, []]]);
		});
		rebuilt.push("i");
		w.tell(rebuilt, [["p", [], 5, 0, ["i"]]]);
		await flushed();
		expect(w.ids()).toBe("abcdhi");
		w.source.detach();
	});

	it("tells its windows each call at once, where a plain source's calls of one turn are one commit on the next microtask", async () => {
		const values = [..."bdf"];
		const w = await projectedOn(values, 5);
		const plain = new Runtime(rowsOf("bdf"));
		const batch = new Batch(() => {}, undefined);
		const plainSource = new OrderedSource(fixed(plain.attach as FollowAttach<unknown[]>), {
			label: "app.plain",
			context,
			metrics: chordMetrics(undefined),
			batch,
			report: () => {},
		});
		const read = {
			kind: "ordered",
			provider: "app.plain(g)",
			member: "rows",
			order: Rows.data,
			input: undefined,
		} as const;
		const plainWindow = new OrderedWindow(
			plainSource,
			read,
			{ kind: "pages", first: 5 },
			{ kind: "first" },
			0,
			{ shown() {}, failed() {}, retired() {}, restarted() {} },
			context,
		);
		batch.within(() => plainWindow.open(), context);
		await flushed();
		const plainCommits = vi.spyOn(batch, "commit");
		w.commits.mockClear();
		values.splice(0, 0, "a");
		w.tell(values, [["p", [], 0, 0, ["a"]]]);
		values.splice(2, 0, "c");
		w.tell(values, [["p", [], 2, 0, ["c"]]]);
		plain.set(rowsOf("abdf"));
		plain.set(rowsOf("abcdf"));
		expect([
			w.commits.mock.calls.length,
			plainCommits.mock.calls.length,
			idsOf({ rows: plainWindow.rows as Row[] }),
		]).toEqual([2, 0, "bdf"]);
		await flushed();
		expect([plainCommits.mock.calls.length, idsOf({ rows: plainWindow.rows as Row[] }), w.ids()]).toEqual([
			1,
			"abcdf",
			"abcdf",
		]);
		w.source.detach();
		plainSource.detach();
	});
});

describe("a report's handler that corrects the source (ERNDL-1381)", () => {
	/**
	 * Two screens over projected records `aceg` (pages of `first`), the host's errors told to `repair` as they come, each
	 * kept as `kind: message`.
	 */
	async function repairing(repair: (kind: string, records: Records) => void, first = 4) {
		const records = new Records();
		for (const id of "aceg") records.put({ id, name: id });
		const errors: string[] = [];
		const host = createHost({
			onError: (error) => {
				errors.push(`${error.kind}: ${((error as { error?: unknown }).error as Error).message}`);
				repair(error.kind, records);
			},
		});
		const plugins = projectedPlugins(records, new Runtime(), first);
		await host.load([plugins.source(), plugins.screens()], context);
		const screens = [
			await following(await host.get(Screen, { group: "records", view: "a" }, context), "list"),
			await following(await host.get(Screen, { group: "records", view: "b" }, context), "list"),
		];
		const shown = () => screens.map((screen) => shownOf(screen.list));
		const owner = () => records.values.map(({ id }) => id).join("");
		return { records, host, errors, screens, shown, owner };
	}

	it("is told after the call that failed is applied: dropping the record a projection refused heals every window", async () => {
		let repairs = 0;
		const w = await repairing((kind, records) => {
			if (kind === "query_failed" && repairs++ === 0) records.drop("b");
		});
		w.records.refused.add("b");
		w.records.put({ id: "b", name: "b" });
		await flushed();
		expect([w.owner(), w.shown(), w.errors]).toEqual([
			"aceg",
			["aceg", "aceg"],
			["query_failed: no row for b", "query_failed: no row for b"],
		]);
		await w.host.close(context);
	});

	it("is told after the source's failure is applied: restoring it heals every window, the failure reported once", async () => {
		const w = await repairing((kind, records) => {
			if (kind === "follow_failed") records.put({ id: "b", name: "b" });
		});
		w.records.fail(new Error("offline"));
		await flushed();
		expect([w.owner(), w.shown(), w.errors]).toEqual(["abceg", ["abceg", "abceg"], ["follow_failed: offline"]]);
		await w.host.close(context);
	});

	it("makes calls applied each in its own right: two in-place splices of a correction are applied once each", async () => {
		let repairs = 0;
		const w = await repairing((kind, records) => {
			if (kind !== "query_failed" || repairs++ > 0) return;
			records.drop("b");
			records.put({ id: "d", name: "d" });
		});
		w.records.refused.add("b");
		w.records.put({ id: "b", name: "b" });
		await flushed();
		expect([w.owner(), w.shown()]).toEqual(["acdeg", ["acdeg", "acdeg"]]);
		await w.host.close(context);
	});

	it("that heals and fails the source again: the second failure is an episode of its own, reported", async () => {
		let repairs = 0;
		const w = await repairing((kind, records) => {
			if (kind !== "follow_failed" || repairs++ > 0) return;
			records.put({ id: "b", name: "b" });
			records.fail(new Error("offline again"));
		});
		w.records.fail(new Error("offline"));
		await flushed();
		expect([w.shown(), w.errors]).toEqual([
			["failed: offline again", "failed: offline again"],
			["follow_failed: offline", "follow_failed: offline again"],
		]);
		await w.host.close(context);
	});

	it("that fails the source and heals it: the failure made meanwhile is reported, the windows heal", async () => {
		let repairs = 0;
		const w = await repairing((kind, records) => {
			if (kind !== "query_failed" || repairs++ > 0) return;
			records.drop("b");
			records.fail(new Error("offline"));
			records.put({ id: "d", name: "d" });
		});
		w.records.refused.add("b");
		w.records.put({ id: "b", name: "b" });
		await flushed();
		expect([w.shown(), w.errors.filter((error) => error.startsWith("follow_failed"))]).toEqual([
			["acdeg", "acdeg"],
			["follow_failed: offline"],
		]);
		await w.host.close(context);
	});

	it("of a failure on a more: the more rejects, and the list shows the corrected page with no other change", async () => {
		const records = new Records();
		for (const id of "acegik") records.put({ id, name: id });
		const errors: string[] = [];
		const host = createHost({
			onError: (error) => {
				errors.push(error.kind);
				if (error.kind === "query_failed") records.drop("e");
			},
		});
		const plugins = projectedPlugins(records, new Runtime(), 2);
		await host.load([plugins.source(), plugins.screens()], context);
		const screen = await following(await host.get(Screen, { view: "v", group: "records" }, context), "list");
		records.refused.add("e");
		const outcome = await screen.more(context).then(
			() => "resolved",
			(error: Error) => `rejected: ${error.message}`,
		);
		await flushed();
		expect([shownOf(screen.list), outcome, errors]).toEqual(["acgi", "rejected: no row for e", ["query_failed"]]);
		await host.close(context);
	});

	it("that tells a value and ends the attachment failed: the later end is the list's failure", async () => {
		const values = rowsOf("acegi");
		const errors: string[] = [];
		const fails: { fail?: (message: string) => void; end?: () => void; put?: () => void } = {};
		const host = createHost({
			onError: (error) => {
				if (error.kind !== "follow_failed") return;
				const message = ((error as { error: unknown }).error as Error).message;
				errors.push(message);
				if (message !== "first") return;
				fails.put!();
				fails.end!();
			},
		});
		const source = {
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_, self) => ({
					rows: self.ordered(
						async (observer) => {
							fails.fail = (message) => observer.advance({ kind: "failed", error: new Error(message) }, context);
							fails.end = () => observer.end({ kind: "failed", error: new Error("terminal") });
							fails.put = () => {
								values.push(row("z"));
								observer.advance(
									{
										kind: "value",
										value: values,
										ops: [["p", [], values.length - 1, 0, [row("z")]]],
										retired: false,
									},
									context,
								);
							};
							return { value: values, detach: () => {} };
						},
						{ project: (value: Row) => value },
					),
					touch: async () => null,
				})),
			),
		};
		await host.load([source, screenPlugin(2, { sources: 0, screens: 0 })], context);
		const screen = await following(await host.get(Screen, { group: "g", view: "v" }, context), "list");
		fails.fail!("first");
		await flushed();
		const seen = await screen.more(context).then(
			() => "resolved",
			(error: Error) => `failed: ${error.message}`,
		);
		expect([seen, errors]).toEqual(["failed: terminal", ["first", "terminal"]]);
		await host.close(context);
	});

	for (const kind of ["plain", "projected"] as const) {
		it(`that heals then fails a ${kind} source again: the healed value serves the waiting more, both failures reported`, async () => {
			const inOrder = await heldSuccessor(kind, false);
			const fromHandler = await heldSuccessor(kind, true);
			expect(inOrder).toEqual({ ids: "acdeg", outcome: "rejected: first", reports: ["first", "second"] });
			expect(fromHandler).toEqual(inOrder);
		});
	}

	it("puts a record and asks more from a list's listener before it returns: each screen shows its own", async () => {
		const w = await repairing(() => {}, 2);
		const watch = await w.screens[0]!.list.watch(context);
		const done = Promise.withResolvers<void>();
		const frames: string[] = [];
		watch.start(async (call) => {
			if (call.kind !== "value") return;
			frames.push(idsOf(call.value));
			if (frames.length !== 1) return;
			w.records.put({ id: "b", name: "b" });
			await w.screens[0]!.more(context);
			done.resolve();
		});
		w.records.put({ id: "a0", name: "a0" });
		await done.promise;
		await flushed();
		expect(w.shown()).toEqual(["aa0bceg", "aa0bc"]);
		await watch.stop();
		await w.host.close(context);
	});

	it("is one commit per call outside a batch: a burst of calls, each applied at once", async () => {
		const w = await repairing(() => {}, 2);
		const commits = vi.spyOn(Batch.prototype, "commit");
		const before = w.records.calls;
		try {
			for (let at = 0; at < 1000; at++) w.records.put({ id: "a", name: "a" });
			expect([commits.mock.calls.length, w.records.calls - before]).toEqual([1000, 2000]);
		} finally {
			commits.mockRestore();
			await w.host.close(context);
		}
	});
});

/** A list's rows' ids, or its failure. */
function shownOf(list: { readonly value: { readonly rows: readonly Row[] } }): string {
	try {
		return idsOf(list.value);
	} catch (error) {
		return `failed: ${(error as Error).message}`;
	}
}

/**
 * A screen showing `ac | egik` of a provider reloaded: its successor fails `first` when it attaches, with a `more`
 * waiting; then a heal (`acegik`) and a failure `second`, told from the `first` report's handler or after it, then a
 * value `acdegik`. What the list shows, the `more`'s outcome, and the `follow_failed` reports.
 */
async function heldSuccessor(kind: "plain" | "projected", fromHandler: boolean) {
	let values = rowsOf("acegik");
	const tells: { value?: (next: Row[]) => void; failure?: (message: string) => void } = {};
	const reports: string[] = [];
	const gate = Promise.withResolvers<void>();
	const healThenFail = () => {
		tells.value!(rowsOf("acegik"));
		tells.failure!("second");
	};
	const host = createHost({
		onError: (error) => {
			if (error.kind !== "follow_failed") return;
			const message = ((error as { error: unknown }).error as Error).message;
			reports.push(message);
			if (message === "first" && fromHandler) healThenFail();
		},
	});
	const provider = (successor: boolean) => ({
		name: "@test/source",
		facet: defineFacet((h) =>
			h.serve(Source, (_, self) => {
				/** The successor's calls, by `tell` of its observer: its failure `first` once the gate opens. */
				const attached = async (tell: (next: Row[]) => void, fail: (message: string) => void) => {
					if (successor) {
						tells.value = tell;
						tells.failure = fail;
						await gate.promise;
						fail("first");
					}
					return { value: values, detach: () => {} };
				};
				const failure =
					(observer: { advance(call: { kind: "failed"; error: unknown }, context: Context): void }) =>
					(message: string) =>
						observer.advance({ kind: "failed", error: new Error(message) }, context);
				const rows =
					kind === "plain"
						? self.ordered<Row>((observer) =>
								attached((next) => {
									values = next;
									observer.advance(
										{ kind: "value", value: next, ops: [["r", next]], retired: false },
										context,
									);
								}, failure(observer)),
							)
						: self.ordered(
								(observer) =>
									attached((next) => {
										const length = values.length;
										values.splice(0, length, ...next);
										observer.advance(
											{ kind: "value", value: values, ops: [["p", [], 0, length, next]], retired: false },
											context,
										);
									}, failure(observer)),
								{ project: (value: Row) => value },
							);
				return { rows, touch: async () => null };
			}),
		),
	});
	const screens = screenPlugin(2, { sources: 0, screens: 0 });
	await host.load([provider(false), screens], context);
	const screen = await following(await host.get(Screen, { group: "g", view: "v" }, context), "list");
	expect(idsOf(screen.list.value)).toBe("ac");
	await host.reload([provider(true), screens], context);
	await flushed();
	const more = screen.more(context).then(
		() => "resolved",
		(error: Error) => `rejected: ${error.message}`,
	);
	await flushed();
	gate.resolve();
	const outcome = await more;
	await flushed();
	if (!fromHandler) {
		healThenFail();
		await flushed();
	}
	tells.value!(rowsOf("acdegik"));
	await flushed();
	const ids = shownOf(screen.list);
	await host.close(context);
	return { ids, outcome, reports };
}

describe("the reports of an ordered source and its lists, on microtasks (ERNDL-1381)", () => {
	/** A projected source over `initial`'s rows (whole values), its project refusing one id, its detach `detached`. */
	function runtimeOf(initial: string, detached: () => void = () => {}) {
		let observer: OrderedValueObserver<Row> | undefined;
		let refused = "";
		let detaches = 0;
		const provider = {
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_, self) => ({
					rows: self.ordered(
						async (attached) => {
							observer = attached;
							return {
								value: rowsOf(initial),
								detach: () => {
									detaches++;
									detached();
								},
							};
						},
						{
							project: (value: Row) => {
								if (value.id === refused) throw new Error(`refused ${value.id}`);
								return value;
							},
						},
					),
					touch: async () => null,
				})),
			),
		};
		return {
			provider,
			get detaches() {
				return detaches;
			},
			value(ids: string, refuse = "") {
				refused = refuse;
				const value = rowsOf(ids);
				observer!.advance({ kind: "value", value, ops: [["r", value]], retired: false }, context);
			},
			fail: (message: string) => observer!.advance({ kind: "failed", error: new Error(message) }, context),
			end: (message: string) => observer!.end({ kind: "failed", error: new Error(message) }),
		};
	}

	/** A host over `runtime` with two screens of four rows; the host's errors to `onError`. */
	async function hostOver(runtime: ReturnType<typeof runtimeOf>, onError: (error: HostError) => void) {
		const host = createHost({ onError });
		const screens = screenPlugin(4, { screens: 0, sources: 0 });
		await host.load([runtime.provider, screens], context);
		const lists = await Promise.all(
			["x", "y"].map(async (view) => following(await host.get(Screen, { view, group: "grp" }, context), "list")),
		);
		return { host, screens, shown: () => lists.map((screen) => shownOf(screen.list)) };
	}

	const told = (error: HostError) => `${error.kind}: ${((error as { error: unknown }).error as Error).message}`;

	it("come in the order of their episodes, after the calls of the turn, none collapsed", async () => {
		const events: string[] = [];
		const seen: string[][] = [];
		const runtime = runtimeOf("ac");
		const w = await hostOver(runtime, (error) => {
			events.push(told(error));
			seen.push(w.shown());
		});
		runtime.fail("f1");
		runtime.fail("same episode");
		runtime.value("ab");
		runtime.value("abc", "b");
		runtime.value("abc", "c");
		runtime.value("de");
		runtime.value("def", "e");
		runtime.value("g");
		runtime.fail("f2");
		runtime.value("hi");
		expect(events).toEqual([]);
		await flushed();
		expect(events).toEqual([
			"follow_failed: f1",
			"query_failed: refused b",
			"query_failed: refused b",
			"query_failed: refused e",
			"query_failed: refused e",
			"follow_failed: f2",
		]);
		expect(seen).toEqual(Array(6).fill(["hi", "hi"]));
		await w.host.close(context);
	});

	it("leave a standing failure as it is: one report per episode, the lists failed with the newest", async () => {
		const events: string[] = [];
		const runtime = runtimeOf("ac");
		const w = await hostOver(runtime, (error) => events.push(told(error)));
		runtime.fail("a");
		runtime.value("xy");
		runtime.fail("b");
		runtime.fail("b again");
		await flushed();
		expect([events, w.shown()]).toEqual([
			["follow_failed: a", "follow_failed: b"],
			["failed: b again", "failed: b again"],
		]);
		await w.host.close(context);
	});

	it("survive a provider's reload made before them: their labels kept, the old observer's calls reach nothing", async () => {
		const old = runtimeOf("ac");
		const successor = runtimeOf("de");
		const errors: HostError[] = [];
		const w = await hostOver(old, (error) => {
			errors.push(error);
			old.value("z");
		});
		const reload = w.host.reload([successor.provider, w.screens], context);
		old.value("abc", "b");
		await reload;
		await flushed();
		old.fail("stale");
		await flushed();
		expect([errors.map(told), w.shown(), old.detaches, successor.detaches]).toEqual([
			["query_failed: refused b", "query_failed: refused b"],
			["de", "de"],
			1,
			0,
		]);
		expect((errors[0] as { query: string }).query).toContain("grp");
		await w.host.close(context);
	});

	it("still come when the host's close began before them, and none after it closed", async () => {
		const runtime = runtimeOf("ac");
		const events: string[] = [];
		const w = await hostOver(runtime, (error) => {
			events.push(told(error));
			runtime.value("z");
		});
		runtime.value("abc", "b");
		const closing = w.host.close(context);
		expect(events).toEqual([]);
		await closing;
		expect(events).toEqual(["query_failed: refused b", "query_failed: refused b"]);
		runtime.fail("past close");
		await flushed();
		expect([events.length, runtime.detaches]).toEqual([2, 1]);
	});

	it("tell the failure that ended an attachment before its detach that threw", async () => {
		const observed: string[] = [];
		const runtime = runtimeOf("ac", () => {
			throw new Error("detach threw");
		});
		const w = await hostOver(runtime, (error) => observed.push(told(error)));
		runtime.end("gone");
		expect(observed).toEqual([]);
		await flushed();
		expect([observed, runtime.detaches, w.shown()]).toEqual([
			["follow_failed: gone", "follow_failed: detach threw"],
			1,
			["failed: gone", "failed: gone"],
		]);
		await w.host.close(context);
	});

	it("tell the failure that ended an attachment before it resolved before that attachment's detach that threw", async () => {
		const observed: string[] = [];
		const w = await hostOver(runtimeOf("ac"), (error) => observed.push(told(error)));
		const gate = Promise.withResolvers<void>();
		let detaches = 0;
		const successor = {
			name: "@test/source",
			facet: defineFacet((h) =>
				h.serve(Source, (_, self) => ({
					rows: self.ordered(
						async (observer) => {
							await gate.promise;
							observer.end({ kind: "failed", error: new Error("gone") });
							return {
								value: rowsOf("de"),
								detach: () => {
									detaches++;
									throw new Error("detach threw");
								},
							};
						},
						{ project: (value: Row) => value },
					),
					touch: async () => null,
				})),
			),
		};
		await w.host.reload([successor, w.screens], context);
		await flushed();
		gate.resolve();
		await flushed();
		expect([observed, detaches, w.shown()]).toEqual([
			["follow_failed: gone", "follow_failed: detach threw"],
			1,
			["failed: gone", "failed: gone"],
		]);
		await w.host.close(context);
	});
});
