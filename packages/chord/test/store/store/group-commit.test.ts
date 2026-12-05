// Group commit.

import { NOOP_TELEMETRY_CONTEXT, NOOP_TELEMETRY_METRICS } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withTelemetry } from "../../../src/context/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { Batch } from "../../../src/state/internal.ts";
import { importStore } from "../../../src/store/archive/import.ts";
import { sqliteBackend } from "../../../src/store/backend.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { changeDocument, createDocument } from "../../../src/store/engine.ts";
import { openStore } from "../../../src/store/store.ts";
import { stageTable } from "../../../src/store/tables/table-writes.ts";
import { metered, rejection } from "../../support/observation.ts";
import { exported, faultyStore, holdNextCommit } from "../../support/stores.ts";
import { ADDRESS, BASE, BROKEN, created, Edits, memoryStore, recording, TABLE } from "./store-test-support.ts";

describe("group commit", () => {
	/** A store on `:memory:` counting its backend transactions. */
	async function countingStore(options?: { readonly outbox?: boolean }) {
		const db = await openNodeSqliteDatabase(":memory:");
		const transaction = db.transaction.bind(db);
		let transactions = 0;
		db.transaction = (callback) => {
			transactions++;
			return transaction(callback);
		};
		const store = await openStore(sqliteBackend(db), context, options);
		// Opening's own transactions (the schema) do not count.
		const opened = transactions;
		return { store, transactions: () => transactions - opened };
	}

	/** A fence recording `name`'s admission and adoption into `events`. */
	const traced = (events: string[], name: string, admit = true) => ({
		admit: () => {
			events.push(`admit ${name}`);
			return admit;
		},
		adopt: (seq: number, ids: readonly number[]) => void events.push(`adopt ${name} ${seq} ${ids}`),
	});

	const create = (key: string) => createDocument({ ...ADDRESS, key }, BASE, "{}");

	it("writes the commits queued behind a running step in one transaction, one seq, outbox commit and adoption each", async () => {
		const { store, transactions } = await countingStore({ outbox: true });
		const events: string[] = [];
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], traced(events, "a"), context);
		await held.entered;
		const queued = ["b", "c", "d"].map((key) => store.commit([create(key)], traced(events, key), context));
		// Admitted at the group's turn, not when queued.
		expect(events).toEqual(["admit a"]);
		held.release();
		expect(await Promise.all([running, ...queued])).toEqual([1, 2, 3, 4]);
		expect(events).toEqual([
			"admit a",
			"adopt a 1 2",
			"admit b",
			"admit c",
			"admit d",
			"adopt b 2 3",
			"adopt c 3 4",
			"adopt d 4 5",
		]);
		expect(transactions()).toBe(2);
		expect([store.lastSeq, store.nextId]).toEqual([4, 6]);
		const outbox = await store.outbox!.read(0, 10, context);
		expect(outbox.map((commit) => [commit.seq, commit.nextId])).toEqual([
			[1, 3],
			[2, 4],
			[3, 5],
			[4, 6],
		]);
		const meta = await store.read(
			(executor) => executor.get<{ last_seq: number; next_id: number }>("SELECT last_seq, next_id FROM chord_meta"),
			context,
		);
		expect(meta).toEqual({ last_seq: 4, next_id: 6 });
	});

	it("writes the metadata once per group: three statements per delta with its outbox commit, plus one (cost guard)", async () => {
		const store = await memoryStore({ outbox: true });
		const id = await created(store);
		const held = holdNextCommit(store);
		const running = store.commit([create("held")], recording().fence, context);
		await held.entered;
		const telemetry = await metered();
		const deltas = [1, 2, 3].map((n) => {
			const ops = [["s", ["n"], n]] as const;
			return store.commit(
				[changeDocument(id, n, { kind: "delta", version: 1, ops }, JSON.stringify(ops))],
				recording().fence,
				telemetry.context,
			);
		});
		held.release();
		await Promise.all([running, ...deltas]);
		expect(telemetry.counts()).toEqual({ "chord.store.commits": 3, "chord.store.statements": 3 * 3 + 1 });
	});

	it("rolls a group back when one commit's writes throw, then runs each alone: only that one is refused", async () => {
		const { store, transactions } = await countingStore();
		const told: unknown[] = [];
		store.attach({ failed: (error) => told.push(error), batch: new Batch(() => {}, undefined) });
		const events: string[] = [];
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], traced(events, "a"), context);
		await held.entered;
		const before = store.commit([create("b")], traced(events, "b"), context);
		const broken = store.commit([create("x"), BROKEN], traced(events, "x"), context);
		const after = store.commit([create("c")], traced(events, "c"), context);
		held.release();
		expect(await running).toBe(1);
		expect(await before).toBe(2);
		expect(String(await rejection(broken))).toContain("no such table");
		expect(await after).toBe(3);
		// Admitted once, at the group's entry; the solo runs do not admit again. The rolled back ids stay unused (D3).
		expect(events).toEqual(["admit a", "adopt a 1 2", "admit b", "admit x", "admit c", "adopt b 2 5", "adopt c 3 7"]);
		// The held step, the rolled back group, then b, x (refused) and c alone.
		expect([transactions(), told, store.lastSeq]).toEqual([5, [], 3]);
		const keys = await store.read(
			(executor) => executor.all<{ key: string }>("SELECT key FROM chord_documents ORDER BY id"),
			context,
		);
		expect(keys.map((row) => row.key)).toEqual(["a", "b", "c"]);
	});

	it("rejects a commit its fence refuses at the group's entry released, writing nothing; the others commit", async () => {
		const store = await memoryStore();
		const events: string[] = [];
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], traced(events, "a"), context);
		await held.entered;
		const first = store.commit([create("b")], traced(events, "b"), context);
		const cut = store.commit([create("x")], traced(events, "x", false), context);
		const last = store.commit([create("c")], traced(events, "c"), context);
		held.release();
		expect(await Promise.all([running, first, last])).toEqual([1, 2, 3]);
		expect(await rejection(cut)).toMatchObject({ code: "released", reason: "discarded" });
		expect(events.slice(2)).toEqual(["admit b", "admit x", "admit c", "adopt b 2 3", "adopt c 3 4"]);
	});

	it("keeps queue order: a series, an export or an empty commit queued after a group ends it", async () => {
		const store = await memoryStore();
		const events: string[] = [];
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], traced(events, "a"), context);
		await held.entered;
		const grouped = store.commit([create("b")], traced(events, "b"), context);
		const series = store.commitSeries(
			[{ check: async () => {}, writes: [create("s")] }],
			(_index, seq) => events.push(`receive s ${seq}`),
			context,
		);
		const afterSeries = store.commit([create("c")], traced(events, "c"), context);
		const empty = store.commit([], traced(events, "empty"), context);
		const afterEmpty = store.commit([create("d")], traced(events, "d"), context);
		held.release();
		await Promise.all([running, grouped, series, afterSeries, empty, afterEmpty]);
		expect(events).toEqual([
			"admit a",
			"adopt a 1 2",
			"admit b",
			"adopt b 2 3",
			"receive s 3",
			"admit c",
			"adopt c 4 5",
			"admit empty",
			"adopt empty 4 ",
			"admit d",
			"adopt d 5 6",
		]);
	});

	it("runs a commit issued while a group runs at the next turn: a running group takes no more commits", async () => {
		const store = await memoryStore();
		const events: string[] = [];
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], traced(events, "a"), context);
		await held.entered;
		let late: Promise<number> | undefined;
		const issuing = {
			admit: () => true,
			adopt: (seq: number) => {
				events.push(`adopt b ${seq}`);
				late = store.commit([create("late")], traced(events, "late"), context);
			},
		};
		const grouped = [
			store.commit([create("b")], issuing, context),
			store.commit([create("c")], traced(events, "c"), context),
		];
		held.release();
		await Promise.all([running, ...grouped]);
		expect(await late).toBe(4);
		expect(events).toEqual([
			"admit a",
			"adopt a 1 2",
			"admit c",
			"adopt b 2",
			"adopt c 3 4",
			"admit late",
			"adopt late 4 5",
		]);
	});

	it("lets a later commit of a group see the table records an earlier one changed", async () => {
		const store = await memoryStore();
		const { version, record: columns, key, fingerprint } = Edits;
		const table = stageTable({ kind: "table", table: TABLE, version, state: "ready", columns, key, fingerprint });
		const seen: (number | undefined)[] = [];
		const sees: StagedWrite = {
			order: "write",
			apply: async (step) => {
				seen.push(step.table(TABLE)?.version);
				return [];
			},
		};
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const commits = [
			store.commit([table], recording().fence, context),
			store.commit([sees], recording().fence, context),
		];
		held.release();
		await Promise.all([running, ...commits]);
		expect(seen).toEqual([1]);
		expect(store.table(TABLE)?.version).toBe(1);
	});

	it.each([
		["BEGIN IMMEDIATE", undefined],
		["COMMIT", undefined],
		["ROLLBACK", BROKEN],
	] as const)("a failed %s of a group is an unknown outcome: every commit rejects storage_failed, the host told once", async (at, write) => {
		const { store, fail } = await faultyStore();
		const told: unknown[] = [];
		store.attach({ failed: (error) => told.push(error), batch: new Batch(() => {}, undefined) });
		const held = holdNextCommit(store);
		// Armed after the held step's `COMMIT`, before the group's turn: the group's statement fails.
		const running = store.commit([create("a")], { admit: () => true, adopt: () => fail(at) }, context);
		await held.entered;
		const group = [
			store.commit([create("b")], recording().fence, context),
			store.commit([write ?? create("c")], recording().fence, context),
		];
		held.release();
		expect(await running).toBe(1);
		for (const commit of group) {
			expect(await rejection(commit)).toMatchObject({ code: "unavailable", reason: "storage_failed" });
		}
		expect([told.length, store.lastSeq]).toEqual([1, 1]);
	});

	it("stops the store when an adoption in a group throws: it and the ones after it reject, the ones before stand", async () => {
		const store = await memoryStore();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const throwing = {
			admit: () => true,
			adopt: () => {
				throw new Error("adopt threw");
			},
		};
		const first = store.commit([create("b")], recording().fence, context);
		const second = store.commit([create("c")], throwing, context);
		const third = store.commit([create("d")], recording().fence, context);
		held.release();
		expect(await Promise.all([running, first])).toEqual([1, 2]);
		expect(await rejection(second)).toMatchObject({ reason: "storage_failed" });
		expect(await rejection(third)).toMatchObject({ reason: "storage_failed" });
		expect(await rejection(store.read(async () => 1, context))).toMatchObject({ reason: "storage_failed" });
	});

	it("finishes the admitted commits of a group when the store closes during their solo runs; queued ones are released", async () => {
		const store = await memoryStore();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		// Its second application (the solo run after the group's rollback) waits for the close to begin.
		const gate = Promise.withResolvers<void>();
		const solo = Promise.withResolvers<void>();
		let applications = 0;
		const slow: StagedWrite = {
			order: "write",
			apply: async () => {
				if (++applications === 2) {
					solo.resolve();
					await gate.promise;
				}
				return [];
			},
		};
		const admitted = store.commit([create("b"), slow], recording().fence, context);
		const broken = store.commit([BROKEN], recording().fence, context);
		const later = store.commit([create("c")], recording().fence, context);
		held.release();
		await solo.promise;
		const queued = store.commit([create("q")], recording().fence, context);
		const closed = store.close(context);
		gate.resolve();
		expect(await running).toBe(1);
		expect(await admitted).toBe(2);
		expect(String(await rejection(broken))).toContain("no such table");
		expect(await later).toBe(3);
		expect(await rejection(queued)).toMatchObject({ code: "released" });
		await closed;
	});

	it("refuses the admitted commits after a backend failure while the store closes", async () => {
		const { store, fail } = await faultyStore();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		// Its second application is its solo run after the group's rollback: the close and the failure land there.
		const gate = Promise.withResolvers<void>();
		const solo = Promise.withResolvers<void>();
		let applications = 0;
		const slow: StagedWrite = {
			order: "write",
			apply: async () => {
				if (++applications === 2) {
					solo.resolve();
					await gate.promise;
				}
				return [];
			},
		};
		const first = store.commit([create("b"), slow], recording().fence, context);
		const broken = store.commit([BROKEN], recording().fence, context);
		const last = store.commit([create("c")], recording().fence, context);
		held.release();
		expect(await running).toBe(1);
		await solo.promise;
		fail("COMMIT");
		const closed = store.close(context);
		gate.resolve();
		for (const commit of [first, broken, last]) {
			expect(await rejection(commit)).toMatchObject({ code: "unavailable", reason: "storage_failed" });
		}
		await closed;
		expect(store.lastSeq).toBe(1);
	});

	it("runs a group that would pass the end of the seq range alone: the commits that fit are stored", async () => {
		const [manifest, ...rest] = await exported(await memoryStore());
		const parts = [{ ...manifest!, lastSeq: Number.MAX_SAFE_INTEGER - 2 }, ...rest];
		const store = await importStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), parts, context);
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const fits = store.commit([create("b")], recording().fence, context);
		const past = store.commit([create("c")], recording().fence, context);
		held.release();
		expect(await Promise.all([running, fits])).toEqual([Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER]);
		expect(await rejection(past)).toMatchObject({ code: "unavailable", reason: "storage_failed" });
	});

	it("rejects a grouped commit whose admission throws with that error; the others commit, the queue goes on", async () => {
		const store = await memoryStore();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const thrown = new Error("admit threw");
		const throwing = {
			admit: () => {
				throw thrown;
			},
			adopt: () => {},
		};
		const refused = store.commit([create("x")], throwing, context);
		const admitted = store.commit([create("b")], recording().fence, context);
		held.release();
		expect(await rejection(refused)).toBe(thrown);
		expect(await Promise.all([running, admitted])).toEqual([1, 2]);
		expect(await store.commit([create("c")], recording().fence, context)).toBe(3);
	});

	it("refuses the admitted commits after a maintenance write fails while the store closes", async () => {
		const { store, fail } = await faultyStore();
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const gate = Promise.withResolvers<void>();
		const solo = Promise.withResolvers<void>();
		let applications = 0;
		const slow: StagedWrite = {
			order: "write",
			apply: async () => {
				if (++applications === 2) {
					solo.resolve();
					await gate.promise;
				}
				return [];
			},
		};
		const first = store.commit([create("b"), slow], recording().fence, context);
		const broken = store.commit([BROKEN], recording().fence, context);
		const last = store.commit([create("c")], recording().fence, context);
		held.release();
		expect(await running).toBe(1);
		await solo.promise;
		// Queued behind the solo run's transaction; its COMMIT fails once the store is closing.
		const maintenance = store.maintain(async (executor) => {
			await executor.run("SELECT 1");
			fail("COMMIT");
		});
		const closed = store.close(context);
		gate.resolve();
		expect(await first).toBe(2);
		expect(await rejection(maintenance)).toMatchObject({ code: "released" });
		await rejection(broken);
		expect(await rejection(last)).toMatchObject({ code: "unavailable", reason: "storage_failed" });
		await closed;
		expect(store.lastSeq).toBe(2);
	});

	it("rejects a group's commits with what its turn throws after COMMIT, and the queue goes on", async () => {
		const store = await memoryStore();
		const thrown = new Error("listener threw");
		store.attach({
			failed: () => {
				throw thrown;
			},
			batch: new Batch(() => {}, undefined),
		});
		const throwing = {
			admit: () => true,
			adopt: () => {
				throw new Error("adopt threw");
			},
		};
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const group = [
			store.commit([create("b")], throwing, context),
			store.commit([create("c")], recording().fence, context),
		];
		held.release();
		expect(await running).toBe(1);
		for (const commit of group) expect(await rejection(commit)).toBe(thrown);
		expect(await rejection(store.commit([create("d")], recording().fence, context))).toMatchObject({
			reason: "storage_failed",
		});
	});

	it("advances memory commit by commit while a group adopts, as lone steps do", async () => {
		const store = await memoryStore();
		const seen: [number, number, number][] = [];
		const fence = {
			admit: () => true,
			adopt: (seq: number) => void seen.push([seq, store.lastSeq, store.nextId]),
		};
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const group = [store.commit([create("b")], fence, context), store.commit([create("c")], fence, context)];
		held.release();
		await Promise.all([running, ...group]);
		expect(seen).toEqual([
			[2, 2, 4],
			[3, 3, 5],
		]);
	});
	it("stops the store when a metrics adapter throws after a group's COMMIT: memory takes the whole group, no seq repeats", async () => {
		const store = await memoryStore();
		const throwing = withTelemetry(
			{
				...NOOP_TELEMETRY_CONTEXT,
				metrics: {
					...NOOP_TELEMETRY_METRICS,
					counter: () => ({
						add: () => {
							throw new Error("metrics threw");
						},
					}),
				},
			},
			context,
		);
		const held = holdNextCommit(store);
		const running = store.commit([create("a")], recording().fence, context);
		await held.entered;
		const group = [
			store.commit([create("b")], recording().fence, throwing),
			store.commit([create("c")], recording().fence, context),
		];
		held.release();
		expect(await running).toBe(1);
		for (const commit of group) expect(await rejection(commit)).toMatchObject({ reason: "storage_failed" });
		expect(store.lastSeq).toBe(3);
		expect(await rejection(store.commit([create("d")], recording().fence, context))).toMatchObject({
			reason: "storage_failed",
		});
	});

	it("stops the store when a metrics adapter throws after a lone commit's COMMIT too", async () => {
		const store = await memoryStore();
		const throwing = withTelemetry(
			{
				...NOOP_TELEMETRY_CONTEXT,
				metrics: {
					...NOOP_TELEMETRY_METRICS,
					counter: () => ({
						add: () => {
							throw new Error("metrics threw");
						},
					}),
				},
			},
			context,
		);
		const { adopted, fence } = recording();
		expect(await rejection(store.commit([create("a")], fence, throwing))).toMatchObject({ reason: "storage_failed" });
		expect([adopted, store.lastSeq]).toEqual([[], 1]);
		expect(await rejection(store.read(async () => 1, context))).toMatchObject({ reason: "storage_failed" });
	});
});

describe("a turn in line", () => {
	// Round 4 (Astra 2): a commit queued after a turn joined the group queued before it and ran first.
	it("runs after every commit queued before it and before every commit queued after it", async () => {
		const store = await memoryStore();
		const events: string[] = [];
		const commit = (name: string) =>
			store.commit(
				[
					{
						order: "write",
						apply: async () => {
							events.push(`step ${name}`);
							return [];
						},
					},
				],
				{ admit: () => true, adopt: () => void events.push(`adopt ${name}`) },
				context,
			);
		const held = holdNextCommit(store);
		const blocker = store.commit([], { admit: () => true, adopt: () => {} }, context);
		await held.entered;
		const queued = [commit("A"), store.inLine(async () => void events.push("turn")).done, commit("B")];
		held.release();
		await Promise.all([blocker, ...queued]);
		expect(events).toEqual(["step A", "adopt A", "turn", "step B", "adopt B"]);
		await store.close(context);
	});
	// D77 (ERNDL-1177 round 8): a list's load takes the requests asked while it was the last thing queued; anything
	// queued after it closes it to later requests.
	it("is the last thing queued until a commit, a series, an export, a replay, an outbox switch or a turn follows it", async () => {
		const store = await memoryStore();
		const after: [string, () => Promise<unknown>][] = [
			["a commit", () => store.commit([], { admit: () => true, adopt: () => {} }, context)],
			["a series", () => store.commitSeries([], () => {}, context)],
			[
				"an export",
				async () => {
					const parts = store.export(context);
					await parts.next();
					await parts.return?.(undefined);
				},
			],
			[
				"a replay (refused)",
				() =>
					store
						.replay(
							async () => Promise.reject(new Error("refused")),
							() => false,
						)
						.catch(() => {}),
			],
			["an outbox switch", () => store.setOutbox(true, context)],
			["another turn", () => store.inLine(async () => {}).done],
		];
		const closed: string[] = [];
		for (const [what, queue] of after) {
			const work = store.inLine(async () => {});
			expect(work.last).toBe(true);
			await queue();
			if (!work.last) closed.push(what);
			await work.done;
		}
		expect(closed).toEqual(after.map(([what]) => what));
		await store.close(context);
	});
});
