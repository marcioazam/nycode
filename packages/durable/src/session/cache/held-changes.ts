// Deferred commits (`CommitPersistence`): changes adopted in memory first, pinned in the cache, stored later in a batch.
import { BACKGROUND_CONTEXT, type Context } from "@nycode/chord/context";
import { PendingOps } from "@nycode/chord/delta";
import type { DocumentCommitChange, StorageWrite } from "../../storage/types.ts";
import type { Timers } from "../../timers.ts";
import type { DocumentId, Seq } from "../../types.ts";
import { documentKey, incarnationKey } from "../keys.ts";
import type { MutationLine } from "../line/mutation-line.ts";
import type { CommitPublisher, ObservedCommit } from "../publication/commit-publisher.ts";
import { NO_OPERATIONS, storeHeld } from "../transaction/held-commits.ts";
import type { HeldDocument } from "../transaction/types.ts";
import type { Transaction } from "../transaction.ts";
import type { PublishFailure, Writer } from "../writer.ts";
import type { DocumentCache } from "./document-cache.ts";

/** A held document (`HeldDocument`) as the Session keeps it: pinned in the cache until stored. */
type Hold = HeldDocument & {
	/** When the earliest of its held commits must be stored, on the Session clock. */
	deadline: number;
	readonly unpin: () => void;
};

/** The armed store of held documents: a foreground timer for the earliest deadline, `fired` once its job is queued. */
type HoldTimer = { readonly at: number; disarm: () => void; fired: boolean };

const NO_HOLDS: readonly Hold[] = [];

const ignore = (): void => {};

/** What the held changes need of their Session. */
export type HeldChangesHost = {
	readonly clock: () => number;
	readonly timers: Timers;
	readonly writer: Writer;
	readonly line: MutationLine;
	readonly publisher: CommitPublisher;
	readonly cache: DocumentCache;
	/** Whether close began: close stores what is held itself. */
	readonly closing: () => boolean;
	/** Whether the Session failed: nothing is stored then. */
	readonly failed: () => boolean;
};

/**
 * Documents with held changes, by incarnation (record ID); each is pinned in the cache until they are stored. A deferred
 * commit is committed in memory first: it is adopted and shown to the Session's own observers, and its changes wait,
 * folded per document, for the first commit that reads or writes the document, the document's deadline, a drop of its
 * tracker, or close, which store them.
 */
export class HeldChanges {
	readonly #host: HeldChangesHost;
	readonly #holds = new Map<DocumentId, Hold>();
	#timer: HoldTimer | undefined;

	constructor(host: HeldChangesHost) {
		this.#host = host;
	}

	/** Documents with held changes, for tests that bound memory. */
	get size(): number {
		return this.#holds.size;
	}

	/** Every hold, as the close and the timer store them. */
	all(): readonly Hold[] {
		return [...this.#holds.values()];
	}

	/** The holds of the document incarnation `id`, to be stored before its tracker leaves the cache. */
	of(id: DocumentId): readonly Hold[] {
		const hold = this.#holds.get(id);
		return hold === undefined ? NO_HOLDS : [hold];
	}

	/**
	 * Take, for the commit `tx` about to be admitted, the holds of every incarnation it reads or writes
	 * (`Transaction.takeHeld()`): its own stored changes carry them. Taken only here, once nothing but Storage can fail.
	 */
	take(tx: Transaction): readonly Hold[] {
		return this.#holds.size === 0 ? NO_HOLDS : tx.takeHeld((id) => this.#holds.get(id));
	}

	/**
	 * Hold a deferred commit (`Transaction.holdable()`): adopt it in memory, queue its changes per document, pinned, by
	 * the earliest deadline of the document's held commits, and show it to the Session's own observers.
	 */
	adopt(
		tx: Transaction,
		held: NonNullable<ReturnType<Transaction["holdable"]>>,
		withinMs: number,
		context: Context,
	): PublishFailure | undefined {
		let documents: DocumentCommitChange[];
		try {
			documents = tx.adoptHeld();
		} catch (error) {
			// As a stored commit's: memory could not adopt it; the writer fails the Session.
			return { kind: "adoption", error };
		}
		const deadline = this.#host.clock() + withinMs;
		for (const { loaded, ops, base } of held) {
			const id = loaded.record.id;
			let hold = this.#holds.get(id);
			if (hold === undefined) {
				const unpin = this.#host.cache.pin(loaded.addressId, id);
				hold = { loaded, pending: new PendingOps(), base: false, deadline, unpin };
				this.#holds.set(id, hold);
			}
			hold.pending.push(ops);
			if (base) hold.base = true;
			if (deadline < hold.deadline) hold.deadline = deadline;
		}
		this.#armTimer();
		const publication: ObservedCommit = { kind: "memory", changes: documents };
		const failure = this.#host.publisher.notifyInternal(publication, context);
		return failure === undefined ? undefined : { kind: "listener", error: failure.error };
	}

	/**
	 * Store the held changes `select` returns in one storage transaction, through the writer, from a job on the line. A
	 * barrier: they are selected once every commit admitted before is published. Memory already has them, so only
	 * `observeCommits()` observers see it, published as the writer publishes it. A failure fails the Session, as every
	 * Storage failure does.
	 */
	async store(select: () => readonly Hold[], context: Context): Promise<void> {
		const { writer, line, publisher } = this.#host;
		const drained = writer.drained();
		if (drained !== undefined) await drained;
		const holds = select();
		if (holds.length === 0) return;
		const writes: Extract<StorageWrite, { readonly type: "document.change" }>[] = [];
		const changes: DocumentCommitChange[] = [];
		const keys: string[] = [];
		const stored: { readonly hold: Hold; readonly base: boolean }[] = [];
		for (const hold of holds) {
			const { record, tracker, valueVersion: version } = hold.loaded;
			const value = tracker.value;
			const content = storeHeld(hold, NO_OPERATIONS, value, version);
			writes.push({ type: "document.change", id: record.id, content: content.content });
			stored.push({ hold, base: content.content.kind === "base" });
			keys.push(documentKey(hold.loaded.addressId), incarnationKey(record.id));
			// Held documents are conversation documents.
			const conversationId = record.scope.kind === "conversation" ? record.scope.conversationId : undefined;
			changes.push({ type: "document", kind: "change", record, conversationId, version, value, ops: content.ops });
		}
		const publish = (seq: Seq | undefined): undefined => {
			for (const { hold, base } of stored) {
				if (base) hold.loaded.deltasSinceBase = 0;
				else hold.loaded.deltasSinceBase++;
			}
			if (seq !== undefined && publisher.hasHostObservers) publisher.notifyHosts({ seq, changes }, context);
			this.release(holds);
			return undefined;
		};
		// Run from a job on the line, which a failure it causes is the outcome of.
		const job = line.current;
		if (job === undefined) throw new Error("Held changes are stored from a job on the line");
		await writer.admit({ index: job.index, writes, keys, context, publish, discard: ignore }).outcome;
	}

	/** After their store: forget `holds`, unpin their documents, and move the timer to the next deadline. */
	release(holds: readonly Hold[]): void {
		for (const hold of holds) {
			this.#holds.delete(hold.loaded.record.id);
			hold.unpin();
		}
		this.#armTimer();
	}

	/** Close began: the timer goes. */
	disarm(): void {
		this.#timer?.disarm();
		this.#timer = undefined;
	}

	/** The Session closed: forget every hold, already stored. */
	clear(): void {
		this.#holds.clear();
	}

	/**
	 * Keep a foreground timer (Workers refuse background ones) for the earliest deadline of the held documents. When it
	 * fires, every held document is stored, in one storage transaction: a deadline is the latest time, and the others
	 * cost little more in the same transaction. Once fired, it stays until its job ran.
	 */
	#armTimer(): void {
		if (this.#host.closing()) return;
		let at = Infinity;
		for (const hold of this.#holds.values()) if (hold.deadline < at) at = hold.deadline;
		const armed = this.#timer;
		if (armed !== undefined && (armed.fired || armed.at === at)) return;
		armed?.disarm();
		this.#timer = undefined;
		if (at === Infinity) return;
		const timer: HoldTimer = { at, disarm: () => {}, fired: false };
		const run = (): void => {
			timer.fired = true;
			this.#host.line
				.maintain(async () => {
					if (this.#timer === timer) this.#timer = undefined;
					// Close stores what is held itself.
					if (this.#host.closing() || this.#host.failed()) return;
					await this.store(() => this.all(), BACKGROUND_CONTEXT);
				})
				.catch(() => {});
		};
		this.#timer = timer;
		timer.disarm = this.#host.timers.foreground(run, Math.max(0, at - this.#host.clock()));
	}
}
