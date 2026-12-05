// Cold keyed loads on the line, eviction, and a host data change's documents.

import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { keyed, local, obj, str } from "../../../../src/contracts/index.ts";
import { ChordError } from "../../../../src/data/index.ts";
import { defineDocument, type KeyedHandle, type SingletonHandle } from "../../../../src/documents/index.ts";
import type { ChangedDocument, KeyedSlot } from "../../../../src/documents/keyed/keyed-slot.ts";
import { RETENTION_MS } from "../../../../src/documents/keyed/residency.ts";
import type { StoreSelf } from "../../../../src/host/index.ts";
import type { StagedWrite } from "../../../../src/store/commit-step/step.ts";
import { createDocument, findDocument, retireDocument } from "../../../../src/store/engine.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import type { Watchable } from "../../../../src/watch.ts";
import { failLive, loaded, storeRestartable } from "../../../support/hosts.ts";
import { delivered, expectCollected, fakeTimers, flushed, rejection } from "../../../support/observation.ts";
import { holdNextCommit } from "../../../support/stores.ts";
import { freshStore, Note, objects, persisted, seed } from "./keyed-slot-test-support.ts";

describe("cold keyed loads on the line", () => {
	it("load a cold key once; a cached get touches no SQLite; an absent key is not cached", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes } = await persisted(store);
		const read = vi.spyOn(store, "read");
		expect(await notes().get("a", context)).toEqual({ title: "x" });
		expect(read).toHaveBeenCalledTimes(1);
		expect(await notes().get("a", context)).toEqual({ title: "x" });
		expect(read).toHaveBeenCalledTimes(1);
		expect(await notes().get("z", context)).toBeUndefined();
		expect(await notes().get("z", context)).toBeUndefined();
		expect(read).toHaveBeenCalledTimes(3);
		await host.close(context);
	});

	it("two readers share one load; a cancelled waiter rejects alone", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes, attempts } = await persisted(store);
		const read = vi.spyOn(store, "read");
		// Hold the line so that the load waits behind it.
		const { promise: holding, resolve: release } = Promise.withResolvers<void>();
		const tx = attempts[0]!.tx(() => holding, context);
		const cancel = new AbortController();
		const first = notes().get("a", { ...context, abortSignal: cancel.signal });
		const second = notes().get("a", context);
		cancel.abort(new Error("gone"));
		await expect(first).rejects.toThrow("gone");
		release();
		await tx;
		expect(await second).toEqual({ title: "x" });
		expect(read).toHaveBeenCalledTimes(1);
		await host.close(context);
	});

	it("a cold get racing a draft of the same key: the load installs only while the key is absent", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes, attempts } = await persisted(store);
		let get: Promise<Note | undefined> | undefined;
		await attempts[0]!.tx(async (tx) => {
			get = notes().get("a", context);
			const draft = await tx.draft(notes(), "a");
			expect(draft.title).toBe("x");
			draft.title = "y";
		}, context);
		expect(await get).toEqual({ title: "y" });
		expect(await notes().get("a", context)).toEqual({ title: "y" });
		await host.close(context);
	});

	it("keys come from the store in code point order, a page per line job", async () => {
		const store = await freshStore();
		const entries: Record<string, string> = {};
		for (let i = 0; i < 150; i++) entries[`k${String(i).padStart(3, "0")}`] = "x";
		entries["\u{1F600}"] = "x";
		entries["\uFFFF"] = "x";
		await seed(store, entries);
		const { host, notes } = await persisted(store);
		const keys: string[] = [];
		for await (const key of notes().keys(context)) keys.push(key);
		expect(keys).toEqual([...Object.keys(entries).filter((key) => key.startsWith("k")), "\uFFFF", "\u{1F600}"]);
		await host.close(context);
	});

	it("tx.retire of a cold key finds it without loading it; an absent key retires nothing", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes } = await persisted(store);
		const seq = store.lastSeq;
		await notes().retire("z", context);
		expect(store.lastSeq).toBe(seq);
		await notes().retire("a", context);
		expect(store.lastSeq).toBe(seq + 1);
		expect(await notes().get("a", context)).toBeUndefined();
		await host.close(context);
	});

	it.each([
		["a newer version", 2, { title: str(), n: str() }, "stored at version 2, newer than the code's 1"],
		["another fingerprint at its version", 1, { title: str(), n: str() }, "stored with another schema at version 1"],
	])("tx.retire of a cold key stored at %s fails the owner broken as a read would and keeps it (R15, audit)", async (_, version, schema, message) => {
		const store = await freshStore();
		// Written by other code: a newer version, or the same version with another schema.
		const Other = defineDocument("notes.note", {
			schema: obj(schema),
			version,
			initial: () => ({ title: "", n: "" }),
			keyed: true,
			persist: true,
			checkpointWhen: () => false,
		});
		const writer = await storeRestartable(
			objects,
			(_, self) => {
				void self
					.document(Other)
					.change("a", (draft) => void Object.assign(draft, { title: "kept", n: "1" }), context);
			},
			{ store },
		);
		await flushed();
		await writer.host.close(context);
		const { host, notes, errors, reference } = await persisted(store);
		expect(await rejection(notes().retire("a", context))).toMatchObject({
			message: expect.stringContaining(message),
		});
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed"]);
		expect(reference.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		await host.close(context);
		const reader = await storeRestartable(objects, (_, self) => void self.document(Other), { store });
		expect(await store.read((executor) => executor.all("SELECT key FROM chord_documents"), context)).toEqual([
			{ key: "a" },
		]);
		await reader.host.close(context);
	});

	it("a retirement cut by its attempt's seal while it finds the document fails no successor (audit)", async () => {
		const store = await freshStore();
		const Newer = defineDocument("notes.note", {
			schema: obj({ title: str() }),
			version: 2,
			initial: () => ({ title: "" }),
			keyed: true,
			persist: true,
			checkpointWhen: () => false,
		});
		const writer = await storeRestartable(
			objects,
			(_, self) =>
				void self.document(Newer).change(
					"a",
					(draft) => {
						draft.title = "kept";
					},
					context,
				),
			{ store },
		);
		await flushed();
		await writer.host.close(context);
		const { host, notes, errors, reference, fail, retry } = await persisted(store);
		// The find's read is held past the seal: the retirement resumes on a cut transaction.
		const read = store.read.bind(store);
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		store.read = async (fn, ctx) => {
			store.read = read;
			const value = await read(fn, ctx);
			entered.resolve();
			await gate.promise;
			return value;
		};
		const retired = rejection(notes().retire("a", context));
		await entered.promise;
		fail();
		await retry();
		gate.resolve();
		expect(await retired).toMatchObject({ code: "released" });
		await flushed();
		expect(reference.state.value).toEqual({ kind: "live" });
		expect(errors.filter(({ kind }) => kind === "object_failed")).toHaveLength(1);
		await host.close(context);
	});

	it("a sealed handle reads cached documents; a cold read is refused released", async () => {
		const store = await freshStore();
		await seed(store, { a: "x", b: "y" });
		const { host, notes, restart } = await persisted(store);
		const old = notes();
		await old.get("a", context);
		await restart();
		expect(await old.get("a", context)).toEqual({ title: "x" });
		expect(await rejection(old.get("b", context))).toMatchObject({ code: "released" });
		await host.close(context);
	});

	it("a sealed handle joining a cold load in flight is refused released (rule 4)", async () => {
		const store = await freshStore();
		await seed(store, { b: "y" });
		const { host, notes, restart } = await persisted(store);
		const gate = holdNextRead(store);
		const old = notes();
		const first = old.get("b", context);
		await gate.reached;
		const restarting = restart();
		await delivered();
		expect(await rejection(old.get("b", context))).toMatchObject({ code: "released" });
		gate.open();
		expect(await first).toEqual({ title: "y" });
		await restarting;
		await host.close(context);
	});

	it("cold reads queued on the line before the object's end are refused released when they run after it", async () => {
		const store = await freshStore();
		await seed(store, { a: "x", b: "y", c: "z" });
		const { host, notes } = await persisted(store);
		const gate = holdNextRead(store);
		const first = notes().get("a", context);
		await gate.reached;
		const get = rejection(notes().get("b", context));
		const watch = rejection(notes().watch("c", context));
		const closing = host.close(context);
		gate.open();
		expect(await get).toMatchObject({ code: "released" });
		expect(await watch).toMatchObject({ code: "released" });
		// The load holding the line before the end finishes.
		expect(await first).toEqual({ title: "x" });
		await closing;
	});

	it("cold reads queued behind an admitted step are refused released when their attempt failed live meanwhile", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const P = defineDocument("notes.p", {
			schema: obj({ title: str() }),
			version: 1,
			initial: () => ({ title: "" }),
			persist: true,
			checkpointWhen: () => false,
		});
		let p: SingletonHandle<Note> | undefined;
		const { host, notes, attempts } = await persisted(store, (_, self) => {
			p = self.document(P);
		});
		const held = holdNextCommit(store);
		const change = p!.change((draft) => {
			draft.title = "p";
		}, context);
		await held.entered;
		const get = rejection(notes().get("a", context));
		const watch = rejection(notes().watch("a", context));
		const keys = rejection(
			(async () => {
				for await (const _ of notes().keys(context));
			})(),
		);
		// The attempt is sealed; the object stays open.
		failLive(objects, attempts[0]!, new ChordError({ code: "unavailable", message: "boom" }));
		held.release();
		await change;
		expect(await get).toMatchObject({ code: "released" });
		expect(await watch).toMatchObject({ code: "released" });
		expect(await keys).toMatchObject({ code: "released" });
		await host.close(context);
	});

	it("a still-valid waiter sharing that load gets the document: only the sealed handle's read is refused", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const Notes = local("app.store", { version: 1, params: {}, members: { notes: keyed(obj({ title: str() })) } });
		let self: StoreSelf | undefined;
		let notes: KeyedHandle<Note> | undefined;
		const { host } = await loaded(
			(h) =>
				h.serve(Notes, (_, s) => {
					self = s;
					notes = s.document(Note);
					return { notes };
				}),
			{ store },
		);
		const ref = await host.get(Notes, {}, context);
		const held = holdNextCommit(store);
		const change = notes!.change(
			"b",
			(draft) => {
				draft.title = "y";
			},
			context,
		);
		await held.entered;
		const sealed = rejection(notes!.get("a", context));
		// A consumer reads as the provider's own code may (the object's own token), joining the same load.
		const shared = ref.notes.get("a", context);
		await flushed();
		failLive(objects, self!, new ChordError({ code: "unavailable", message: "boom" }));
		held.release();
		await change;
		expect(await sealed).toMatchObject({ code: "released" });
		expect(await shared).toEqual({ title: "x" });
		await host.close(context);
	});

	it("a load cut by the seal never installs: a successor's retirement stands", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes, attempts, restart } = await persisted(store);
		const gate = holdNextRead(store);
		const old = notes();
		const cut = attempts[0]!.tx(async (tx) => {
			(await tx.draft(old, "a")).title = "z";
		}, context);
		await gate.reached;
		// The seal cuts the transaction and releases the line; the successor retires the key.
		await restart();
		await notes().retire("a", context);
		gate.open();
		expect(await rejection(cut)).toMatchObject({ code: "released" });
		expect(await notes().get("a", context)).toBeUndefined();
		await host.close(context);
	});

	it("a plugin migrate throwing a ChordError fails its owner like any other error", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const V2 = defineDocument("notes.note", {
			schema: obj({ title: str() }),
			version: 2,
			initial: () => ({ title: "" }),
			migrate: () => {
				throw new ChordError({ code: "unavailable", message: "plugin says no" });
			},
			keyed: true,
			persist: true,
			checkpointWhen: () => false,
		});
		let notes: KeyedHandle<Note> | undefined;
		const { host, errors, reference } = await storeRestartable(
			objects,
			(_, self) => {
				notes = self.document(V2);
			},
			{ store },
		);
		expect(await rejection(notes!.get("a", context))).toMatchObject({ message: "plugin says no" });
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed"]);
		expect(reference.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		await host.close(context);
	});

	it("a key whose migrate fails fails its owner broken; the get rejects with the cause", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const V2 = defineDocument("notes.note", {
			schema: obj({ title: str() }),
			version: 2,
			initial: () => ({ title: "" }),
			migrate: () => {
				throw new Error("cannot migrate");
			},
			keyed: true,
			persist: true,
			checkpointWhen: () => false,
		});
		let notes: KeyedHandle<Note> | undefined;
		const { host, errors, reference } = await storeRestartable(
			objects,
			(_, self) => {
				notes = self.document(V2);
			},
			{ store },
		);
		expect(await rejection(notes!.get("a", context))).toMatchObject({
			code: "unavailable",
			message: expect.stringContaining("cannot migrate"),
		});
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed"]);
		expect(reference.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		await host.close(context);
	});
});

describe("eviction", () => {
	fakeTimers();

	it("an unpinned key idle for the retention leaves memory; a pinned one stays", async () => {
		const store = await freshStore();
		await seed(store, { a: "x", b: "y" });
		const { host, notes } = await persisted(store);
		const read = vi.spyOn(store, "read");
		await notes().get("a", context);
		const watch = (await notes().watch("b", context))!;
		expect(read).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(RETENTION_MS + 1_000);
		await flushed();
		await notes().get("a", context);
		await notes().get("b", context);
		expect(read).toHaveBeenCalledTimes(3);
		await watch.stop();
		await flushed();
		vi.advanceTimersByTime(RETENTION_MS + 1_000);
		await flushed();
		await notes().get("b", context);
		expect(read).toHaveBeenCalledTimes(4);
		await host.close(context);
	});

	it("an evicted document is collected", async () => {
		const store = await freshStore();
		await seed(store, { a: "x" });
		const { host, notes } = await persisted(store);
		let value: Note | undefined = await notes().get("a", context);
		const collected = new WeakRef(value!);
		value = undefined;
		vi.advanceTimersByTime(RETENTION_MS + 1_000);
		await flushed();
		await expectCollected(collected);
		expect(await notes().get("a", context)).toEqual({ title: "x" });
		await host.close(context);
	});
});

/** Holds `store`'s next read after the backend returned its result, until `open()`. */
function holdNextRead(store: ChordStore): { readonly reached: Promise<void>; open(): void } {
	const reached = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const read = store.read.bind(store);
	store.read = async (fn, ctx) => {
		store.read = read;
		const result = await read(fn, ctx);
		reached.resolve();
		await gate.promise;
		return result;
	};
	return { reached: reached.promise, open: () => gate.resolve() };
}

describe("a host data change's documents", () => {
	/** Commits `writes` outside every object's transactions, reading `key` of `slot` in the step; what it read. */
	async function outside(store: ChordStore, writes: StagedWrite[], slot: KeyedSlot, key: string) {
		let changed: ChangedDocument | undefined;
		const read: StagedWrite = {
			order: "write",
			apply: async (step) => {
				changed = await slot.readChanged(key, step, context);
				return [];
			},
		};
		await store.commit([...writes, read], { admit: () => true, adopt: () => {} }, context);
		return changed!;
	}

	it("are read in the step and adopted: a pinned key shows a creation, then its retirement; a resident one too", async () => {
		const store = await freshStore();
		await seed(store, { b: "old" });
		let pinned: Watchable<Note> | undefined;
		const { host, notes } = await persisted(store, (_, __, notes) => {
			pinned = notes.at("a");
		});
		const slot = (notes() as unknown as { slot: KeyedSlot }).slot;
		expect(pinned!.value).toEqual({ title: "" });
		expect(await notes().get("b", context)).toEqual({ title: "old" });
		expect([slot.holds("a"), slot.holds("b"), slot.holds("c")]).toEqual([true, true, false]);
		const base = (title: string) => ({ version: 1, fingerprint: Note.fingerprint, value: { title } });
		const address = { owner: "app.store", namespace: "chord", kind: "notes.note" };
		const created = await outside(
			store,
			[createDocument({ ...address, key: "a" }, base("new"), '{"title":"new"}')],
			slot,
			"a",
		);
		expect(created.kind).toBe("present");
		slot.owner.batch.commit(() => slot.adoptChanged("a", created), context);
		expect(pinned!.value).toEqual({ title: "new" });
		const b = await store.read((executor) => findDocument(executor, { ...address, key: "b" }), context);
		expect(await outside(store, [], slot, "b")).toEqual({ kind: "unchanged" });
		const gone = await outside(store, [retireDocument(b!.id, b!.revision)], slot, "b");
		expect(gone).toEqual({ kind: "absent" });
		slot.owner.batch.commit(() => slot.adoptChanged("b", gone), context);
		expect(await notes().get("b", context)).toBeUndefined();
		const a = await store.read((executor) => findDocument(executor, { ...address, key: "a" }), context);
		const retired = await outside(store, [retireDocument(a!.id, a!.revision)], slot, "a");
		slot.owner.batch.commit(() => slot.adoptChanged("a", retired), context);
		expect(pinned!.value).toEqual({ title: "" });
		await host.close(context);
	});

	it("a document the owner cannot read changes nothing: the resident and the pinned key keep their value", async () => {
		const store = await freshStore();
		await seed(store, { a: "old" });
		let pinned: Watchable<Note> | undefined;
		const { host, notes } = await persisted(store, (_, __, notes) => {
			pinned = notes.at("a");
		});
		const slot = (notes() as unknown as { slot: KeyedSlot }).slot;
		const failed: ChangedDocument = {
			kind: "failed",
			error: new ChordError({ code: "unavailable", message: "unreadable" }),
		};
		slot.owner.batch.commit(() => slot.adoptChanged("a", failed), context);
		expect(pinned!.value).toEqual({ title: "old" });
		expect(slot.current("a")?.value).toEqual({ title: "old" });
		await host.close(context);
	});
});
