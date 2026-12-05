// Keyed slots (slice 6a §4, §10, §11): keyed reads with a context, per-key watches and `at(key)` sources with their
// pins, persisted keyed documents loaded on demand on the object's line (one load per key, shared), and their
// eviction.
//
// Keyed documents and stores (removed after each test) shared by the keyed slot tests of this directory.

import { afterEach } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument, type KeyedHandle } from "../../../../src/documents/index.ts";
import type { StoreSelf } from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import type { ChordStore } from "../../../../src/store/store.ts";
import { storeRestartable } from "../../../support/hosts.ts";
import { instancesOf } from "../../../support/observation.ts";
import { memoryStore } from "../../../support/stores.ts";

export const objects = instancesOf(ChordObject, "attempt");

export type Note = { title: string };

export const Memo = defineDocument("notes.memo", {
	schema: obj({ title: str() }),
	version: 1,
	initial: () => ({ title: "" }),
	keyed: true,
});

export const Note = defineDocument("notes.note", {
	schema: obj({ title: str() }),
	version: 1,
	initial: () => ({ title: "" }),
	keyed: true,
	persist: true,
	checkpointWhen: () => false,
});

const stores: ChordStore[] = [];

afterEach(async () => {
	for (const store of stores.splice(0)) await store.close(context);
});

/** A fresh `:memory:` store, closed after the test. */
export async function freshStore(): Promise<ChordStore> {
	const store = await memoryStore({ outbox: true });
	stores.push(store);
	return store;
}

/**
 * `StoreRestartable` over `store` declaring `Note` (and what `declare` adds) per attempt; `notes()` is the latest
 * attempt's handle.
 */
export async function persisted(
	store: ChordStore,
	declare: (attempt: number, self: StoreSelf, notes: KeyedHandle<Note>) => void = () => {},
): Promise<Awaited<ReturnType<typeof storeRestartable>> & { readonly notes: () => KeyedHandle<Note> }> {
	let notes: KeyedHandle<Note> | undefined;
	const restartable = await storeRestartable(
		objects,
		(attempt, self) => {
			notes = self.document(Note);
			declare(attempt, self, notes);
		},
		{ store },
	);
	return { ...restartable, notes: () => notes! };
}

/** Writes `title` at `key` in `store`'s `Note` documents through a host of its own. */
export async function seed(store: ChordStore, entries: Record<string, string>): Promise<void> {
	const { host, notes } = await persisted(store);
	for (const [key, title] of Object.entries(entries)) {
		await notes().change(
			key,
			(draft) => {
				draft.title = title;
			},
			context,
		);
	}
	await host.close(context);
}
