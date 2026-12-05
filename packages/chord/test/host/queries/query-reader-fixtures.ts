// Shared declarations of the `query-reader` tests (split for the 800-line limit).

import { arr, bool, int, local, method, obj, queries, str } from "../../../src/contracts/index.ts";
import type { FacetHost } from "../../../src/host/index.ts";
import { defineColumns } from "../../../src/store/columns/column-set.ts";
import { eq, exists } from "../../../src/store/expression/expression.ts";
import { query } from "../../../src/store/queries/query.ts";
import { defineTable } from "../../../src/store/tables/table.ts";

export const Note = obj({ id: int(), text: str() });

export const TagSet = defineColumns("tags.columns", { columns: { note: int(), tag: str() }, key: ["note", "tag"] });

export const Tags = defineTable("tags", {
	version: 1,
	columns: { ...TagSet.columns },
	key: ["note", "tag"],
	exposes: TagSet,
});

export const TagStore = local("app.tags", {
	version: 1,
	params: {},
	members: { tag: method(obj({ note: int(), tag: str() })) },
});

export const Tagged = local("app.tagged", {
	version: 1,
	params: {},
	members: { notes: obj({ rows: arr(Note), more: bool() }) },
});

export function serveTags(h: FacetHost): void {
	h.serve(TagStore, (_, self) => {
		const table = self.table(Tags);
		return {
			tag: async (row, ctx) => {
				await self.tx(async (tx) => tx.put(table, row), ctx);
				return null;
			},
		};
	});
}

export const TaggedNotes = local("app.tagged-notes", {
	version: 1,
	params: {},
	members: {
		notes: queries(Note, { tagged: obj({ tag: str() }) }),
		put: method(obj({ id: int(), board: str(), text: str() })),
	},
});

export const Mine = defineTable("mine", { version: 1, columns: { id: int(), board: str(), text: str() }, key: ["id"] });

/** A store whose query tests `exists` in the tags' column set (another plugin's), and a view of it. */
export function serveTagged(h: FacetHost): void {
	h.serve(TaggedNotes, (_, self) => {
		const table = self.table(Mine);
		return {
			notes: self.queries(
				table,
				{ map: (row) => ({ id: row.id, text: row.text }) },
				{
					tagged: ({ tag }: { tag: string }) =>
						query(Mine).where((n) => exists(TagSet, { note: n.id }, (t) => eq(t.tag, tag))),
				},
			),
			put: async (row, ctx) => {
				await self.tx(async (tx) => tx.put(table, row), ctx);
				return null;
			},
		};
	});
	h.serve(Tagged, (_, self) => ({
		notes: self.liveQuery(self.get(TaggedNotes, {}).notes.tagged, { tag: "red" }, { first: 5 }),
	}));
}
