// Group commit: batching, gates, outcomes, and randomized interleavings.

import { type ConversationId, type EntryId, SessionFailed } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { SessionImpl } from "../../../../src/session/session.ts";
import { context, flush } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import { bump, DEFERRED, Note, notes, open, Shared, settleOrder } from "./group-commit-test-support.ts";

describe("group commit: batching", () => {
	it("stores the commits admitted while a call is in flight in one call, each with its seq, published in order", async () => {
		const { storage, session, ids, published } = await open(3);
		const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const ran: string[] = [];
		const second = session.commit(async (tx) => {
			(await tx.doc(Note, b)).n++;
			ran.push("b");
		}, context);
		const third = session.commit(async (tx) => {
			(await tx.doc(Note, c)).n++;
			ran.push("c");
		}, context);
		// Their callbacks run while the first commit is in flight: they touch nothing it writes.
		await eventually(() => ran.length === 2);
		expect(published).toHaveLength(0);
		const order = settleOrder({ a: first, b: second, c: third });
		held.release();
		await Promise.all([first, second, third]);
		expect(order).toEqual(["a", "b", "c"]);
		expect(storage.calls.slice(-2).map((call) => call.length)).toEqual([1, 2]);
		const seqs = published.map((publication) => (publication.kind === "stored" ? publication.seq : 0));
		expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
		expect(new Set(seqs).size).toBe(3);
		await session.close(context);
	});
});

describe("group commit: gates", () => {
	it("makes a read of an entry ID leaked by an unpublished commit wait for its publication", async () => {
		const { storage, session, ids } = await open(1);
		const held = storage.hold();
		let leaked: EntryId | undefined;
		const appending = session.commit(async (tx) => {
			leaked = (await tx.appendEntry(ids[0]!, { kind: "note" })).id;
		}, context);
		await held.entered;
		const reading = session.commit((tx) => tx.entry(leaked!), context);
		expect(await settled(reading)).toBe(false);
		held.release();
		await appending;
		expect((await reading)?.id).toBe(leaked);
		await session.close(context);
	});

	it("makes a job wait for an unpublished creation at a document address instead of creating it again", async () => {
		const { storage, session } = await open(0);
		const held = storage.hold();
		const first = session.commit(async (tx) => {
			(await tx.doc(Shared)).n++;
		}, context);
		await held.entered;
		const second = session.commit(async (tx) => {
			const shared = await tx.doc(Shared);
			shared.n++;
			return shared.n;
		}, context);
		expect(await settled(second)).toBe(false);
		held.release();
		await first;
		expect(await second).toBe(2);
		const creations = storage.calls
			.flat(2)
			.filter((write) => write.type === "document.create" && write.record.kind === Shared.definition.kind);
		expect(creations).toHaveLength(1);
		await session.close(context);
	});

	it("makes a write to a conversation an unpublished commit creates wait for it", async () => {
		const { storage, session } = await open(0);
		const held = storage.hold();
		let leaked: ConversationId | undefined;
		const creating = session.commit(async (tx) => {
			leaked = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
		}, context);
		await held.entered;
		const appending = session.commit((tx) => tx.appendEntry(leaked!, { kind: "note" }), context);
		expect(await settled(appending)).toBe(false);
		held.release();
		await creating;
		expect((await appending).conversationId).toBe(leaked);
		await session.close(context);
	});

	it("makes each read of the entries of a conversation an unpublished commit creates wait for its creation", async () => {
		// The Session's own helpers (newest entry, head marker), a transaction's scan, and the line's reads, each alone
		// behind the creation, of a conversation Storage does not have yet.
		const reads: Record<string, (session: SessionImpl, id: ConversationId) => Promise<unknown>> = {
			latestEntryId: (session, id) => session.commit((tx) => tx.latestEntryId(id), context),
			latestHeadMarker: (session, id) => session.commit((tx) => tx.latestHeadMarker(id), context),
			"tx.scanEntries": (session, id) =>
				session.commit(async (tx) => (await tx.scanEntries({ conversationId: id }, 1)).items, context),
			"line scanEntries": (session, id) =>
				session.readOnLine(
					async (line) => (await line.scanEntries({ conversationId: id }, 1, undefined, context)).items,
				),
			"line findLatestHeadMarker": (session, id) =>
				session.readOnLine((line) => line.findLatestHeadMarker(id, undefined, context)),
		};
		for (const [name, read] of Object.entries(reads)) {
			const { storage, session } = await open(0);
			const held = storage.hold();
			let leaked: ConversationId | undefined;
			const creating = session.commit(async (tx) => {
				leaked = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			}, context);
			await held.entered;
			const reading = read(session, leaked!);
			await flush();
			held.release();
			await creating;
			const result = await reading.then(
				(value) => ({ value }),
				(error: unknown) => ({ error }),
			);
			expect(result, name).toEqual({ value: Array.isArray((result as { value?: unknown }).value) ? [] : undefined });
			await session.close(context);
		}
	});

	it("makes a scan that cannot be keyed wait for every unpublished commit", async () => {
		const { storage, session } = await open(0);
		const held = storage.hold();
		const creating = session.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		await held.entered;
		const scanning = session.commit(
			async (tx) => (await tx.scanConversations({}, 10)).items.map((c) => c.id),
			context,
		);
		expect(await settled(scanning)).toBe(false);
		held.release();
		expect(await scanning).toContain(await creating);
		await session.close(context);
	});

	it("makes a line read after an un-awaited commit see it", async () => {
		const { storage, session, ids } = await open(1);
		const held = storage.hold();
		let leaked: EntryId | undefined;
		void session.commit(async (tx) => {
			leaked = (await tx.appendEntry(ids[0]!, { kind: "note" })).id;
		}, context);
		await held.entered;
		const reading = session.readOnLine((storage) => storage.entry(leaked!, context));
		await flush();
		held.release();
		expect((await reading)?.entry.id).toBe(leaked);
		await session.close(context);
	});

	it("makes a reader of a document whose held changes an unpublished commit stores wait, and store them once", async () => {
		const { storage, session, ids } = await open(1);
		const id = ids[0]!;
		await bump(session, id);
		await bump(session, id, DEFERRED);
		// The first commit only reads the held document: storing its held changes is its write of it.
		const held = storage.hold();
		const storing = session.commit(async (tx) => {
			await tx.doc(Note, id);
			await tx.appendEntry(id, { kind: "a" });
		}, context);
		await held.entered;
		let read = false;
		const reading = session.commit(async (tx) => {
			await tx.doc(Note, id);
			read = true;
			await tx.appendEntry(id, { kind: "b" });
		}, context);
		await flush();
		expect(read).toBe(false);
		held.release();
		await Promise.all([storing, reading]);
		const changes = storage.calls
			.slice(-2)
			.map((call) => call.flat().filter((write) => write.type === "document.change"));
		expect(changes.map((writes) => writes.length)).toEqual([1, 0]);
		const record = (await storage.findDocument(
			{ kind: Note.definition.kind, scope: { kind: "conversation", conversationId: id } },
			"current",
			context,
		))!;
		expect((await storage.document(record.id, "current", context))?.deltasSinceBase).toBe(1);
		await session.close(context);
	});

	it("makes a reader of a document held by a deferred commit behind a call wait for it, and store it", async () => {
		const { storage, session, ids, published } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, a);
		const held = storage.hold();
		const first = bump(session, b);
		await held.entered;
		const deferredCommit = session.commit(
			async (tx) => {
				(await tx.doc(Note, a)).n = 5;
			},
			context,
			DEFERRED,
		);
		const reader = bump(session, a);
		await flush();
		// Nothing is published while the first commit is in flight, the deferred one neither.
		expect(published).toHaveLength(1);
		held.release();
		await Promise.all([first, deferredCommit]);
		expect(await reader).toBe(5);
		// The reader's own batch stored what the deferred commit held.
		const stored = storage.calls.at(-1)!.flat();
		expect(stored.filter((write) => write.type === "document.change")).toHaveLength(1);
		await session.close(context);
		expect(await notes(storage, [a, b])).toEqual([6, 1]);
	});
});

describe("group commit: outcomes", () => {
	it("delivers a read, a commit without writes, a callback error, and a deferred commit after an earlier commit", async () => {
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const order = settleOrder({
			first,
			read: session.readOnLine(async () => "read"),
			none: session.commit(async () => "none", context),
			error: session.commit(async () => {
				throw new Error("own");
			}, context),
			deferred: bump(session, b, DEFERRED),
		});
		await flush();
		expect(order).toEqual([]);
		held.release();
		await eventually(() => order.length === 5);
		// A callback's own error affects only its job.
		expect(order).toEqual(["first", "read", "none", "error!", "deferred"]);
		await session.close(context);
	});

	it("makes every outcome after a fatal failure SessionFailed, and keeps the earlier ones", async () => {
		const { storage, session, ids } = await open(4);
		const [a, b, c, d] = ids as [ConversationId, ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const stored = bump(session, b);
		const refused = session.commit((tx) => tx.appendEntry(c, { kind: "refuse" }), context);
		const after = bump(session, d);
		const read = session.readOnLine(async () => "read");
		storage.refuse = (writes) => writes.some((write) => write.type === "entry" && write.value.kind === "refuse");
		// Every callback has run, so the three are admitted while the first call is in flight.
		await flush();
		held.release();
		expect(await first).toBe(0);
		expect(await stored).toBe(0);
		await expect(refused).rejects.toThrow("refused");
		await expect(after).rejects.toBeInstanceOf(SessionFailed);
		await expect(read).rejects.toBeInstanceOf(SessionFailed);
		expect(await session.closed).toEqual({ kind: "failed", error: new Error("refused") });
		// One call stored the first two of the three batches it got; the refused one and the one after it are not stored.
		expect(storage.calls.at(-1)).toHaveLength(3);
		expect(await notes(storage, [a, b, d])).toEqual([1, 1, 0]);
	});
});

describe("group commit: randomized interleavings", () => {
	/** A small deterministic generator, so a failing seed reproduces. */
	function random(seed: number): () => number {
		let state = seed;
		return () => {
			state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
			return state / 2_147_483_648;
		};
	}

	for (const seed of [1, 7, 42, 1_234, 99_991]) {
		it(`stores, publishes, and reads only what an order of the commits implies (seed ${seed})`, async () => {
			const next = random(seed);
			const { storage, session, ids } = await open(4);
			const log = ids[0]!;
			storage.latency = () => Math.floor(next() * 3);
			const refuseAt = seed % 2 === 0 ? Math.floor(next() * 60) : -1;
			storage.refuse = (writes) =>
				writes.some(
					(write) => write.type === "entry" && (write.value.data as { index?: number })?.index === refuseAt,
				);
			// Per commit, in line order: the notes it increments and the values it read.
			const plans: ConversationId[][] = [];
			const reads: (number[] | undefined)[] = [];
			const outcomes: Promise<unknown>[] = [];
			for (let index = 0; index < 60; index++) {
				const touched = ids.filter(() => next() < 0.4);
				plans.push(touched);
				const outcome = session.commit(async (tx) => {
					const values: number[] = [];
					for (const id of touched) values.push((await tx.doc(Note, id)).n++);
					reads[index] = values;
					await tx.appendEntry(log, { kind: "log", data: { index } });
				}, context);
				outcome.catch(() => {});
				outcomes.push(outcome);
				const pause = next();
				if (pause < 0.3) await outcome.catch(() => {});
				else if (pause < 0.5) await flush();
			}
			const results = await Promise.allSettled(outcomes);
			if (refuseAt >= 0) await session.closed;
			else await session.close(context);
			// Outcomes match storage: a commit resolved exactly when its log entry is stored.
			const reopened = new SessionImpl(storage.reopen());
			const logged = new Set<number>();
			const entries = await reopened.commit((tx) => tx.scanEntries({ conversationId: log }, 1_000), context);
			for (const entry of entries.items) logged.add((entry.data as { index: number }).index);
			const stored = results.map((result) => result.status === "fulfilled");
			for (const [index, ok] of stored.entries()) expect(logged.has(index), `commit ${index}`).toBe(ok);
			// Each callback read every earlier stored increment of what it touched, and nothing else.
			for (const [index, values] of reads.entries()) {
				if (values === undefined) continue;
				for (const [position, id] of plans[index]!.entries()) {
					const expected = plans
						.slice(0, index)
						.filter((touched, earlier) => stored[earlier] && touched.includes(id));
					expect(values[position], `commit ${index} read of ${id}`).toBe(expected.length);
				}
			}
			// Storage equals the stored commits replayed in order.
			for (const id of ids) {
				const increments = plans.filter((touched, index) => stored[index] && touched.includes(id)).length;
				expect((await reopened.snapshot(Note, id, context))?.n ?? 0).toBe(increments);
			}
			expect(session.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
			await reopened.close(context);
		});
	}
});
