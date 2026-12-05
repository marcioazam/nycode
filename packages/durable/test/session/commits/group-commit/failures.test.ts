// Group commit: failures per part, a publication that throws, a failure between two publications.

import type { Context } from "@nycode/chord/context";
import { type ConversationId, type Seq, SessionFailed, type TaskId } from "@nycode/durable";
import { describe, expect, it, vi } from "vitest";
import { idFromNumber } from "../../../../src/ids.ts";
import { CachedStorage } from "../../../../src/session/cached-storage.ts";
import { SessionImpl } from "../../../../src/session/session.ts";
import { Transaction } from "../../../../src/session/transaction.ts";
import { ControlledStorage, context, flush } from "../../../support/session-support.ts";
import { bump, DEFERRED, entryKinds, Note, notes, open } from "./group-commit-test-support.ts";

describe("group commit: failures per part", () => {
	it("publishes the parts received before a call rejects, then rejects them with its error", async () => {
		const { storage, session, ids, published } = await open(3);
		const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const second = bump(session, b);
		const third = bump(session, c);
		storage.rejectCall = storage.calls.length;
		await flush();
		held.release();
		await first;
		await expect(second).rejects.toThrow("connection lost");
		await expect(third).rejects.toThrow("connection lost");
		// Durable, so published.
		expect(published).toHaveLength(3);
		expect(await session.closed).toEqual({ kind: "failed", error: new Error("connection lost") });
		expect(await notes(storage, [a, b, c])).toEqual([1, 1, 1]);
	});

	it("fails every job after the first part of a call that rejects, except its other parts, with their storage error", async () => {
		const { storage, session, ids, published } = await open(1);
		const id = ids[0]!;
		const held = storage.hold();
		const first = session.commit((tx) => tx.appendEntry(id, { kind: "a" }), context);
		await held.entered;
		// Between the two parts of the failing call, a job without writes.
		const before = session.commit((tx) => tx.appendEntry(id, { kind: "b" }), context);
		const between = session.commit(async () => "no write", context);
		const after = session.commit((tx) => tx.appendEntry(id, { kind: "d" }), context);
		const outcomes = Promise.allSettled([first, before, between, after]);
		await flush();
		storage.rejectCall = storage.calls.length;
		held.release();
		const [a, b, n, d] = await outcomes;
		expect(a.status).toBe("fulfilled");
		expect(b).toMatchObject({ status: "rejected", reason: new Error("connection lost") });
		expect((n as PromiseRejectedResult).reason).toBeInstanceOf(SessionFailed);
		expect(d).toMatchObject({ status: "rejected", reason: new Error("connection lost") });
		// Both parts were received, so they were published before they rejected.
		expect(storage.calls.at(-1)).toHaveLength(2);
		expect(published).toHaveLength(3);
		expect(await session.closed).toEqual({ kind: "failed", error: new Error("connection lost") });
	});

	it("reports SessionFailed with the first error for a call that rejects after another failure failed the Session", async () => {
		const { storage, session, ids, published } = await open(1);
		const id = ids[0]!;
		const held = storage.hold();
		const inFlight = session.commit((tx) => tx.appendEntry(id, { kind: "a" }), context);
		await held.entered;
		// A later job's read fails first, and fails the Session; then the call in flight rejects with another error.
		const first = new Error("first failure: read");
		vi.spyOn(storage, "task").mockRejectedValueOnce(first);
		const reading = session.commit((tx) => tx.task(idFromNumber<TaskId>(999)), context);
		reading.catch(() => {});
		await flush();
		expect(session.failure).toEqual({ error: first });
		storage.rejectCall = storage.calls.length - 1;
		held.release();
		await expect(reading).rejects.toBe(first);
		const outcome = await inFlight.then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(outcome).toBeInstanceOf(SessionFailed);
		expect((outcome as SessionFailed).cause).toBe(first);
		// Nothing of the call is published once the Session failed.
		expect(published).toEqual([]);
		expect(await session.closed).toEqual({ kind: "failed", error: first });
	});

	for (const value of [undefined, null]) {
		it(`rejects every part of a call with its rejection value, ${value} included`, async () => {
			const { storage, session, ids } = await open(3);
			const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
			const held = storage.hold();
			const first = bump(session, a);
			await held.entered;
			const settle = (promise: Promise<unknown>) =>
				promise.then(
					() => ({ kind: "resolved" }),
					(error: unknown) => ({ kind: "rejected", error }),
				);
			const parts = [settle(bump(session, b)), settle(bump(session, c))];
			await flush();
			storage.rejection = { value };
			storage.rejectCall = storage.calls.length;
			held.release();
			await first;
			expect(await Promise.all(parts)).toEqual([
				{ kind: "rejected", error: value },
				{ kind: "rejected", error: value },
			]);
			expect(await session.closed).toEqual({ kind: "failed", error: value });
		});

		it(`rejects a refused part with its refusal, ${value} included, and the parts after it with SessionFailed`, async () => {
			const { storage, session, ids } = await open(3);
			const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
			const held = storage.hold();
			const first = bump(session, a);
			await held.entered;
			const refused = session
				.commit((tx) => tx.appendEntry(b, { kind: "refuse" }), context)
				.then(
					() => ({ kind: "resolved" }),
					(error: unknown) => ({ kind: "rejected", error }),
				);
			const after = bump(session, c).then(
				() => undefined,
				(error: unknown) => error,
			);
			await flush();
			storage.refusal = { value };
			storage.refuse = (writes) => writes.some((write) => write.type === "entry" && write.value.kind === "refuse");
			held.release();
			await first;
			expect(await refused).toEqual({ kind: "rejected", error: value });
			expect(await after).toBeInstanceOf(SessionFailed);
			expect(await session.closed).toEqual({ kind: "failed", error: value });
		});
	}

	it("leaves the parts after one whose adoption throws unpublished, rejected with SessionFailed", async () => {
		const { storage, session, ids, published } = await open(4);
		const [a, b, c, d] = ids as [ConversationId, ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const before = bump(session, b);
		const failing = bump(session, c);
		const after = bump(session, d);
		const failure = new Error("adoption failed");
		const adopt = Transaction.prototype.adopt;
		let adoptions = 0;
		vi.spyOn(Transaction.prototype, "adopt").mockImplementation(function (this: Transaction, seq: Seq) {
			if (++adoptions === 3) throw failure;
			return adopt.call(this, seq);
		});
		await flush();
		held.release();
		await first;
		await before;
		await expect(failing).rejects.toBe(failure);
		await expect(after).rejects.toBeInstanceOf(SessionFailed);
		expect(published).toHaveLength(2);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		// All four are durable: reopening recovers the unpublished one.
		vi.restoreAllMocks();
		expect(await notes(storage, [a, b, c, d])).toEqual([1, 1, 1, 1]);
	});
});

describe("group commit: a publication that throws", () => {
	it("fails the Session for a deferred commit memory cannot adopt, and still closes", async () => {
		const { session, ids, published } = await open(2);
		const [a, b] = ids as [ConversationId, ConversationId];
		await bump(session, a);
		await bump(session, b);
		published.length = 0;
		const failure = new Error("held adoption failed");
		vi.spyOn(Transaction.prototype, "adoptHeld").mockImplementationOnce(() => {
			throw failure;
		});
		const held = bump(session, a, DEFERRED);
		const after = bump(session, b);
		await expect(held).rejects.toBe(failure);
		await expect(after).rejects.toBeInstanceOf(SessionFailed);
		expect(published).toEqual([]);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		await session.close(context);
	});

	it("settles a deferred commit whose adoption throws, alone, and closes", async () => {
		// Astra's: the only commit is the deferred one, on a storage that runs nothing else.
		const storage = new ControlledStorage();
		const session = new SessionImpl(storage);
		const id = await session.commit(async (tx) => {
			const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await tx.doc(Note, conversation.id);
			return conversation.id;
		}, context);
		const failure = new Error("injected held adoption failure");
		vi.spyOn(Transaction.prototype, "adoptHeld").mockImplementationOnce(() => {
			throw failure;
		});
		await expect(bump(session, id, DEFERRED)).rejects.toBe(failure);
		expect(session.failure).toEqual({ error: failure });
		await session.close(context);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		expect(session.lineSizes).toEqual({ outstanding: 0, unpublished: 0, reads: 0 });
	});

	it("fails the Session for a throw in the read caches' write-through, and leaves the later parts unpublished", async () => {
		const { storage, session, ids, published } = await open(3);
		const [a, b, c] = ids as [ConversationId, ConversationId, ConversationId];
		const held = storage.hold();
		const first = bump(session, a);
		await held.entered;
		const failing = bump(session, b);
		const after = bump(session, c);
		await flush();
		const failure = new Error("cache write failed");
		const write = CachedStorage.prototype.published;
		let writes = 0;
		vi.spyOn(CachedStorage.prototype, "published").mockImplementation(function (this: CachedStorage, batch) {
			if (++writes === 2) throw failure;
			return write.call(this, batch);
		});
		held.release();
		await first;
		await expect(failing).rejects.toBe(failure);
		await expect(after).rejects.toBeInstanceOf(SessionFailed);
		expect(published).toHaveLength(1);
		expect(await session.closed).toEqual({ kind: "failed", error: failure });
		await session.close(context);
	});
});

describe("group commit: a failure between two publications", () => {
	it("publishes no part of a call after a failure that a continuation of an earlier part caused", async () => {
		const { storage, session, ids, published } = await open(1);
		const id = ids[0]!;
		const held = storage.hold();
		const lead = session.commit((tx) => tx.appendEntry(id, { kind: "lead" }), context);
		await held.entered;
		const one = session.commit((tx) => tx.appendEntry(id, { kind: "one" }), context);
		const two = session.commit((tx) => tx.appendEntry(id, { kind: "two" }), context);
		two.catch(() => {});
		// What `one` resolves runs in the hop before `two` is published: a read there fails the Session.
		const read = new Error("read failed between publications");
		vi.spyOn(storage, "task").mockRejectedValue(read);
		const failing = one.then(() => session.commit((tx) => tx.task(idFromNumber<TaskId>(999)), context));
		failing.catch(() => {});
		await flush();
		held.release();
		await Promise.allSettled([lead, one, two, failing]);
		expect(entryKinds(published)).toEqual(["lead", "one"]);
		const outcome = await two.then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(outcome).toBeInstanceOf(SessionFailed);
		expect((outcome as SessionFailed).cause).toBe(read);
	});

	it("publishes no part of a call after the Session fails in a continuation of an earlier part", async () => {
		// Sol's: `one`'s continuation fails the Session itself.
		const { storage, session, ids, published } = await open(1);
		const id = ids[0]!;
		const held = storage.hold();
		const lead = session.commit((tx) => tx.appendEntry(id, { kind: "lead" }), context);
		await held.entered;
		const failure = new Error("failed between publications");
		const one = session.commit((tx) => tx.appendEntry(id, { kind: "one" }), context);
		void one.then(() => session.fail(failure));
		const two = session.commit((tx) => tx.appendEntry(id, { kind: "two" }), context);
		two.catch(() => {});
		await flush();
		held.release();
		await Promise.allSettled([lead, one, two]);
		expect(entryKinds(published)).toEqual(["lead", "one"]);
		await expect(two).rejects.toBeInstanceOf(SessionFailed);
	});

	it("checks the failure when a storage's scope runs a publication it deferred, not when it was asked to", async () => {
		const { storage, session, ids, published } = await open(1);
		const id = ids[0]!;
		const failure = new Error("failed before a deferred publication ran");
		let calls = 0;
		// The second publication's scope is entered before the failure; it runs the publication only after it.
		(storage as { publishing?: (publish: () => void, context: Context) => void }).publishing = (publish) => {
			if (++calls === 2) session.fail(failure);
			setTimeout(publish, 0);
		};
		const held = storage.hold();
		const lead = session.commit((tx) => tx.appendEntry(id, { kind: "lead" }), context);
		await held.entered;
		const one = session.commit((tx) => tx.appendEntry(id, { kind: "one" }), context);
		one.catch(() => {});
		await flush();
		held.release();
		await Promise.allSettled([lead, one]);
		expect(entryKinds(published)).toEqual(["lead"]);
		await expect(one).rejects.toBeInstanceOf(SessionFailed);
	});
});
