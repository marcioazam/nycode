// Group commit: deferred commits, publication and its scope, upkeep through the writer, backpressure and bounds.

import type { Context } from "@nycode/chord/context";
import { type ConversationId, defineDoc, SessionFailed } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { context, flush } from "../../../support/session-support.ts";
import { eventually, settled } from "../../../support/task-support.ts";
import { bump, DEFERRED, Note, notes, open } from "./group-commit-test-support.ts";

describe("group commit: deferred commits", () => {
	it("publishes a deferred commit only once the commit before it is published", async () => {
		const { storage, session, ids, published } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		// Only a change of an existing document is held.
		await bump(session, b);
		published.length = 0;
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const later = bump(session, b, DEFERRED);
		await flush();
		expect(published).toHaveLength(0);
		held.release();
		await Promise.all([first, later]);
		expect(published.map((publication) => publication.kind)).toEqual(["stored", "memory"]);
		await session.close(context);
	});

	it("never publishes a deferred commit behind a commit that fails", async () => {
		const { storage, session, ids, published } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, b);
		published.length = 0;
		const held = storage.hold();
		const first = session.commit((tx) => tx.appendEntry(a, { kind: "refuse" }), context);
		await held.entered;
		const later = bump(session, b, DEFERRED);
		storage.refuse = (writes) => writes.some((write) => write.type === "entry" && write.value.kind === "refuse");
		held.release();
		await expect(first).rejects.toThrow("refused");
		await expect(later).rejects.toBeInstanceOf(SessionFailed);
		expect(published).toEqual([]);
	});
});

describe("group commit: publication", () => {
	it("publishes the parts of one call a macrotask apart: what one resolves runs before the next is published", async () => {
		const { storage, session, ids, published } = await open(3);
		const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const second = bump(session, b);
		const third = bump(session, c);
		let seenAtSecond: number | undefined;
		void second.then(() => {
			seenAtSecond = published.length;
		});
		await flush();
		held.release();
		await Promise.all([first, second, third]);
		expect(storage.calls.at(-1)).toHaveLength(2);
		expect(seenAtSecond).toBe(2);
		expect(published).toHaveLength(3);
		await session.close(context);
	});
});

describe("group commit: the storage's publication scope", () => {
	it("publishes each commit inside the storage's scope, the next only once one it runs later ran", async () => {
		const { storage, session, ids, published } = await open(3);
		const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
		const scopes: string[] = [];
		let depth = 0;
		// Runs each publication a macrotask later, inside a scope of its own.
		(storage as { publishing?: (publish: () => void, context: Context) => void }).publishing = (publish) => {
			setTimeout(() => {
				depth++;
				scopes.push(`open ${published.length}`);
				publish();
				scopes.push(`close ${published.length}`);
				depth--;
			}, 0);
		};
		let inside: boolean[] = [];
		session.followCommits(() => {
			inside.push(depth === 1);
		});
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const rest = [bump(session, b), bump(session, c)];
		await flush();
		inside = [];
		held.release();
		await Promise.all([first, ...rest]);
		expect(inside).toEqual([true, true, true]);
		expect(scopes).toEqual(["open 0", "close 1", "open 1", "close 2", "open 2", "close 3"]);
		await session.close(context);
	});

	it("reports a scope that throws instead of running the publication, and publishes the commit", async () => {
		const { storage, session, ids, published } = await open(1);
		const reports: unknown[] = [];
		session.report = (error) => {
			reports.push(error);
		};
		(storage as { publishing?: (publish: () => void, context: Context) => void }).publishing = () => {
			throw new Error("no scope");
		};
		expect(await bump(session, ids[0]!)).toBe(0);
		expect(published).toHaveLength(1);
		expect(reports).toEqual([new Error("no scope")]);
		await session.close(context);
	});
});

describe("group commit: upkeep through the writer", () => {
	it("stores held changes for an unload after the call in flight", async () => {
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, a);
		await bump(session, b, DEFERRED);
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const unloading = session.unloadDocuments();
		expect(await settled(unloading)).toBe(false);
		held.release();
		await Promise.all([first, unloading]);
		expect(storage.calls.at(-1)!.flat()).toMatchObject([{ type: "document.change" }]);
		expect(await session.snapshot(Note, b, context)).toEqual({ n: 1 });
		await session.close(context);
		expect(await notes(storage, [a, b])).toEqual([2, 1]);
	});

	it("stores held changes for a version reload inside a callback after the call in flight", async () => {
		const NoteV2 = defineDoc<{ n: number; migrated: true }>({
			checkpointWhen: () => false,
			kind: "gc.note",
			version: 2,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({ n: 0, migrated: true }),
			migrate: (value) => ({ ...(value as { n: number }), migrated: true }),
		});
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, a);
		await bump(session, b);
		await bump(session, b, DEFERRED);
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const reloading = session.commit(async (tx) => (await tx.doc(NoteV2, b)).n, context);
		expect(await settled(reloading)).toBe(false);
		held.release();
		await first;
		// The reload found what memory held, stored first.
		expect(await reloading).toBe(2);
		await session.close(context);
	});

	it("stores held changes at their deadline after the call in flight", async () => {
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, a);
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const later = bump(session, b, { persistence: { kind: "deferred", withinMs: 0 } });
		await flush();
		const calls = storage.calls.length;
		held.release();
		await Promise.all([first, later]);
		await eventually(() => storage.calls.length === calls + 1);
		expect(storage.calls.at(-1)!.flat()).toMatchObject([{ type: "document.create" }]);
		await session.close(context);
	});

	it("drains the calls in flight and stores held changes when it closes", async () => {
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const later = bump(session, b, DEFERRED);
		await flush();
		const closing = session.close(context);
		held.release();
		await Promise.all([first, later]);
		await closing;
		expect(await session.closed).toEqual({ kind: "closed" });
		expect(await notes(storage, [a, b])).toEqual([1, 1]);
	});
});

describe("group commit: backpressure and bounds", () => {
	it("starts no job past 256 without a delivered outcome, and returns its line state to zero when idle", async () => {
		const { storage, session, ids } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		let ran = 0;
		const appends: Promise<unknown>[] = [];
		for (let n = 0; n < 300; n++) {
			appends.push(
				session.commit(async (tx) => {
					ran++;
					await tx.appendEntry(b, { kind: "note" });
				}, context),
			);
		}
		await eventually(() => ran === 255);
		await flush();
		expect(ran).toBe(255);
		expect(session.lineSizes.outstanding).toBe(256);
		held.release();
		await Promise.all([first, ...appends]);
		expect(ran).toBe(300);
		expect(session.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
		await session.close(context);
	});
});
