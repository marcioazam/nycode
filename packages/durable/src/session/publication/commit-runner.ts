// One commit of the Session on its line: the callback, its settlement, its admission to the writer, and its adoption.
import type { Context } from "@nycode/chord/context";
import { addressId } from "../../definitions/documents.ts";
import { ReadOnlySession } from "../../errors.ts";
import type { StorageWrite } from "../../storage/types.ts";
import type { Seq } from "../../types.ts";
import type { DocumentCache } from "../cache/document-cache.ts";
import type { HeldChanges } from "../cache/held-changes.ts";
import type { Ran } from "../line/mutation-line.ts";
import type { AdoptedDocuments, TransactionHost, TransactionScope } from "../transaction/types.ts";
import { Transaction } from "../transaction.ts";
import type { PublishFailure, Writer } from "../writer.ts";
import type { CommitPublisher } from "./commit-publisher.ts";
import type { TaskDocumentIndex } from "./task-documents.ts";

/** What a commit needs of its Session. */
export type CommitRunnerHost = {
	/** The services a transaction uses while it holds the line. */
	readonly transactionHost: TransactionHost;
	readonly writer: Writer;
	readonly held: HeldChanges;
	readonly cache: DocumentCache;
	readonly publisher: CommitPublisher;
	readonly taskDocuments: TaskDocumentIndex;
	/** Refuse every commit with writes (`HarnessOptions.readOnly`). */
	readonly readOnly: boolean;
	/** Throw `SessionFailed` when the Session failed. */
	readonly assertHealthy: () => void;
	/**
	 * Keys a commit writes besides its records' (`SessionImpl.membershipKeys()`), at its admission, on the line: a
	 * Harness adds the ownership memberships its task changes write.
	 */
	readonly membershipKeys: (tx: Transaction) => readonly string[] | Promise<readonly string[]>;
};

/** A held document taken by a commit that stores it (`HeldChanges.take()`). */
type Taken = ReturnType<HeldChanges["take"]>;

/** Runs the commits of one Session: the line job of each, ending at its admission to the writer. */
export class CommitRunner {
	readonly #host: CommitRunnerHost;

	constructor(host: CommitRunnerHost) {
		this.#host = host;
	}

	/**
	 * On the line, run `change` in a transaction and admit its writes: the job's result carries the writer's outcome of
	 * the commit, which the line delivers after its publication. `withinMs` defers it in memory (`CommitPersistence`).
	 */
	async run<T>(
		change: (tx: Transaction) => T | Promise<T>,
		context: Context,
		scope: TransactionScope | undefined,
		withinMs: number | undefined,
		index: number,
	): Promise<Ran<T>> {
		const { cache, held: heldChanges, writer } = this.#host;
		this.#host.assertHealthy();
		context.abortSignal?.throwIfAborted();
		const tx = new Transaction(this.#host.transactionHost, context, scope);
		let result: T;
		try {
			result = await change(tx);
			// A callback that caught a failed read must not commit, nor succeed as if it had.
			this.#host.assertHealthy();
		} catch (error) {
			await tx.settleFailure();
			cache.sweepNow();
			throw error;
		}
		let writes: readonly StorageWrite[];
		try {
			writes = await tx.settleSuccess();
		} catch (error) {
			// Settlement aborted every change already.
			cache.sweepNow();
			throw error;
		}
		if (writes.length === 0) {
			tx.discard();
			cache.sweepNow();
			return { value: result };
		}
		if (this.#host.readOnly) {
			// Refused before Storage: the Session stays healthy, and the caller sees why.
			tx.discard();
			cache.sweepNow();
			throw new ReadOnlySession("a commit with writes");
		}
		const discard = (): void => tx.discard();
		if (withinMs !== undefined) {
			const held = tx.holdable();
			if (held !== undefined) {
				// Adopted in memory when the commits before it are published, as a part of no storage call.
				const part = writer.admit({
					index,
					writes: undefined,
					keys: tx.writeKeys(),
					context,
					publish: () => heldChanges.adopt(tx, held, withinMs, context),
					discard,
				});
				cache.sweepNow();
				return { value: result, after: part.outcome };
			}
		}
		let membership = this.#host.membershipKeys(tx);
		if (!Array.isArray(membership)) {
			try {
				membership = await membership;
			} catch (error) {
				tx.discard();
				cache.sweepNow();
				throw error;
			}
		}
		// Logical admission. Held changes leave their queue only here, once nothing but Storage can fail; a commit never
		// stores a hold adopted after it in line order. Taken before the keys, so the documents it stores held changes of
		// are its writes too: a later job that reads one waits for it instead of storing them again.
		const taken = heldChanges.take(tx);
		const keys = tx.writeKeys();
		for (const key of membership as readonly string[]) keys.push(key);
		const part = writer.admit({
			index,
			writes,
			keys,
			context,
			// A stored part is published with the seq of its call (`Writer`).
			publish: (seq) => this.#adopt(tx, writes, taken, seq!, context),
			discard,
		});
		cache.sweepNow();
		return { value: result, after: part.outcome };
	}

	/**
	 * Publish a stored commit (`Writer`), after the read caches took its writes: adopt it in memory and run its
	 * publication. A throw of the adoption leaves memory behind durable state; the writer fails the Session with it.
	 */
	#adopt(
		tx: Transaction,
		writes: readonly StorageWrite[],
		taken: Taken,
		seq: Seq,
		context: Context,
	): PublishFailure | undefined {
		const { cache, held, publisher, taskDocuments } = this.#host;
		let documents: AdoptedDocuments;
		try {
			documents = tx.adopt(seq);
		} catch (error) {
			return { kind: "adoption", error };
		}
		taskDocuments.apply(tx, writes, documents, seq);
		const failure = publisher.publish(seq, writes, documents, context);
		if (taken.length > 0) held.release(taken);
		for (const document of documents.stored) cache.touch(addressId(document.record));
		return failure === undefined ? undefined : { kind: "listener", error: failure.error };
	}
}
