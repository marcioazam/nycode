// Entries, harness setup (closed after each test) and probe tasks shared by the conversation context tests of this directory.

import { createModels, type Message } from "@nycode/ai";
import {
	createRegistry,
	type EntryDraft,
	type EntryId,
	type EntryRecord,
	Harness,
	type HarnessSettings,
	MemoryStorage,
	type Storage,
} from "@nycode/durable";
import { afterEach, vi } from "vitest";
import { assistant, openHarness, user } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";

export async function setup() {
	const { harness } = await openHarness(new MemoryStorage());
	const root = await harness.root(context);
	const append = (draft: EntryDraft): Promise<EntryRecord> =>
		root.commit((tx) => tx.appendEntry(root.id, draft), context);
	const message = (model: Message, kind = "message"): Promise<EntryRecord> => append({ kind, model: [model] });
	return { harness, root, append, message };
}

/** A Harness over MemoryStorage that counts scanned entry rows, with a 21-entry root transcript. */
export async function countingSetup(
	options: { readonly settings?: HarnessSettings; readonly now?: () => number } = {},
) {
	const scanned = { rows: 0 };
	/** When set, the next range scan waits for it; bounds probes (one row, on the Session line) do not. */
	const hold: { scan?: Promise<void> | undefined } = {};
	const memory = new MemoryStorage();
	const storage = new Proxy<Storage>(memory, {
		get(target, key) {
			const value: unknown = Reflect.get(target, key, target);
			if (key === "scanEntries") {
				return async (...args: Parameters<Storage["scanEntries"]>) => {
					const held = args[1] > 1 ? hold.scan : undefined;
					if (held !== undefined) hold.scan = undefined;
					await held;
					const page = await target.scanEntries(...args);
					scanned.rows += page.items.length;
					return page;
				};
			}
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const registry = createRegistry();
	const harness = await Harness.open(storage, { models: createModels(), registry, ...options }, context);
	const root = await harness.root(context);
	const first = await root.commit(
		(tx) => tx.appendEntry(root.id, { kind: "message", model: [user("first")] }),
		context,
	);
	for (let index = 0; index < 20; index++) {
		await root.commit(
			(tx) => tx.appendEntry(root.id, { kind: "message", model: [assistant(`old ${index}`)] }),
			context,
		);
	}
	return { harness, registry, root, first, scanned, hold };
}

export function ids(entries: readonly EntryRecord[]): EntryId[] {
	return entries.map((entry) => entry.id);
}

afterEach(() => {
	vi.useRealTimers();
});
