// Tests of adapted members (Q10, §22, slice 7b §7): consumers bound at an older version a provider accepts read its
// state mapped (diffs per commit), call it with mapped arguments and results or its replacement of a removed method,
// read keyed members mapped per key, and are refused a member the provider refuses.
//
// The two versions of the notes contract and the v2 provider shared by the adapted-member tests.

import type { Context } from "../../../../src/context/index.ts";
import { arr, evolve, int, keyed, local, method, obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import type { FacetHost } from "../../../../src/host/index.ts";

/** v1: a list of texts, `add` taking a text and returning the count, `clear`, keyed notes of a title. */
export const NotesV1 = local("app.notes", {
	version: 1,
	params: {},
	members: {
		items: arr(str()),
		add: method(obj({ text: str() }), int()),
		clear: method(),
		notes: keyed(obj({ title: str() })),
	},
});

/** v2: items carry a tag, `add` takes one and returns an object, `clear` is gone, notes have a body. */
export const NotesV2 = evolve(NotesV1, (e) =>
	e
		.state("items", arr(obj({ text: str(), tag: str() })))
		.method("add", obj({ text: str(), tag: str() }), obj({ count: int() }))
		.removeMethod("clear")
		.keyed("notes", obj({ title: str(), body: str() })),
);

const Items = defineDocument("items", {
	schema: obj({ items: arr(obj({ text: str(), tag: str() })) }),
	version: 1,
	initial: () => ({ items: [] }),
});

const Notes = defineDocument("notes", {
	schema: obj({ title: str(), body: str() }),
	version: 1,
	initial: () => ({ title: "", body: "" }),
	keyed: true,
});

/** Serves `NotesV2`, accepting v1 consumers (`clear` replaced, or refused with `refuse`). */
export function serveV2(h: FacetHost, refuse = false): void {
	const clears: string[] = [];
	h.serve(
		NotesV2,
		(_, self) => {
			const items = self.document(Items);
			const notes = self.document(Notes);
			return {
				items: self.derive([items], ([value]) => value.items),
				notes,
				add: async ({ text, tag }: { text: string; tag: string }, ctx: Context) => {
					await items.change((draft) => void draft.items.push({ text, tag }), ctx);
					await notes.change(
						text,
						(draft) => {
							draft.title = text;
							draft.body = tag;
						},
						ctx,
					);
					return { count: items.value.items.length };
				},
			};
		},
		{
			accepts: {
				1: {
					state: { items: (current) => current.map(({ text }) => text) },
					methods: {
						add: { args: (old) => ({ text: old.text, tag: "v1" }), result: (current) => current.count },
						clear: refuse
							? "refuse"
							: {
									call: async () => {
										clears.push("clear");
										return null;
									},
								},
					},
					keyed: { notes: refuse ? "refuse" : (current) => ({ title: current.title }) },
				},
			},
		},
	);
}
