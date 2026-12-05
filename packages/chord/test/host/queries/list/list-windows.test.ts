// A page request after two queued commits, a displayed window registered anew, host data, the frame of a followed
// commit, what a failed list keeps and a list nobody follows (ERNDL-1242); split from `list.test.ts` (800 lines).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { arr, int, listOf, local, method, obj, queries, str } from "../../../../src/contracts/index.ts";
import { applyImmutable } from "../../../../src/delta/index.ts";
import { createHost, defineFacet } from "../../../../src/host/index.ts";
import { ListWindow } from "../../../../src/host/lists/list-window.ts";
import { resolveWatchable } from "../../../../src/host/reference/reference/member-handles.ts";
import type { JsonValue } from "../../../../src/json.ts";
import type { Source, Subscriber } from "../../../../src/state/internal.ts";
import { defineColumns } from "../../../../src/store/columns/column-set.ts";
import { host } from "../../../../src/store/columns/host-column.ts";
import { eq, exists } from "../../../../src/store/expression/expression.ts";
import { query } from "../../../../src/store/queries/query.ts";
import { Read } from "../../../../src/store/reads/read.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import type { WatchCall } from "../../../../src/watch.ts";
import { Session, type TestPrincipal } from "../../../support/hosts.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	following,
	instancesOf,
} from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";
import {
	Board as FollowedBoard,
	Store as FollowedStore,
	followedWorld,
	serveFollowed,
} from "../../fixtures/worlds/followed.ts";
import { hosted, ids, nextCommitQueued, type StoreProbe, storePlugin } from "./list-fixtures.ts";

// Round 9 (Opus M1): a commit that runs the window (a gate write: the window runs at every write of its `exists` table
// while a `more` is asked), queued before a delete of another owner, took a `more` asked after the delete was queued and
// read its page before the delete: the page lost a row (D77: a request asked after a commit was queued is read after it).
describe("a page request asked after two queued commits", () => {
	const GateSet = defineColumns("gated.columns", { columns: { id: int() }, key: ["id"] });
	const Gate = defineTable("gated.gate", {
		version: 1,
		columns: { ...GateSet.columns },
		key: ["id"],
		exposes: GateSet,
	});
	const Data = defineTable("gated.data", { version: 1, columns: { id: int(), touched: int() }, key: ["id"] });
	const Entry = obj({ id: int() });
	const Owner = local("gated.owner", {
		version: 1,
		params: {},
		members: {
			rows: queries(Entry, { all: obj({}) }),
			put: method(arr(int())),
			drop: method(int()),
		},
	});
	const Gates = local("gated.gates", { version: 1, params: {}, members: { gate: method(arr(int())) } });
	const Shown = local("gated.shown", {
		version: 1,
		params: { view: str() },
		members: { list: listOf(Entry), more: method() },
	});
	const facet = defineFacet((h) => {
		h.serve(Owner, (_, self) => {
			const data = self.table(Data);
			return {
				rows: self.queries(
					data,
					{ map: (row) => ({ id: row.id }) },
					{
						all: (_args: Record<string, never>) =>
							query(Data)
								.where((r) => exists(GateSet, { id: r.id }))
								.orderBy((r) => r.touched, "desc"),
					},
				),
				put: async (ids, ctx) => {
					await self.tx(async (tx) => {
						for (const id of ids) tx.put(data, { id, touched: id });
					}, ctx);
					return null;
				},
				drop: async (id, ctx) => {
					await self.tx(async (tx) => tx.delete(data, { id }), ctx);
					return null;
				},
			};
		});
		h.serve(Gates, (_, self) => {
			const gates = self.table(Gate);
			return {
				gate: async (ids, ctx) => {
					await self.tx(async (tx) => {
						for (const id of ids) tx.put(gates, { id });
					}, ctx);
					return null;
				},
			};
		});
		h.serve(Shown, (_, self) => {
			const list = self.list("rows", [[self.get(Owner, {}).rows.all, {}]], { first: 2 });
			return { list: list.value, more: (ctx) => list.more(ctx) };
		});
	});
	for (const grouped of [true, false]) {
		it(`is read after the later commit (${grouped ? "one group" : "two groups"})`, async () => {
			const store = await memoryStore();
			const host = createHost({ store, onError: () => {} });
			await host.load([{ name: "@test/gated", facet }], context);
			const owner = await host.get(Owner, {}, context);
			const gates = await host.get(Gates, {}, context);
			const all = [1, 2, 3, 4, 5, 6, 7, 8];
			await owner.put(all, context);
			await gates.gate(all, context);
			const screen = await following(await host.get(Shown, { view: "v" }, context), "list");
			expect(screen.list.value.rows.map((row) => row.id)).toEqual([8, 7]);
			const parts = store.export(context);
			try {
				await parts.next();
				const first = screen.more(context);
				await flushed();
				// C: a gate write, which the window follows by running (a more was asked than its runs took).
				let queued = nextCommitQueued(store);
				const gated = gates.gate([100], context);
				await queued;
				if (!grouped) {
					store.setOutbox(true, context).catch(() => {});
					await flushed();
				}
				// D: a delete of a row behind the end, queued after C.
				queued = nextCommitQueued(store);
				const deletion = owner.drop(4, context);
				await queued;
				// Asked after D was queued: its page must be read after D.
				const second = screen.more(context);
				await flushed();
				await parts.return?.(undefined);
				await Promise.all([first, gated, deletion, second]);
				expect(screen.list.value.rows.map((row) => row.id)).toEqual([8, 7, 6, 5, 3, 2]);
			} finally {
				await parts.return?.(undefined);
				await host.close(context);
				await store.close(context);
			}
		});
	}

	// Round 10 (D88): a request carried into a new window (here by a binding change of the query's column set) is read at
	// that window's first run, wherever it falls: the switch reads the target again. The pending window's read is
	// registered at the rebind; the first commit after it (C) runs it whole, with the carried page, before D.
	it("after a rebind, the carried request is read at the new window's first run, wherever it falls", async () => {
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "@test/gated", facet }], context);
		const owner = await host.get(Owner, {}, context);
		const gates = await host.get(Gates, {}, context);
		const all = [1, 2, 3, 4, 5, 6, 7, 8];
		await owner.put(all, context);
		await gates.gate(all, context);
		const screen = await following(await host.get(Shown, { view: "v" }, context), "list");
		const parts = store.export(context);
		const fetch = Read.prototype.fetch;
		const opened = Promise.withResolvers<void>();
		const open = Promise.withResolvers<void>();
		try {
			await parts.next();
			// C: a gate write the window runs at while a request is not taken; D: a delete inside the next page.
			let queued = nextCommitQueued(store);
			const gated = gates.gate([100], context);
			await queued;
			queued = nextCommitQueued(store);
			const deletion = owner.drop(5, context);
			await queued;
			// Asked after D was queued: its load is queued after D.
			const more = screen.more(context);
			await flushed();
			// The pending window's first load (outside the queue) waits, so a commit's run is its first run.
			Read.prototype.fetch = async function (this: Read, ...args) {
				if (this.what.kind === "window" && args[2].kind === "between") {
					Read.prototype.fetch = fetch;
					opened.resolve();
					await open.promise;
				}
				return fetch.apply(this, args);
			};
			// The set bound again (a successor owner of the same table): the query compiles again, its read is registered
			// anew, and the list opens a pending window.
			store.reads.bind(GateSet.name, store.reads.get(GateSet.name)!, {});
			await opened.promise;
			await parts.return?.(undefined);
			await Promise.all([gated, deletion]);
			await store.inLine(async () => {}).done;
			// C ran the new window first: it read the carried page [6, 5] at C, and D then took 5 out.
			expect(screen.list.value.rows.map((row) => row.id)).toEqual([8, 7, 6]);
			open.resolve();
			await more;
			expect(screen.list.value.rows.map((row) => row.id)).toEqual([8, 7, 6]);
		} finally {
			Read.prototype.fetch = fetch;
			open.resolve();
			await parts.return?.(undefined);
			await host.close(context);
			await store.close(context);
		}
	});
});

// Round 10 (Astra): a binding change or a ready table registers the displayed window's read anew while another target
// is pending (its join's table held): the old window keeps making the list's value, and its new registration must keep
// the queued load's place (the window carry), or the next commit's run takes the page early. D88 concerns the new window
// only; this is the old, still displayed one.
describe("a displayed window registered anew while another target waits", () => {
	const SetA = defineColumns("survivor.a", { columns: { id: int() }, key: ["id"] });
	const SetB = defineColumns("survivor.b", { columns: { id: int() }, key: ["id"] });
	const TableA = defineTable("survivor-a", { version: 1, columns: { id: int() }, key: ["id"], exposes: SetA });
	const TableB = defineTable("survivor-b", { version: 1, columns: { id: int() }, key: ["id"], exposes: SetB });
	const Data = defineTable("survivor-data", {
		version: 1,
		columns: { id: int(), title: str(), touched: int() },
		key: ["id"],
	});
	const Entry = obj({ id: int(), title: str() });
	const Owner = local("survivor.owner", {
		version: 1,
		params: {},
		members: {
			rows: queries(Entry, { of: obj({ team: str() }) }),
			seed: method(int()),
			rename: method(obj({ id: int(), title: str() })),
		},
	});
	const View = local("survivor.view", {
		version: 1,
		params: { view: str() },
		members: { list: listOf(Entry), more: method(), show: method(str()) },
	});
	const facet = defineFacet((h) => {
		h.serve(Owner, (_, self) => {
			const data = self.table(Data);
			const [a, b] = [self.table(TableA), self.table(TableB)];
			return {
				rows: self.queries(
					data,
					{ map: (row) => ({ id: row.id, title: row.title }) },
					{
						// Team "t" joins table A's set, team "u" table B's.
						of: ({ team }: { team: string }) =>
							query(Data)
								.where((r) => exists(team === "t" ? SetA : SetB, { id: r.id }))
								.orderBy((r) => r.touched, "desc"),
					},
				),
				seed: async (count, ctx) => {
					await self.tx(async (tx) => {
						for (let id = 1; id <= count; id++) {
							tx.put(data, { id, title: "old", touched: id });
							tx.put(a, { id });
							tx.put(b, { id });
						}
					}, ctx);
					return null;
				},
				rename: async ({ id, title }, ctx) => {
					await self.tx(async (tx) => tx.update(data, { id }, { title }), ctx);
					return null;
				},
			};
		});
		h.serve(View, (_, self) => {
			const team = self.writable("t");
			const args = self.derive([team], ([name]) => ({ team: name }));
			const list = self.list("rows", [[self.get(Owner, {}).rows.of, args]], { first: 2 });
			return {
				list: list.value,
				more: (ctx) => list.more(ctx),
				show: async (name) => {
					team.set(name);
					return null;
				},
			};
		});
	});

	it("keeps the queued page out of a commit's run of its new registration", async () => {
		const store = await memoryStore();
		const host = createHost({ store, onError: () => {} });
		await host.load([{ name: "@test/survivor", facet }], context);
		const owner = await host.get(Owner, {}, context);
		await owner.seed(8, context);
		const view = await following(await host.get(View, { view: "v" }, context), "list");
		const shown = () => view.list.value.rows.map((row) => `${row.id}/${row.title}`);
		expect(shown()).toEqual(["8/old", "7/old"]);
		const [a, b] = [store.reads.get(SetA.name)!.table, store.reads.get(SetB.name)!.table];
		const first = store.export(context);
		const second = store.export(context);
		try {
			await first.next();
			// C: a rename of a shown row; then a barrier export; then a `more`, its load queued behind the barrier.
			const queued = nextCommitQueued(store);
			const renamed = owner.rename({ id: 8, title: "renamed" }, context);
			await queued;
			const barrier = second.next();
			await flushed();
			const more = view.more(context);
			await flushed();
			// Team "u"'s window waits: its join's table is held (a migration). Team "t"'s window stays displayed.
			store.reads.hold(b);
			await view.show("u", context);
			await flushed();
			expect(shown()).toEqual(["8/old", "7/old"]);
			// Table A ready again: the displayed window's read is registered anew (its rebound leaves it: "u" is pending).
			store.reads.hold(a);
			store.reads.ready(a);
			await first.return?.(undefined);
			await barrier;
			await renamed;
			// C ran on the new registration: the rename shows, the page waits behind the barrier for its load.
			expect(shown()).toEqual(["8/renamed", "7/old"]);
			await second.return?.(undefined);
			store.reads.ready(b);
			await more;
		} finally {
			store.reads.ready(a);
			store.reads.ready(b);
			await first.return?.(undefined);
			await second.return?.(undefined);
			await host.close(context);
			await store.close(context);
		}
	});
});

describe("host data", () => {
	const Labels = defineTable("labels", {
		version: 1,
		columns: { session: host(Session), label: str() },
		key: ["session", "label"],
	});
	const LabelStore = local("app.labels", {
		version: 1,
		params: {},
		members: { labels: queries(str(), { of: obj({ id: str() }) }), add: method(str()) },
	});
	const LabelView = local("app.label-view", {
		version: 1,
		params: { view: str() },
		members: { list: listOf(str()), show: method(str()) },
	});

	/** A host whose sessions have labels, and a screen listing one session's (`show` switches it). */
	async function labelled() {
		const store = await memoryStore();
		const h = createHost({ store, onError: () => {} });
		const facet = defineFacet((f) => {
			f.serve(LabelStore, (_, self) => {
				const table = self.table(Labels);
				return {
					labels: self.queries(
						table,
						{ map: (row) => row.label },
						{ of: ({ id }: { id: string }) => query(Labels).where((r) => eq(r.session, Session({ id }))) },
					),
					add: async (id, ctx) => {
						await self.tx(async (tx) => tx.put(table, { session: Session({ id }), label: "one" }), ctx);
						return null;
					},
				};
			});
			f.serve(LabelView, (_, self) => {
				const shown = self.writable("s0");
				const args = self.derive([shown], ([id]) => ({ id }));
				const list = self.list("labels", [[self.get(LabelStore, {}).labels.of, args]], { first: 2 });
				return {
					list: list.value,
					show: async (id) => {
						shown.set(id);
						return null;
					},
				};
			});
		});
		await h.load([{ name: "@test/labels", facet }], context);
		const labels = await h.get(LabelStore, {}, context);
		await labels.add("s1", context);
		const view = await following(await h.get(LabelView, { view: "v" }, context), "list");
		const close = async () => {
			await h.close(context);
			await store.close(context);
		};
		return { store, h, view, close };
	}

	// Keeper round 7 (S2): no list test went through a host data change, which runs the window through its end.
	it("a host data delete runs a list of its rows through its end: the rows go", async () => {
		const { h, view, close } = await labelled();
		await view.show("s1", context);
		await flushed();
		expect(view.list.value.rows).toEqual(["one"]);
		expect(await h.deleteHostData(Session({ id: "s1" }), context)).toMatchObject({ rows: 1 });
		await flushed();
		expect(view.list.value.rows).toEqual([]);
		await close();
	});

	// Round 7 (Astra M2): the delete chose its reads when it was queued; a list switched to the session while the delete
	// waited behind an export opened its first page outside the queue and kept the deleted row.
	it("a host data delete queued behind an export also runs a list that switched to its rows meanwhile", async () => {
		const { store, h, view, close } = await labelled();
		const parts = store.export(context);
		const commit = store.commit.bind(store);
		const queued = Promise.withResolvers<void>();
		try {
			await parts.next();
			store.commit = (...args) => {
				store.commit = commit;
				const committed = commit(...args);
				queued.resolve();
				return committed;
			};
			const deletion = h.deleteHostData(Session({ id: "s1" }), context);
			await queued.promise;
			await view.show("s1", context);
			await flushed();
			expect(view.list.value.rows).toEqual(["one"]);
			await parts.return?.(undefined);
			expect(await deletion).toMatchObject({ rows: 1 });
			await flushed();
			expect(view.list.value.rows).toEqual([]);
		} finally {
			store.commit = commit;
			await parts.return?.(undefined);
			await close();
		}
	});

	// Round 8 (Astra M3): a refused import left its whole run of the list as the window's tentative run: the rows it
	// imported stayed filed under the list (a candidate of every write of them) and retained, until another run.
	it("a refused host data import lets go of its runs: the rows it would have imported are not filed under the list", async () => {
		const { store, h, view, close } = await labelled();
		try {
			const archive = [];
			for await (const part of h.exportHostData(Session({ id: "s1" }), context)) archive.push(part);
			const [read] = [...store.reads.on("app.labels:labels")!];
			const into = Session({ id: "s0" });
			const seq = store.lastSeq;
			// The commit's last statement fails after its writes and reads ran: the transaction rolls back, the store goes on.
			await store.maintain((db) =>
				db.exec(
					"CREATE TEMP TRIGGER refuse BEFORE UPDATE OF last_seq ON chord_meta BEGIN SELECT RAISE(ABORT, 'refused'); END",
				),
			);
			await expect(h.importHostData(archive, context, { address: into })).rejects.toThrow(/refused/);
			await store.maintain((db) => db.exec("DROP TRIGGER refuse"));
			expect([store.lastSeq, view.list.value.rows]).toEqual([seq, []]);
			const table = "app.labels:labels";
			const change = {
				table,
				kind: "delete" as const,
				key: { session: into.key, label: "one" },
				assigned: undefined,
			};
			const candidates = await store.reads.candidates([table], [change], {} as never);
			expect(candidates.has(read!)).toBe(false);
			expect(read!.kept()?.map((keys) => [...keys.keys()])).toEqual([[]]);
		} finally {
			await close();
		}
	});
});

describe("the frame of a followed commit", () => {
	/** The ops of the frames `screen`'s list sends while `write` runs. */
	async function framed(screen: Awaited<ReturnType<typeof hosted>>["screen"], write: () => Promise<unknown>) {
		const source = resolveWatchable(screen.list) as Source;
		const calls: WatchCall<JsonValue>[] = [];
		const subscriber: Subscriber = { advance: (call) => void calls.push(call), end() {}, endAfterDelivery() {} };
		source.subscribe(subscriber);
		try {
			await write();
			await delivered();
		} finally {
			source.unsubscribe(subscriber);
		}
		return calls.map((call) => (call.kind === "value" ? call.ops : call.kind));
	}
	const put = (id: number, touched: number) => ({ put: { id, group: "a", touched } });

	// Round 7 (Astra M4): adjacent rows replaced where they stand made one splice of several rows out and in, sent as a
	// splice of whole rows: also when nothing changed in them, and as whole rows where two fields changed.
	it("sends nothing for rows written again unchanged next to each other", async () => {
		const { rows, screen, close } = await hosted(4, 6);
		const before = screen.list.value;
		expect(await framed(screen, () => rows.write([put(5, 5), put(4, 4)], context))).toEqual([]);
		expect(screen.list.value).toEqual(before);
		await close();
	});

	it("sends each field edit of rows replaced where they stand next to each other at its row", async () => {
		const { rows, screen, close } = await hosted(4, 0);
		await rows.write([put(3, 30), put(2, 20), put(1, 10)], context);
		expect(await framed(screen, () => rows.write([put(3, 31), put(2, 21)], context))).toEqual([
			[
				["s", ["rows", 0, "touched"], 31],
				["s", ["rows", 1, "touched"], 21],
			],
		]);
		await close();
	});

	// Round 7 (Fable): a row put where another went out in one transaction was sent as a field diff of the other row.
	it("sends a row put where a row of another key went out as a splice, not as the other row's diff", async () => {
		const { rows, screen, close } = await hosted(4, 0);
		await rows.write([put(3, 30), put(2, 20), put(1, 10)], context);
		const frames = await framed(screen, () =>
			rows.replace({ drop: 2, put: { id: 7, group: "a", touched: 20 } }, context),
		);
		expect(frames).toEqual([[["p", ["rows"], 1, 1, [{ id: 7, touched: 20 }]]]]);
		expect(ids(screen.list.value)).toEqual([3, 7, 1]);
		await close();
	});

	// Round 8: the rows a splice spans that keep their order stay (the most of them); a row moved past rows written again
	// unchanged sent those rows whole when it moved behind them.
	it("sends a row moved past rows written again unchanged as one out and one in, nothing for the rows it passed", async () => {
		const { rows, screen, close } = await hosted(4, 0);
		await rows.write([put(3, 30), put(2, 20), put(1, 10)], context);
		const behind = await framed(screen, () => rows.write([put(3, 5), put(2, 20), put(1, 10)], context));
		expect(behind).toEqual([
			[
				["p", ["rows"], 0, 1, []],
				["p", ["rows"], 2, 0, [{ id: 3, touched: 5 }]],
			],
		]);
		expect(ids(screen.list.value)).toEqual([2, 1, 3]);
		const front = await framed(screen, () => rows.write([put(3, 40), put(2, 20), put(1, 10)], context));
		expect(front).toEqual([
			[
				["p", ["rows"], 0, 0, [{ id: 3, touched: 40 }]],
				["p", ["rows"], 3, 1, []],
			],
		]);
		expect(ids(screen.list.value)).toEqual([3, 2, 1]);
		await close();
	});

	it("sends a row moved within the rows a splice spans as one out and one in, and the rows next to it as edits", async () => {
		const { rows, screen, close } = await hosted(4, 0);
		await rows.write([put(4, 40), put(3, 30), put(2, 20), put(1, 10)], context);
		// One transaction: 3 edited where it stands, 2 moved in front of 3 (one splice spans rows 3 and 2).
		const frames = await framed(screen, () => rows.write([put(3, 31), put(2, 35)], context));
		expect(ids(screen.list.value)).toEqual([4, 2, 3, 1]);
		const replayed = frames.reduce<JsonValue>((value, ops) => applyImmutable(value, ops as never), {
			rows: [40, 30, 20, 10].map((touched, at) => ({ id: 4 - at, touched })),
			moreAfter: false,
		});
		expect(replayed).toEqual(screen.list.value);
		await close();
	});
});

describe("what a failed list keeps", () => {
	// Round 7 (Astra M5): the value's baseline (the window it was made from, its rows) stayed after the window closed:
	// refused arguments kept the closed window, a replacement that failed kept the retired provider's query.
	// Round 8 (Astra, should): the decoder's rows are the window's stored rows; a list that kept its decoding kept them
	// after the window went.
	it("keeps no closed window after refused arguments, nor its rows, only its last value's failure", async () => {
		const windows = instancesOf(ListWindow, "open");
		const { screen, store, close } = await hosted(2, 6);
		const old = windows.at(-1)!;
		/** A stored row of `window`: taken here, so nothing of the test's frame holds it. */
		const storedRow = (window: WeakRef<ListWindow>) => new WeakRef(window.deref()!.rows()[0]!);
		const row = storedRow(old);
		const parts = store.export(context);
		try {
			await parts.next();
			const outcome = screen.more(context).catch((error: Error) => error.message);
			await flushed();
			await screen.show("refused", context);
			expect(await outcome).toMatch(/args/);
			await expectCollected(old, row);
			expect(() => screen.list.value).toThrow(/args/);
		} finally {
			await parts.return?.(undefined);
			await close();
		}
	});

	it("keeps no retired provider's query after its successor's first rows cannot be mapped", async () => {
		const previous: StoreProbe = { queries: [] };
		const { screen, host, plugins, close } = await hosted(2, 6, undefined, previous);
		const old = previous.queries![0]!;
		await host.reload([storePlugin("desc", { unmapped: 6 }), plugins.screen], context);
		await flushed();
		expect(() => screen.list.value).toThrow("a row the mapping cannot read");
		await expectCollected(old);
		await close();
	});
});

describe("a list nobody follows (ERNDL-1242; list design D3)", () => {
	/** The world's store with `count` notes of board "b" (ids 1 to `count`, the last the newest), and the server's board. */
	async function filled(count: number) {
		const world = await followedWorld();
		const store = await world.server.get(FollowedStore, {}, context);
		for (let id = 1; id <= count; id++) await store.add({ board: "b", id, author: "ann" }, context);
		const board = await world.server.get(FollowedBoard, { board: "b" }, context);
		return { world, store, board };
	}

	/** The reads of the notes table in the store's index. */
	const notesReads = (world: Awaited<ReturnType<typeof followedWorld>>) =>
		world.store.reads.on("followed.store:notes")?.size ?? 0;

	/** Lets the queued pause checks run. */
	const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

	it("has no window until followed, a first page then; nothing followed, its reads leave the index and it starts over", async () => {
		const { world, board } = await filled(5);
		expect(notesReads(world)).toBe(0);
		const watch = await board.list.watch(context);
		expect(board.list.value.rows.map(({ id }) => id)).toEqual([5, 4]);
		await board.more(context);
		expect(board.list.value.rows.map(({ id }) => id)).toEqual([5, 4, 3, 2]);
		expect(notesReads(world)).toBeGreaterThan(0);
		await watch.stop();
		await settled();
		expect(notesReads(world)).toBe(0);
		expect(() => board.list.value).toThrow("a followed member has a value only while something follows it");
		const again = await board.list.watch(context);
		expect([again.value.rows.map(({ id }) => id), again.value.moreAfter]).toEqual([[5, 4], true]);
		await world.close();
	});

	it("answers a `more` still waiting when it pauses with null, without waiting for its load; the next follow is a first page", async () => {
		const { world, board } = await filled(6);
		const watch = await board.list.watch(context);
		// A store export holds the commit queue: the `more` waits for its load.
		const exporting = world.store.export(context);
		await exporting.next();
		let answer: unknown = "waiting";
		const more = board.more(context).then((value) => {
			answer = value;
		});
		await flushed();
		expect(answer).toBe("waiting");
		await watch.stop();
		await settled();
		expect(answer).toBeNull();
		await exporting.return?.(undefined);
		await more;
		const again = await board.list.watch(context);
		expect(again.value.rows.map(({ id }) => id)).toEqual([6, 5]);
		await world.close();
	});

	it("rejects a watch waiting for its first value with its first run's failure, directly and through a derive", async () => {
		const world = await followedWorld();
		const Bad = local("list.bad", {
			version: 1,
			params: {},
			members: {
				direct: listOf(obj({ id: int(), at: int(), author: str() })),
				derived: listOf(obj({ id: int(), at: int(), author: str() })),
			},
		});
		await world.server.reload(
			[
				{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) },
				{
					name: "@test/bad",
					facet: defineFacet<TestPrincipal>((h) =>
						h.serve(Bad, (_params, self) => {
							const notes = self.get(FollowedStore, {}).notes.of;
							// Arguments its schema refuses: each list's first run fails.
							const direct = self.list("direct", [[notes, { board: 7 as never }]], { first: 2 });
							const derived = self.list("derived", [[notes, { board: 8 as never }]], { first: 2 });
							return { direct: direct.value, derived: self.derive([derived.value], ([value]) => value) };
						}),
					),
				},
			],
			context,
		);
		await world.server.get(FollowedStore, {}, context);
		const bad = await world.server.get(Bad, {}, context);
		await expect(bad.direct.watch(context)).rejects.toMatchObject({ code: "invalid" });
		await expect(bad.derived.watch(context)).rejects.toMatchObject({ code: "invalid" });
		await world.close();
	});

	it("answers `more` with null and loads nothing while nobody follows it", async () => {
		const { world, board } = await filled(5);
		const runs = world.runs();
		expect(await board.more(context)).toBeNull();
		await settled();
		expect([world.runs() - runs, notesReads(world)]).toEqual([0, 0]);
		await world.close();
	});

	it("keeps none of its rows once paused (GC)", async () => {
		const { world, board } = await filled(3);
		// The watch goes with its scope: a stopped watch's own value is the test's to keep or drop.
		const row = await (async () => {
			const watch = await board.list.watch(context);
			const first = new WeakRef(board.list.value.rows[0]!);
			await watch.stop();
			return first;
		})();
		await settled();
		await expectCollected(row);
		await world.close();
	});

	it("of a restarted object comes back with the rows it had for a holder that follows it: one frame, no failure", async () => {
		const { world, board } = await filled(5);
		const watch = await board.list.watch(context);
		await board.more(context);
		const calls = changesOf(watch);
		await world.server.reload(
			[{ name: "@test/followed", facet: defineFacet<TestPrincipal>((h) => serveFollowed(h, world.probe)) }],
			context,
		);
		await flushed();
		expect(board.list.value.rows.map(({ id }) => id)).toEqual([5, 4, 3, 2]);
		expect(calls.filter((call) => call.kind === "failed")).toEqual([]);
		await world.close();
	});
});
