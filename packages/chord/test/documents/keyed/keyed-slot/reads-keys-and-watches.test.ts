// Keyed reads in memory, migration on access, keys and text rules, keyed watches, at(key).

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument, type KeyedHandle } from "../../../../src/documents/index.ts";
import type { Watchable, WatchHandle } from "../../../../src/watch.ts";
import { restartable } from "../../../support/hosts.ts";
import { changesOf, delivered, expectCollected, flushed, rejection } from "../../../support/observation.ts";
import { freshStore, Memo, type Note, objects, persisted, seed } from "./keyed-slot-test-support.ts";

describe("keyed reads in memory", () => {
	it("get and keys take a context; keys come in code point order", async () => {
		let memos: KeyedHandle<Note> | undefined;
		const { host } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
		});
		for (const key of ["b", "\u{1F600}", "a", "\uFFFF"])
			await memos!.change(
				key,
				(d) => {
					d.title = key;
				},
				context,
			);
		expect(await memos!.get("a", context)).toEqual({ title: "a" });
		expect(await memos!.get("z", context)).toBeUndefined();
		const keys: string[] = [];
		for await (const key of memos!.keys(context)) keys.push(key);
		expect(keys).toEqual(["a", "b", "\uFFFF", "\u{1F600}"]);
		await host.close(context);
	});
});

describe("migration on access", () => {
	it("a newer version migrates each in-memory key when it is read; a key whose migrate fails fails the owner then", async () => {
		const migrated: string[] = [];
		const MemoV2 = defineDocument("notes.memo", {
			schema: obj({ title: str() }),
			version: 2,
			initial: () => ({ title: "" }),
			keyed: true,
			migrate: (old) => {
				const title = old.title as string;
				if (title === "bad") throw new Error("cannot migrate");
				migrated.push(title);
				return { title: `${title}!` };
			},
		});
		const memos: KeyedHandle<Note>[] = [];
		const { attempts, restart, errors, reference } = await restartable(objects, (attempt, self) => {
			memos.push(self.document(attempt === 1 ? Memo : MemoV2));
		});
		for (const key of ["a", "b", "c"]) {
			await memos[0]!.change(
				key,
				(draft) => {
					draft.title = key === "c" ? "bad" : key;
				},
				context,
			);
		}
		await restart();
		// The activation migrated nothing: no key was read.
		expect(migrated).toEqual([]);
		expect(await memos[1]!.get("a", context)).toEqual({ title: "a!" });
		expect(migrated).toEqual(["a"]);
		await attempts[1]!.tx(async (tx) => {
			expect(await tx.draft(memos[1]!, "b")).toEqual({ title: "b!" });
		}, context);
		expect(migrated).toEqual(["a", "b"]);
		expect(await rejection(memos[1]!.get("c", context))).toMatchObject({
			message: expect.stringContaining("cannot migrate"),
		});
		expect(errors.map(({ kind }) => kind)).toEqual(["object_failed", "object_failed"]);
		expect(reference.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
	});
});

describe("keys and the text rules", () => {
	/** Every key of `handle`, in order. */
	async function keysOf(handle: KeyedHandle<Note>): Promise<string[]> {
		const keys: string[] = [];
		for await (const key of handle.keys(context)) keys.push(key);
		return keys;
	}

	const title = (value: string) => (draft: Note) => {
		draft.title = value;
	};

	it("a lone surrogate in a key is U+FFFD at every entry point, in memory and in the store; NUL is refused", async () => {
		const store = await freshStore();
		const { host, notes, attempts } = await persisted(store);
		await notes().change("x\uD800", title("one"), context);
		expect(await keysOf(notes())).toEqual(["x\uFFFD"]);
		// One key: the change through either spelling reaches the same document and record.
		await notes().change("x\uFFFD", title("two"), context);
		await attempts[0]!.tx(async (tx) => {
			(await tx.draft(notes(), "x\uD800")).title += "!";
		}, context);
		expect(await notes().get("x\uD800", context)).toEqual({ title: "two!" });
		expect((await notes().watch("x\uD800", context))?.value).toEqual({ title: "two!" });
		for (const use of [
			() => notes().change("a\0b", title("nul"), context),
			() => notes().get("a\0b", context),
			() => notes().watch("a\0b", context),
			() => notes().retire("a\0b", context),
		]) {
			expect(await rejection(use())).toMatchObject({ code: "invalid", reason: "args" });
		}
		await notes().retire("x\uD800", context);
		expect(await keysOf(notes())).toEqual([]);
		await host.close(context);
		// The store has the key as memory had it.
		const again = await persisted(store);
		expect(await again.notes().get("x\uFFFD", context)).toBeUndefined();
		await again.host.close(context);
	});

	it("in memory too: one key per spelling, NUL refused", async () => {
		let memos: KeyedHandle<Note> | undefined;
		const { host } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
		});
		await memos!.change("x\uDC00", title("one"), context);
		expect(await memos!.get("x\uFFFD", context)).toEqual({ title: "one" });
		expect(await keysOf(memos!)).toEqual(["x\uFFFD"]);
		expect(await rejection(memos!.change("\0", title("nul"), context))).toMatchObject({ code: "invalid" });
		await host.close(context);
	});

	it("the empty key is a key: listed first, also on a later page", async () => {
		const store = await freshStore();
		const entries: Record<string, string> = { "": "empty" };
		for (let i = 0; i < 120; i++) entries[`k${String(i).padStart(3, "0")}`] = "x";
		await seed(store, entries);
		const { host, notes } = await persisted(store);
		const keys = await keysOf(notes());
		expect(keys.length).toBe(121);
		expect(keys[0]).toBe("");
		expect(await notes().get("", context)).toEqual({ title: "empty" });
		await host.close(context);
	});
});

describe("keyed watches", () => {
	it("watch(key) is undefined when absent; it follows the address through a retirement and a recreation", async () => {
		let memos: KeyedHandle<Note> | undefined;
		const { host, attempts } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
		});
		expect(await memos!.watch("a", context)).toBeUndefined();
		await memos!.change(
			"a",
			(d) => {
				d.title = "x";
			},
			context,
		);
		const watch = (await memos!.watch("a", context))!;
		expect(watch.value).toEqual({ title: "x" });
		const changes = changesOf(watch);
		await memos!.change(
			"a",
			(d) => {
				d.title = "y";
			},
			context,
		);
		await delivered();
		await memos!.retire("a", context);
		await delivered();
		await memos!.change(
			"a",
			(d) => {
				d.title = "z";
			},
			context,
		);
		await delivered();
		await attempts[0]!.tx(async (tx) => {
			await tx.retire(memos!, "a");
			(await tx.draft(memos!, "a")).title = "w";
		}, context);
		await delivered();
		expect(changes).toEqual([
			{ kind: "value", value: { title: "y" }, ops: [["s", ["title"], "y"]], retired: false },
			{ kind: "value", value: { title: "" }, ops: [["r", { title: "" }]], retired: true },
			{ kind: "value", value: { title: "z" }, ops: [["r", { title: "z" }]], retired: false },
			{ kind: "value", value: { title: "w" }, ops: [["r", { title: "w" }]], retired: true },
		]);
		await host.close(context);
		expect(await watch.closed).toEqual({ kind: "ended" });
	});

	it("a stopped watch unpins its key: its source is collected", async () => {
		let memos: KeyedHandle<Note> | undefined;
		const { host } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
		});
		await memos!.change(
			"a",
			(d) => {
				d.title = "x";
			},
			context,
		);
		let watch: WatchHandle<Note> | undefined = (await memos!.watch("a", context))!;
		// The watch's source: the slot's per-key source while pinned.
		const slot = (memos as unknown as { slot: { source(key: string): object } }).slot;
		const source = new WeakRef(slot.source("a"));
		await watch.stop();
		watch = undefined;
		await flushed();
		await expectCollected(source);
		await host.close(context);
	});
});

describe("at(key)", () => {
	it("is initial() while absent, a state member, derive and on source; retirement arrives with the flag", async () => {
		let memos: KeyedHandle<Note> | undefined;
		let pinned: Watchable<Note> | undefined;
		let upper: Watchable<string> | undefined;
		const seen: { title: string; retired: boolean }[] = [];
		const { host } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
			pinned = memos.at("a");
			upper = self.derive([pinned], ([note]) => note.title.toUpperCase());
			self.on(pinned, async ({ value, retired }) => void seen.push({ title: value.title, retired }));
		});
		expect(pinned!.value).toEqual({ title: "" });
		const changes = changesOf(await upper!.watch(context));
		await memos!.change(
			"a",
			(d) => {
				d.title = "x";
			},
			context,
		);
		await delivered();
		expect(pinned!.value).toEqual({ title: "x" });
		await memos!.retire("a", context);
		await delivered();
		await flushed();
		expect(changes).toEqual([
			{ kind: "value", value: "X", ops: [["r", "X"]], retired: false },
			{ kind: "value", value: "", ops: [["r", ""]], retired: true },
		]);
		expect(seen).toEqual([
			{ title: "", retired: false },
			{ title: "x", retired: false },
			{ title: "", retired: true },
		]);
		await host.close(context);
	});

	it("only in the factory", async () => {
		let memos: KeyedHandle<Note> | undefined;
		const { host } = await restartable(objects, (_, self) => {
			memos = self.document(Memo);
		});
		expect(() => memos!.at("a")).toThrow("valid only in the factory");
		await host.close(context);
	});

	it("a persisted key is loaded before the object goes live and stays pinned until the next factory returns", async () => {
		const store = await freshStore();
		await seed(store, { a: "x", b: "y" });
		let pinned: Watchable<Note> | undefined;
		const { host, restart, notes } = await persisted(store, (attempt, _, notes) => {
			pinned = notes.at(attempt === 1 ? "a" : "b");
		});
		expect(pinned!.value).toEqual({ title: "x" });
		const slot = (notes() as unknown as { slot: { source(key: string): object | undefined } }).slot;
		const first = new WeakRef(slot.source("a")!);
		await restart();
		expect(pinned!.value).toEqual({ title: "y" });
		expect(slot.source("a")).toBeUndefined();
		await expectCollected(first);
		await host.close(context);
	});
});
