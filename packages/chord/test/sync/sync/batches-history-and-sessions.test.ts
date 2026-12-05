// Batches, remoteHistory and syncing a session between devices.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Context } from "../../../src/context/index.ts";
import { openStore, type Store } from "../../../src/store/store.ts";
import {
	decodeBatch,
	encodeBatch,
	encodeSnapshot,
	type FileSystemSyncRemote,
	foldSession,
	HistoryUnavailableError,
	LOG_START,
	LogFormatError,
	OutboxUnavailableError,
	pullSession,
	readOutbox,
	remoteHead,
	remoteHistory,
	type Seq,
	type SessionSyncMaintenance,
	UnsyncedCommitsError,
	uploadSession,
} from "../../../src/sync/index.ts";
import {
	backend,
	commitAll,
	context,
	device,
	directories,
	entry,
	MemoryState,
	overriding,
	reads,
	remote,
	SESSION,
	seedBatches,
	sessionStore,
	slot,
	tracked,
} from "./sync-test-support.ts";

describe("batches", () => {
	it("round-trip outbox commits through gzip JSON lines", async () => {
		const store = tracked(await sessionStore());
		await commitAll(store, seedBatches());
		const commits = await readOutbox(store, LOG_START, 1000, context);
		expect(commits.length).toBeGreaterThan(0);
		const decoded = [];
		for await (const commit of decodeBatch(encodeBatch(commits))) decoded.push(commit);
		expect(decoded).toEqual(commits);
	});
});

describe("remoteHistory", () => {
	const listing = {
		batches: [{ ...slot(0, 4, "a"), folded: true as const }, slot(4, 10, "a"), slot(10, 12, "b")],
		snapshots: [4],
	};

	it("restores from the newest snapshot along the chain of slots", () => {
		expect(remoteHistory(listing)).toEqual({ snapshot: 4, batches: [slot(4, 10, "a"), slot(10, 12, "b")], head: 12 });
		expect(remoteHead(listing)).toBe(12);
		expect(remoteHistory({ batches: [], snapshots: [] })).toEqual({ batches: [], head: 0 });
	});

	it("continues a copy from its head, also from inside a batch", () => {
		expect(remoteHistory(listing, 4)).toEqual({
			batches: [slot(4, 10, "a"), slot(10, 12, "b")],
			head: 12,
		});
		expect(remoteHistory(listing, 7)).toEqual({
			batches: [slot(4, 10, "a"), slot(10, 12, "b")],
			head: 12,
		});
		expect(remoteHistory(listing, 12)).toEqual({ batches: [], head: 12 });
	});

	it("restores from the newest archive slot along the chain, past an older snapshot; a copy gets the chain as it is", () => {
		const archived = { ...slot(10, 12, "b"), archive: true as const };
		const withArchive = { ...listing, batches: [...listing.batches.slice(0, 2), archived, slot(12, 15, "b")] };
		expect(remoteHistory(withArchive)).toEqual({ batches: [archived, slot(12, 15, "b")], head: 15 });
		expect(remoteHistory(withArchive, 4)).toEqual({
			batches: [slot(4, 10, "a"), archived, slot(12, 15, "b")],
			head: 15,
		});
	});
});

describe("syncing a session between devices", () => {
	it("uploads what was committed since the last upload, trims the outbox, and uploads nothing when nothing was", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const batches = seedBatches();
		await laptop.commit(batches.slice(0, 4));
		const four = (await laptop.store()).lastSeq;
		expect(await laptop.upload()).toEqual({ type: "uploaded", head: four });
		expect((await laptop.store()).outbox!.floor).toBe(four);
		expect(await laptop.upload()).toEqual({ type: "idle" });
		await laptop.commit(batches.slice(4));
		const ten = (await laptop.store()).lastSeq;
		expect(await laptop.upload()).toEqual({ type: "uploaded", head: ten });
		expect((await store.list(SESSION, context)).batches).toEqual([
			slot(0, four, "laptop"),
			slot(four, ten, "laptop"),
		]);
	});

	it("hands a session back and forth: each device continues it as its own", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const phone = device("phone", store);
		const batches = seedBatches();
		await laptop.commit(batches.slice(0, 5));
		await laptop.upload();

		expect(await phone.pull()).toBe((await laptop.store()).lastSeq);
		expect(await reads(await phone.store())).toEqual(await reads(await laptop.store()));
		await phone.commit(batches.slice(5, 7));
		expect((await phone.upload()).type).toBe("uploaded");

		await laptop.pull();
		expect(await reads(await laptop.store())).toEqual(await reads(await phone.store()));
		await laptop.commit(batches.slice(7));
		expect((await laptop.upload()).type).toBe("uploaded");
		await phone.pull();
		expect(await reads(await phone.store())).toEqual(await reads(await laptop.store()));
		expect((await store.list(SESSION, context)).batches.map((batch) => batch.device)).toEqual([
			"laptop",
			"phone",
			"laptop",
		]);
	});

	it("keeps a copy that only pulls in step, with nothing left to upload", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const viewer = device("viewer", store);
		for (const writes of seedBatches()) {
			await laptop.commit([writes]);
			await laptop.upload();
			await viewer.pull();
		}
		expect(await reads(await viewer.store())).toEqual(await reads(await laptop.store()));
		expect(await viewer.upload()).toEqual({ type: "idle" });
	});

	for (const [first, second] of [
		["phone", "laptop"],
		["laptop", "phone"],
	] as const) {
		it(`lets the ${first} keep the session when both continued it and the ${first} uploaded first`, async () => {
			const store = await remote();
			const devices = { laptop: device("laptop", store), phone: device("phone", store) };
			const batches = seedBatches();
			await devices.laptop.commit(batches.slice(0, 5));
			await devices.laptop.upload();
			await devices.phone.pull();
			const shared = (await devices.laptop.store()).lastSeq;
			// Both continue without hearing from each other.
			await devices.laptop.commit(batches.slice(5, 7));
			await devices.phone.commit([entry(100)]);

			const winner = devices[first];
			const loser = devices[second];
			expect((await winner.upload()).type).toBe("uploaded");
			expect(await loser.upload()).toEqual({ type: "diverged", at: shared });
			await expect(loser.pull()).rejects.toThrow(UnsyncedCommitsError);

			// The loser's copy becomes a new session, uploaded whole as an archive (its outbox was trimmed through
			// `shared`); the session restores fresh on that device.
			loser.rename(SESSION, "fork-1");
			const forked = await loser.store("fork-1");
			expect(await loser.upload("fork-1")).toEqual({ type: "uploaded", head: forked.lastSeq });
			expect((await store.list("fork-1", context)).batches[0]).toMatchObject({ after: 0, archive: true });
			const fork = device(second, store);
			await fork.pull("fork-1");
			expect(await reads(await fork.store("fork-1"))).toEqual(await reads(forked));
			await loser.pull();
			expect(await reads(await loser.store())).toEqual(await reads(await winner.store()));
		});
	}

	it("goes on after an upload whose response was lost", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const replica = device("replica", store);
		const batches = seedBatches();
		await laptop.commit(batches.slice(0, 5));
		await laptop.upload();
		const five = (await laptop.store()).lastSeq;
		const bookmark = await laptop.state.get(SESSION, context);
		expect(bookmark?.syncedHead).toBe(five);
		await laptop.commit(batches.slice(5, 7));
		const seven = (await laptop.store()).lastSeq;
		// The remote creates the slot, but its response is lost: no sync state is written, nothing is trimmed.
		const lossy: SessionSyncMaintenance = overriding(store, {
			putBatch: async (...args: Parameters<FileSystemSyncRemote["putBatch"]>) => {
				await store.putBatch(...args);
				throw new Error("response lost");
			},
		});
		await expect(
			uploadSession({
				sessionId: SESSION,
				device: "laptop",
				source: await laptop.store(),
				store: lossy,
				state: laptop.state,
				context,
			}),
		).rejects.toThrow("response lost");
		expect(await laptop.state.get(SESSION, context)).toEqual(bookmark);
		await laptop.commit(batches.slice(7));
		const ten = (await laptop.store()).lastSeq;
		expect(await laptop.upload()).toEqual({ type: "uploaded", head: ten });
		expect((await store.list(SESSION, context)).batches).toEqual([
			slot(0, five, "laptop"),
			slot(five, seven, "laptop"),
			slot(seven, ten, "laptop"),
		]);
		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(await laptop.store()));
	});

	it("reports a remote that lost the session's history as remote_empty, and starts over from a full copy", async () => {
		const laptop = device("laptop", await remote());
		await laptop.commit(seedBatches().slice(0, 4));
		await laptop.upload();
		const synced = (await laptop.store()).lastSeq;
		await laptop.commit(seedBatches().slice(4));
		// The remote's copy was deleted while the bookmark still says `synced`.
		const emptied = await remote();
		const upload = () =>
			laptop.store().then((source) =>
				uploadSession({
					sessionId: SESSION,
					device: "laptop",
					source,
					store: emptied,
					state: laptop.state,
					context,
				}),
			);
		expect(await upload()).toEqual({ type: "remote_empty", at: synced });
		// The host forgets the bookmark: the next upload is the whole store, as an archive (the outbox was trimmed).
		await laptop.state.delete(SESSION, context);
		const source = await laptop.store();
		expect(await upload()).toEqual({ type: "uploaded", head: source.lastSeq });
		expect((await emptied.list(SESSION, context)).batches).toEqual([
			{ ...slot(0, source.lastSeq, "laptop"), archive: true },
		]);
		const replica = device("replica", emptied);
		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(source));
	});

	it("reports a slot the remote refuses for good, keeping its bookmark and outbox", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		await laptop.commit(seedBatches().slice(0, 3));
		const refusing = overriding(store, {
			putBatch: async () => ({ type: "refused", reason: "next_id_regression" }),
		});
		const source = await laptop.store();
		expect(
			await uploadSession({
				sessionId: SESSION,
				device: "laptop",
				source,
				store: refusing,
				state: laptop.state,
				context,
			}),
		).toEqual({ type: "refused", reason: "next_id_regression" });
		expect(await laptop.state.get(SESSION, context)).toBeUndefined();
		expect(source.outbox!.floor).toBe(0);
		// Nothing was written: the remote that accepts takes the same slot.
		expect((await laptop.upload()).type).toBe("uploaded");
	});

	it("refuses to upload a copy that lost uploaded commits, and pulls them back", async () => {
		const store = await remote();
		const batches = seedBatches();
		const laptop = device("laptop", store);
		await laptop.commit(batches.slice(0, 7));
		await laptop.upload();
		const uploaded = (await laptop.store()).lastSeq;
		// A power loss kept only the first commits: a store that holds less than the sync state says.
		const survived = tracked(await sessionStore());
		await commitAll(survived, batches.slice(0, 5));
		const upload = () =>
			uploadSession({ sessionId: SESSION, device: "laptop", source: survived, store, state: laptop.state, context });
		expect(await upload()).toEqual({ type: "behind", head: survived.lastSeq, syncedHead: uploaded });

		await pullSession({
			sessionId: SESSION,
			store,
			local: { kind: "store", store: survived },
			state: laptop.state,
			context,
		});
		expect(await reads(survived)).toEqual(await reads(await laptop.store()));
		await commitAll(survived, batches.slice(7));
		expect((await upload()).type).toBe("uploaded");
	});

	it("creates slots only where the history ends", async () => {
		const store = await remote();
		const batches = seedBatches();
		const laptop = device("laptop", store);
		await laptop.commit(batches.slice(0, 5));
		await laptop.upload();
		const head = (await laptop.store()).lastSeq;
		// A copy that believes it shares 1 with the remote: no slot starts there, and the history ends further on.
		const desktop = device("desktop", store);
		await desktop.commit(batches.slice(0, 2));
		await desktop.state.set(SESSION, { syncedHead: 1 }, context);
		const commits = await readOutbox(await desktop.store(), 1, 100, context);
		expect(
			await store.putBatch(SESSION, 1, commits.at(-1)!.seq, "desktop", await encodeBatch(commits), context),
		).toEqual({ type: "not_head", head });
		expect(await desktop.upload()).toEqual({ type: "diverged", at: 1 });
		expect((await store.list(SESSION, context)).batches).toEqual([slot(0, head, "laptop")]);
	});

	it("resumes a pull that stopped inside a batch", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		await laptop.commit(seedBatches().slice(0, 3));
		await laptop.upload();
		await laptop.commit(seedBatches().slice(3));
		await laptop.upload();

		// The viewer applied the first batch, then lost the connection while reading the second.
		const viewer = device("viewer", store);
		const flaky: SessionSyncMaintenance = overriding(store, {
			getBatch: async (sessionId: string, after: Seq, ctx: Context) => {
				if (after > 0) throw new Error("connection lost");
				return store.getBatch(sessionId, after, ctx);
			},
		});
		const local = tracked(await openStore(await backend(), context, { outbox: true }));
		await expect(
			pullSession({
				sessionId: SESSION,
				store: flaky,
				local: { kind: "store", store: local },
				state: viewer.state,
				context,
			}),
		).rejects.toThrow("connection lost");
		expect(local.lastSeq).toBeGreaterThan(0);
		// The commits past what it shares are the remote's, not its own: nothing to upload, and the pull resumes.
		expect(
			await uploadSession({
				sessionId: SESSION,
				device: "viewer",
				source: local,
				store,
				state: viewer.state,
				context,
			}),
		).toEqual({ type: "idle" });
		await pullSession({
			sessionId: SESSION,
			store,
			local: { kind: "store", store: local },
			state: viewer.state,
			context,
		});
		expect(await reads(local)).toEqual(await reads(await laptop.store()));
	});

	it("counts nothing as the remote's after a pull that failed while reading a body", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		await laptop.commit(seedBatches().slice(0, 3));
		await laptop.upload();
		await laptop.commit(seedBatches().slice(3));
		await laptop.upload();

		// The viewer applied the first batch; the second body failed once it was being read.
		const viewer = device("viewer", store);
		const failing: SessionSyncMaintenance = overriding(store, {
			getBatch: async (sessionId: string, after: Seq, ctx: Context) => {
				if (after === 0) return store.getBatch(sessionId, after, ctx);
				return {
					[Symbol.asyncIterator]: () => ({
						next: () => Promise.reject(new Error("connection lost")),
					}),
				};
			},
		});
		const local = tracked(await openStore(await backend(), context, { outbox: true }));
		await expect(
			pullSession({
				sessionId: SESSION,
				store: failing,
				local: { kind: "store", store: local },
				state: viewer.state,
				context,
			}),
		).rejects.toThrow("connection lost");
		const pulled = local.lastSeq;
		expect(await viewer.state.get(SESSION, context)).toEqual({ syncedHead: pulled });
		// Reviewers' reproduction (Astra, Fable, 2026-11-27): a commit of the viewer's own counted as the remote's, the
		// upload answered idle, and the next pull trimmed it without uploading it.
		await commitAll(local, seedBatches().slice(0, 1));
		expect(
			await uploadSession({
				sessionId: SESSION,
				device: "viewer",
				source: local,
				store,
				state: viewer.state,
				context,
			}),
		).toEqual({ type: "diverged", at: pulled });
	});

	it("answers behind when the store lost uploaded commits and committed again past the bookmark", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const batches = seedBatches();
		await laptop.commit(batches.slice(0, 6));
		await laptop.upload();
		const six = (await laptop.store()).lastSeq;
		// Reviewer's reproduction (Fable, 2026-11-27): a power loss under synchronous = NORMAL brought the store back
		// with its first four commits and the outbox untrimmed; the copy then committed three others, past the
		// bookmark, and the upload sent the last of them on top of the remote's sixth, which the copy no longer had.
		const lost = tracked(await openStore(await backend(), context, { outbox: true }));
		await commitAll(lost, batches.slice(0, 4));
		await commitAll(lost, [[{ id: "y", n: 9 }], [{ id: "z", n: 9 }], [{ id: "w", n: 9 }]]);
		expect(lost.lastSeq).toBeGreaterThan(six);
		expect(
			await uploadSession({
				sessionId: SESSION,
				device: "laptop",
				source: lost,
				store,
				state: laptop.state,
				context,
			}),
		).toEqual({ type: "behind", head: lost.lastSeq, syncedHead: six });
	});

	it("refuses a batch body that does not end at its slot's end, applying nothing past it", async () => {
		const laptop = device("laptop", await remote());
		await laptop.commit(seedBatches().slice(0, 3));
		const commits = await readOutbox(await laptop.store(), 0, 100, context);
		for (const [to, body] of [
			// Reviewer's reproduction (Astra, 2026-11-27): a slot advertised as ending at the first commit held two, and
			// the restore ended at the second, history the remote's slots do not have.
			[commits[0]!.seq, commits.slice(0, 2)],
			// A body that stops before its slot's end.
			[commits[2]!.seq, commits.slice(0, 2)],
		] as const) {
			const store = await remote();
			await store.putBatch(SESSION, 0, to, "laptop", encodeBatch(body), context);
			const local = tracked(await openStore(await backend(), context, { outbox: true }));
			await expect(
				pullSession({
					sessionId: SESSION,
					store,
					local: { kind: "store", store: local },
					state: new MemoryState(),
					context,
				}),
			).rejects.toThrow(LogFormatError);
			// No commit past the slot's end reached the copy.
			expect(local.lastSeq).toBeLessThanOrEqual(to);
		}
	});

	it("refuses a store archive that does not end at its slot's end", async () => {
		const laptop = device("laptop", await remote());
		await laptop.commit(seedBatches().slice(0, 3));
		const source = await laptop.store();
		const store = await remote();
		await store.putBatch(SESSION, 0, source.lastSeq - 1, "laptop", encodeSnapshot(source.export(context)), context, {
			archive: true,
		});
		await expect(
			pullSession({
				sessionId: SESSION,
				store,
				local: { kind: "empty", backend: await backend() },
				state: new MemoryState(),
				context,
			}),
		).rejects.toThrow(LogFormatError);
	});

	it("folds the history into a snapshot that restores the session, and keeps its slots taken", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		const stale = device("stale", store);
		const replica = device("replica", store);
		for (const [index, writes] of seedBatches().entries()) {
			await laptop.commit([writes]);
			await laptop.upload();
			if (index === 3) await stale.pull();
		}
		const head = (await laptop.store()).lastSeq;
		expect(await foldSession({ sessionId: SESSION, store, scratch: await backend(), context })).toBe(head);
		expect((await store.list(SESSION, context)).snapshots).toEqual([head]);

		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(await laptop.store()));
		// A copy behind the fold cannot continue through folded batches: it restores instead.
		const at = (await stale.store()).lastSeq;
		await expect(stale.pull()).rejects.toThrow(HistoryUnavailableError);
		// Nor can it take a folded slot: its own commits are a different history.
		await stale.commit([entry(300)]);
		expect(await stale.upload()).toEqual({ type: "diverged", at });
		await stale.forget();
		await stale.pull();
		expect(await reads(await stale.store())).toEqual(await reads(await laptop.store()));

		// Uploads go on after the fold, and the replica follows them; so does a second fold and a fresh restore.
		await laptop.commit([entry(100), entry(101)]);
		await laptop.upload();
		await laptop.commit([entry(102)]);
		await laptop.upload();
		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(await laptop.store()));
		expect(await foldSession({ sessionId: SESSION, store, scratch: await backend(), context })).toBe(
			(await laptop.store()).lastSeq,
		);
		const restored = device("restored", store);
		await restored.pull();
		expect(await reads(await restored.store())).toEqual(await reads(await laptop.store()));
	});

	it("reports a batch that vanished while folding", async () => {
		const store = await remote();
		const laptop = device("laptop", store);
		for (const writes of seedBatches().slice(0, 3)) {
			await laptop.commit([writes]);
			await laptop.upload();
		}
		const vanishing: SessionSyncMaintenance = overriding(store, {
			getBatch: async () => undefined,
		});
		await expect(
			foldSession({ sessionId: SESSION, store: vanishing, scratch: await backend(), context }),
		).rejects.toThrow(HistoryUnavailableError);
	});

	it("refuses a store without an outbox", async () => {
		const store = await remote();
		const plain = tracked(await openStore(await backend(), context));
		await expect(
			uploadSession({
				sessionId: SESSION,
				device: "laptop",
				source: plain,
				store,
				state: new MemoryState(),
				context,
			}),
		).rejects.toThrow(OutboxUnavailableError);
	});

	it("uploads an archive first for a session whose outbox was turned on late", async () => {
		const store = await remote();
		const directory = await mkdtemp(join(tmpdir(), "chord-sync-late-"));
		directories.push(directory);
		const file = join(directory, "session.sqlite");
		const before = await openStore(await backend(file), context);
		await commitAll(before, seedBatches().slice(0, 4));
		await before.close(context);
		// Reopening with the outbox turns it on from the current head: the earlier commits are not in it.
		const source = tracked(await openStore(await backend(file), context, { outbox: true }));
		expect(source.outbox!.floor).toBe(source.lastSeq);
		await commitAll(source, seedBatches().slice(4));
		const state = new MemoryState();
		expect(await uploadSession({ sessionId: SESSION, device: "laptop", source, store, state, context })).toEqual({
			type: "uploaded",
			head: source.lastSeq,
		});
		expect((await store.list(SESSION, context)).batches).toEqual([
			{ ...slot(0, source.lastSeq, "laptop"), archive: true },
		]);
		const replica = device("replica", store);
		await replica.pull();
		expect(await reads(await replica.store())).toEqual(await reads(source));
	});

	it("goes on from a full state after the outbox was turned off and on again", async () => {
		const store = await remote();
		const directory = await mkdtemp(join(tmpdir(), "chord-sync-gap-"));
		directories.push(directory);
		const file = join(directory, "session.sqlite");
		const state = new MemoryState();
		const upload = (source: Store) =>
			uploadSession({ sessionId: SESSION, device: "laptop", source, store, state, context });
		const first = await openStore(await backend(file), context, { outbox: true });
		await commitAll(first, seedBatches().slice(0, 4));
		const synced = first.lastSeq;
		expect(await upload(first)).toEqual({ type: "uploaded", head: synced });
		await first.close(context);
		// A replica in step with the remote now.
		const replica = device("replica", store);
		await replica.pull();

		// Off: the outbox's commits are dropped, and the store commits on without one.
		const off = await openStore(await backend(file), context, { outbox: false });
		await commitAll(off, seedBatches().slice(4, 7));
		await off.close(context);
		// On again: the outbox starts at the store's head, past what the remote holds.
		const source = tracked(await openStore(await backend(file), context, { outbox: true }));
		expect(source.outbox!.floor).toBeGreaterThan(synced);
		expect(await upload(source)).toEqual({ type: "uploaded", head: source.lastSeq });
		expect((await store.list(SESSION, context)).batches.at(-1)).toEqual({
			...slot(synced, source.lastSeq, "laptop"),
			archive: true,
		});

		// Commits after it are batches again.
		const archived = source.lastSeq;
		await commitAll(source, seedBatches().slice(7));
		expect(await upload(source)).toEqual({ type: "uploaded", head: source.lastSeq });
		expect((await store.list(SESSION, context)).batches.at(-1)).toEqual(slot(archived, source.lastSeq, "laptop"));

		// A restore starts from the archive slot; a copy behind it cannot apply it and restores fresh.
		const fresh = device("fresh", store);
		await fresh.pull();
		expect(await reads(await fresh.store())).toEqual(await reads(source));
		await expect(replica.pull()).rejects.toThrow(HistoryUnavailableError);

		// Folding covers every slot, also those before the archive slot, and restores the same.
		expect(await foldSession({ sessionId: SESSION, store, scratch: await backend(), context })).toBe(source.lastSeq);
		expect((await store.list(SESSION, context)).batches.every((batch) => batch.folded === true)).toBe(true);
		const folded = device("folded", store);
		await folded.pull();
		expect(await reads(await folded.store())).toEqual(await reads(source));
	});

	it("finds its own slots when its sync state is lost, and goes on from a full state after them", async () => {
		const store = await remote();
		const directory = await mkdtemp(join(tmpdir(), "chord-sync-lost-"));
		directories.push(directory);
		const file = join(directory, "session.sqlite");
		const first = await openStore(await backend(file), context, { outbox: true });
		await commitAll(first, seedBatches().slice(0, 4));
		const upload = (source: Store, state: MemoryState) =>
			uploadSession({ sessionId: SESSION, device: "laptop", source, store, state, context });
		await upload(first, new MemoryState());
		await first.close(context);
		const off = await openStore(await backend(file), context, { outbox: false });
		await commitAll(off, seedBatches().slice(4));
		await off.close(context);
		const source = tracked(await openStore(await backend(file), context, { outbox: true }));
		// No sync state: the archive at 0 finds this device's slot, and the next archive goes after it.
		expect(await upload(source, new MemoryState())).toEqual({ type: "uploaded", head: source.lastSeq });
		const fresh = device("fresh", store);
		await fresh.pull();
		expect(await reads(await fresh.store())).toEqual(await reads(source));
	});
});
