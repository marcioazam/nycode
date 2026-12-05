// Keyed state members held through references (slice 6a §12); split from `reference.test.ts` for the 800-line
// limit.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, keyed, local, method, obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument, type KeyedHandle } from "../../../../src/documents/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { constant } from "../../../../src/state/index.ts";
import type { Store } from "../../../../src/store/index.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import type { Watchable } from "../../../../src/watch.ts";
import { loaded } from "../../../support/hosts.ts";
import {
	changesOf,
	delivered,
	expectCollected,
	flushed,
	instancesOf,
	rejection,
} from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";
import { waitFor } from "../../../waiting/wait-for.ts";

const chordObjects = instancesOf(ChordObject, "attempt");

describe("keyed state members (slice 6a §12)", () => {
	const NoteSchema = obj({ title: str() });
	const Memo = defineDocument("memo", {
		schema: NoteSchema,
		version: 1,
		initial: () => ({ title: "" }),
		keyed: true,
	});
	const NoteStore = local("app.note-store", {
		version: 1,
		params: {},
		members: { notes: keyed(NoteSchema), write: method(obj({ id: str(), title: str() })), remove: method(str()) },
	});
	const Relay = local("app.relay", { version: 1, params: {}, members: { notes: keyed(NoteSchema) } });
	/** A view of note `id`; views of one note with another `copy` are other objects. */
	const NoteView = local("app.note-view", {
		version: 1,
		params: { id: str(), copy: int() },
		members: { note: NoteSchema },
	});

	/** Serves the store, a relay re-exposing its keyed member, and views pinning one key each; `memos()` is the store's. */
	async function notes(options: { readonly viewOf?: "store" | "relay" } = {}) {
		let memos: KeyedHandle<{ title: string }> | undefined;
		const pinned: Watchable<{ title: string }>[] = [];
		const refs: object[] = [];
		const { host, errors } = await loaded((h) => {
			h.serve(NoteStore, (_, self) => {
				memos = self.document(Memo);
				return {
					notes: memos,
					write: async ({ id, title }, ctx) => {
						await memos!.change(
							id,
							(draft) => {
								draft.title = title;
							},
							ctx,
						);
						return null;
					},
					remove: async (id, ctx) => {
						await memos!.retire(id, ctx);
						return null;
					},
				};
			});
			h.serve(Relay, (_, self) => ({ notes: self.get(NoteStore, {}).notes }));
			h.serve(NoteView, ({ id }, self) => {
				const source = options.viewOf === "relay" ? self.get(Relay, {}) : self.get(NoteStore, {});
				refs.push(source);
				const note = source.notes.at(id);
				pinned.push(note);
				return { note };
			});
		});
		const store = await host.get(NoteStore, {}, context);
		return { host, errors, store, memos: () => memos!, pinned, refs };
	}

	it("a consumer's at(key) is the provider's per-key source, loaded before it goes live; retirement carries the flag", async () => {
		const { host, store } = await notes();
		await store.write({ id: "a", title: "x" }, context);
		const view = await host.get(NoteView, { id: "a", copy: 1 }, context);
		expect(view.note.value).toEqual({ title: "x" });
		const changes = changesOf(await view.note.watch(context));
		await store.write({ id: "a", title: "y" }, context);
		await delivered();
		await store.remove("a", context);
		await delivered();
		expect(changes).toEqual([
			{ kind: "value", value: { title: "y" }, ops: [["s", ["title"], "y"]], retired: false },
			{ kind: "value", value: { title: "" }, ops: [["r", { title: "" }]], retired: true },
		]);
		view.release();
		await host.close(context);
	});

	it("two consumers of one key each hold their own pin (references own their keys); each released once, with its reference", async () => {
		const { host, store, memos, pinned } = await notes();
		await store.write({ id: "a", title: "x" }, context);
		const first = await host.get(NoteView, { id: "a", copy: 1 }, context);
		const second = await host.get(NoteView, { id: "a", copy: 2 }, context);
		const slot = (memos() as unknown as { slot: { source(key: string): { pins: number } | undefined } }).slot;
		const [one, two] = pinned.map((at) => (at as unknown as { source: object }).source);
		// Each reference's own source of the key, on the store's instance (decision "References are the only indirection").
		expect(one).not.toBe(two);
		const shared = slot.source("a")!;
		expect(shared.pins).toBe(2);
		first.release();
		await flushed();
		expect([slot.source("a"), shared.pins]).toEqual([shared, 1]);
		second.release();
		await flushed();
		expect(slot.source("a")).toBeUndefined();
		await host.close(context);
	});

	it("a re-exposed keyed member resolves to the ultimate provider's source (no second tracker)", async () => {
		const { host, store, memos } = await notes({ viewOf: "relay" });
		await store.write({ id: "a", title: "x" }, context);
		const view = await host.get(NoteView, { id: "a", copy: 1 }, context);
		expect(view.note.value).toEqual({ title: "x" });
		const slot = (memos() as unknown as { slot: { source(key: string): { pins: number } | undefined } }).slot;
		// One pin on the ultimate slot, through the relay's key and the store's.
		expect(slot.source("a")!.pins).toBe(1);
		await store.write({ id: "a", title: "y" }, context);
		expect(view.note.value).toEqual({ title: "y" });
		await host.close(context);
	});

	it("ref.member.get and watch work anywhere; at(key) only in a factory", async () => {
		const { host, store } = await notes();
		expect(await store.notes.get("a", context)).toBeUndefined();
		expect(await store.notes.watch("a", context)).toBeUndefined();
		await store.write({ id: "a", title: "x" }, context);
		expect(await store.notes.get("a", context)).toEqual({ title: "x" });
		const watch = (await store.notes.watch("a", context))!;
		expect(watch.value).toEqual({ title: "x" });
		expect(() => store.notes.at("a")).toThrow("valid only in the factory");
		store.release();
		expect(await watch.closed).toEqual({ kind: "ended" });
		await host.close(context);
	});

	it("a watch(key) settling after its reference was released is ended at once with its pin; it rejects released", async () => {
		const { host, store, memos } = await notes();
		await store.write({ id: "a", title: "x" }, context);
		const slot = (memos() as unknown as { slot: { source(key: string): object | undefined } }).slot;
		const watching = store.notes.watch("a", context);
		// The slot's watch is underway: the release lands before the reference follows it.
		await Promise.resolve();
		await Promise.resolve();
		store.release();
		expect(await rejection(watching)).toMatchObject({ code: "released" });
		await flushed();
		expect(slot.source("a")).toBeUndefined();
		await host.close(context);
	});

	it("a retained released factory reference keeps no provider: its at(key) drops the source", async () => {
		const from = chordObjects.length;
		const { host, store, refs, pinned } = await notes();
		await store.write({ id: "a", title: "x" }, context);
		const view = await host.get(NoteView, { id: "a", copy: 1 }, context);
		view.release();
		store.release();
		await host.close(context);
		// The factory's reference and its at(key) are still held here (and by the host's factory).
		expect(refs).toHaveLength(1);
		await expectCollected(...chordObjects.slice(from));
		expect(() => (pinned[0] as unknown as { value: unknown }).value).toThrow("released");
	});

	/** Serves `NoteStore` over `definition` (persisted) on `store`, and views pinning one key each. */
	async function persistedNotes(store: Store, definition: ReturnType<typeof persistedMemo>) {
		return loaded(
			(h) => {
				h.serve(NoteStore, (_, self) => {
					const memos = self.document(definition);
					return {
						notes: memos,
						write: async ({ id, title }, ctx) => {
							await memos.change(
								id,
								(draft) => {
									draft.title = title;
								},
								ctx,
							);
							return null;
						},
						remove: async () => null,
					};
				});
				h.serve(NoteView, ({ id }, self) => ({ note: self.get(NoteStore, {}).notes.at(id) }));
			},
			{ store },
		);
	}

	/** A persisted keyed `memo` at `version`, whose `migrate` (from older versions) throws. */
	function persistedMemo(version: number) {
		return defineDocument("memo", {
			schema: NoteSchema,
			version,
			initial: () => ({ title: "" }),
			migrate: () => {
				throw new Error("cannot migrate");
			},
			keyed: true,
			persist: true,
			checkpointWhen: () => false,
		});
	}

	/** A store holding memo `a` = "x" at version 1, written by a host of its own. */
	async function seeded(): Promise<ChordStore> {
		const store = await memoryStore();
		const { host } = await persistedNotes(store, persistedMemo(1));
		await (await host.get(NoteStore, {}, context)).write({ id: "a", title: "x" }, context);
		await host.close(context);
		return store;
	}

	it("a persisted key a consumer pins is loaded from the store before the consumer goes live", async () => {
		const store = await seeded();
		const { host } = await persistedNotes(store, persistedMemo(1));
		const view = await host.get(NoteView, { id: "a", copy: 1 }, context);
		expect(view.note.value).toEqual({ title: "x" });
		await host.close(context);
		await store.close(context);
	});

	it("a pin load that fails its provider parks the consumer failed { waiting } on it (a dependency failure)", async () => {
		const store = await seeded();
		const { host, errors } = await persistedNotes(store, persistedMemo(2));
		const provider = await host.get(NoteStore, {}, context);
		const view = host.hold(NoteView, { id: "a", copy: 1 }, context);
		await waitFor(() => expect(view.state.value.kind).toBe("failed"));
		expect(view.state.value).toMatchObject({
			kind: "failed",
			cause: { kind: "waiting", error: { message: expect.stringContaining("cannot migrate") } },
		});
		expect(provider.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		expect(errors.map(({ kind }) => kind)).toContain("object_failed");
		view.release();
		await host.close(context);
		await store.close(context);
	});

	it("a failed provider's ref.member.get rejects with the failure's cause", async () => {
		const store = await seeded();
		const { host } = await persistedNotes(store, persistedMemo(2));
		const provider = await host.get(NoteStore, {}, context);
		expect(await rejection(provider.notes.get("a", context))).toMatchObject({
			message: expect.stringContaining("cannot migrate"),
		});
		expect(await rejection(provider.notes.get("b", context))).toMatchObject({
			message: expect.stringContaining("cannot migrate"),
		});
		await host.close(context);
		await store.close(context);
	});

	it("a provider returning something else for a keyed member fails broken", async () => {
		const { host } = await loaded((h) => {
			// Plugin code returning a wrong value for the keyed member.
			h.serve(
				NoteStore,
				() => ({ notes: constant({}), write: async () => null, remove: async () => null }) as never,
			);
		});
		expect(await rejection(host.get(NoteStore, {}, context))).toMatchObject({
			message: expect.stringContaining("notes: a keyed member is a keyed document handle"),
		});
		await host.close(context);
	});
});
