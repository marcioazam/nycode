// Group commit on the Session line (docs/group-commit.md): batching, gates, outcome fences, publication, failures per
// part, upkeep through the writer, backpressure, bounds, and a randomized interleaving against an oracle.
//
// Writers, gates and storages shared by the group commit tests of this directory.

import type { Context } from "@nycode/chord/context";
import {
	type CommitOptions,
	type CommitResult,
	type ConversationId,
	defineDoc,
	type Seq,
	type StorageWrite,
} from "@nycode/durable";
import { afterEach, vi } from "vitest";
import type { ObservedCommit } from "../../../../src/session/publication/commit-publisher.ts";
import { SessionImpl } from "../../../../src/session/session.ts";
import { ControlledStorage, context, refusingAt } from "../../../support/session-support.ts";
import { type Deferred, deferred } from "../../../support/task-support.ts";

/** A latest, initial-fork conversation document: one key per conversation, and one a deferred commit may hold. */
export const Note = defineDoc<{ n: number }>({
	checkpointWhen: () => false,
	kind: "gc.note",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ n: 0 }),
});

export const Shared = defineDoc<{ n: number }>({
	checkpointWhen: () => false,
	kind: "gc.shared",
	version: 1,
	scope: "session",
	initial: () => ({ n: 0 }),
});

export const DEFERRED = { persistence: { kind: "deferred", withinMs: Number.POSITIVE_INFINITY } } as const;

/**
 * Memory storage whose `commit()` calls are recorded and can be held in flight, and whose batches can be refused
 * (failed before adoption) or whose calls can reject after their receipts.
 */
class BatchStorage extends ControlledStorage {
	readonly calls: (readonly (readonly StorageWrite[])[])[] = [];
	/** Refuse the next batch this matches, with `refusal.value`. */
	refuse: ((writes: readonly StorageWrite[]) => boolean) | undefined;
	refusal: { readonly value: unknown } = { value: new Error("refused") };
	/** Reject the call with this index after its batches are stored, with `rejection.value`. */
	rejectCall: number | undefined;
	rejection: { readonly value: unknown } = { value: new Error("connection lost") };
	/** Delay each call by up to this many milliseconds, at random. */
	latency: (() => number) | undefined;
	#held: { readonly entered: Deferred; readonly gate: Deferred } | undefined;

	/** Hold the next call in flight until released. */
	hold(): { readonly entered: Promise<void>; release(): void } {
		const held = { entered: deferred(), gate: deferred() };
		this.#held = held;
		return { entered: held.entered.promise, release: () => held.gate.resolve() };
	}

	override async commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		commitContext: Context,
	): Promise<CommitResult> {
		const call = this.calls.length;
		this.calls.push(batches);
		const held = this.#held;
		this.#held = undefined;
		if (held !== undefined) {
			held.entered.resolve();
			await held.gate.promise;
		}
		const delay = this.latency?.();
		if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
		const refuses = (writes: readonly StorageWrite[]): boolean => {
			if (this.refuse?.(writes) !== true) return false;
			this.refuse = undefined;
			return true;
		};
		const result = await refusingAt(
			(...args) => super.commit(...args),
			batches,
			receive,
			commitContext,
			refuses,
			this.refusal.value,
		);
		if (this.rejectCall === call) throw this.rejection.value;
		return result;
	}
}

export async function open(conversations: number): Promise<{
	readonly storage: BatchStorage;
	readonly session: SessionImpl;
	readonly ids: ConversationId[];
	readonly published: ObservedCommit[];
}> {
	const storage = new BatchStorage();
	const session = new SessionImpl(storage, Date.now, () => 600_000);
	const ids = await session.commit(async (tx) => {
		const created: ConversationId[] = [];
		for (let n = 0; n < conversations; n++) {
			created.push((await tx.createConversation({ ownership: { kind: "ownerless" } })).id);
		}
		return created;
	}, context);
	const published: ObservedCommit[] = [];
	session.followCommits((publication) => {
		published.push(publication);
	});
	return { storage, session, ids, published };
}

/** Increment conversation `id`'s note; resolves with the value it read. */
export function bump(session: SessionImpl, id: ConversationId, options?: CommitOptions): Promise<number> {
	return session.commit(
		async (tx) => {
			const note = await tx.doc(Note, id);
			return note.n++;
		},
		context,
		options,
	);
}

/** Record the order in which `promises` settle, by name; a rejection as `name!`. */
export function settleOrder(promises: Record<string, Promise<unknown>>): string[] {
	const order: string[] = [];
	for (const [name, promise] of Object.entries(promises)) {
		promise.then(
			() => order.push(name),
			() => order.push(`${name}!`),
		);
	}
	return order;
}

/** The note values a reopened Session over `storage` reads, per conversation. */
export async function notes(storage: BatchStorage, ids: readonly ConversationId[]): Promise<number[]> {
	const reopened = new SessionImpl(storage.reopen());
	const values: number[] = [];
	for (const id of ids) values.push((await reopened.snapshot(Note, id, context))?.n ?? 0);
	await reopened.close(context);
	return values;
}

/** The kinds of the entries `published` holds, in order. */
export function entryKinds(published: readonly ObservedCommit[]): string[] {
	return published.flatMap((publication) =>
		publication.kind === "stored"
			? publication.changes.flatMap((change) => (change.type === "entry" ? [change.value.kind] : []))
			: [],
	);
}

afterEach(() => {
	vi.restoreAllMocks();
});
