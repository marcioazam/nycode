// Shared declarations of the `cached-table` tests (split for the 800-line limit).

import { int, local, method, obj, opt, str } from "../../../src/contracts/index.ts";
import type { CachedRow } from "../../../src/store/cache/cache-index.ts";
import type { CachedTable } from "../../../src/store/cache/handle.ts";
import { json } from "../../../src/store/columns/json-column.ts";
import { defineTable } from "../../../src/store/tables/table.ts";

/** The labels of `cache`'s rows under `label`. */
export function ids(cache: CachedTable<CachedRow, object>, label: string): string[] {
	return [...cache.index("byLabel").get(label).values()].map((row) => row.id as string).sort();
}

/**
 * Notes with a JSON body (not cached by default) and a JSON text tag, and a tag per note: a commit of `put` writes both
 * tables.
 */
export const Notes = defineTable("notes", {
	version: 1,
	columns: {
		id: str(),
		label: str(),
		rank: int(),
		body: json(obj({ text: str() }), { version: 1 }),
		tag: opt(json(str(), { version: 1 })),
	},
	key: ["id"],
	indexes: { by_label: ["label"] },
});

export const NoteStore = local("app.notes", {
	version: 1,
	params: {},
	members: { put: method(obj({ id: str(), label: str(), rank: int() })) },
});
