// The execution of the commit queue's steps (slice 6a §2, §3, group commit S18): the commits of one group admitted
// together, written in one backend transaction (each commit its own seq, outbox commit and adoption, in queue order;
// the metadata once) or again one by one when one's own writes throw, a series in one transaction, and the memory
// (`lastSeq`, the allocator's value, the catalog) that follows each `COMMIT`.

import type { Context } from "../../context/index.ts";
import { ChordError } from "../../data/index.ts";
import type { SqliteDatabase } from "../../sqlite/index.ts";
import { chordMetrics } from "../../telemetry.ts";
import type { TableRecord } from "../catalog.ts";
import type { CommitFence, QueuedCommit, SeriesResult } from "../store.ts";
import type { CommitAnnouncer } from "./commit-announcer.ts";
import type { CommitWriter, GroupWritten, SeriesCommit, Written } from "./commit-writes.ts";
import type { StagedWrite, Step } from "./step.ts";

/** What the steps need of the store: its usability check, its stop after an unknown outcome, its stopped error. */
export type StepStore = {
	/** Throws `unavailable/storage_failed` once the store stopped, `released` once it closed. */
	usable(): void;
	/** Stops the store after `error` (once); returns the error the caller rejects with. */
	fail(error: unknown): ChordError;
	/** The `unavailable/storage_failed` error of the stopped store; `undefined` while it runs. */
	stopped(): ChordError | undefined;
};

/** The step's own error, until its callback throws one: a distinct value no thrown error can be. */
const NONE: unique symbol = Symbol("none");

/**
 * The machinery the commit queue's turns run: admission, the backend transactions, the adoption and the series, and
 * the memory that follows each `COMMIT` (`lastSeq`, the allocator's committed value, the catalog by SQL name). The
 * queue itself — what joins a group, what waits — is the store's.
 */
export class CommitSteps {
	readonly #db: SqliteDatabase;
	readonly #writer: CommitWriter;
	readonly #catalog: Map<string, TableRecord>;
	readonly #announcer: CommitAnnouncer;
	readonly #store: StepStore;
	#lastSeq: number;
	/** The allocator's value as the last commit persisted it (an export's manifest). */
	#committedNextId: number;

	constructor(
		db: SqliteDatabase,
		writer: CommitWriter,
		catalog: Map<string, TableRecord>,
		announcer: CommitAnnouncer,
		meta: { readonly lastSeq: number; readonly nextId: number },
		store: StepStore,
	) {
		this.#db = db;
		this.#writer = writer;
		this.#catalog = catalog;
		this.#announcer = announcer;
		this.#store = store;
		this.#lastSeq = meta.lastSeq;
		this.#committedNextId = meta.nextId;
	}

	/** The seq of the store's last commit (0 for a new store). */
	get lastSeq(): number {
		return this.#lastSeq;
	}

	/** The allocator's value as the last commit persisted it. */
	get nextId(): number {
		return this.#committedNextId;
	}

	/** Memory follows a durable position: the seq, the allocator's value and the tables as of it. */
	follow(lastSeq: number, nextId: number, tables: ReadonlyMap<string, TableRecord>): void {
		this.#lastSeq = lastSeq;
		this.#committedNextId = nextId;
		for (const [name, record] of tables) this.#catalog.set(name, record);
	}

	/**
	 * A group's turn (it takes no more commits from here): its commits admitted together at its entry, one as its own
	 * step, several written in one backend transaction (`#grouped`). Settles every commit's promise.
	 */
	async group(group: readonly QueuedCommit[]): Promise<void> {
		try {
			this.#store.usable();
		} catch (error) {
			for (const queued of group) queued.reject(error);
			return;
		}
		// Admitted together at the group's entry, as one step admits its commit: each runs to its end from here.
		const admitted = group.filter((queued) => {
			try {
				if (queued.fence.admit()) return true;
				queued.reject(discarded());
			} catch (error) {
				// As a lone step: a throwing admission rejects its commit with that error, the queue goes on.
				queued.reject(error);
			}
			return false;
		});
		if (admitted.length === 1) {
			const [queued] = admitted;
			return this.#alone(queued!, () => this.admittedStep(queued!.writes, queued!.fence, queued!.context));
		}
		if (admitted.length > 1) await this.#grouped(admitted);
	}

	/** Settles `queued`'s promise with `step`, its own step. */
	async #alone(queued: QueuedCommit, step: () => Promise<number>): Promise<void> {
		try {
			queued.resolve(await step());
		} catch (error) {
			queued.reject(error);
		}
	}

	/**
	 * Admitted commits in one backend transaction, each on its own step and seq, the metadata once; after `COMMIT`,
	 * memory, the counts and each commit's adoption in order. When a commit's own writes throw (a refusal, D4), the
	 * transaction rolls back whole and every commit runs again alone, admitted already: only the ones whose own writes
	 * throw are refused, as without grouping. Any other failure is an unknown outcome that stops the store.
	 */
	async #grouped(admitted: readonly QueuedCommit[]): Promise<void> {
		// Near the end of the seq range, alone: the commits that still fit are stored, the first past it stops the store.
		if (this.#lastSeq + admitted.length > Number.MAX_SAFE_INTEGER) {
			await this.#eachAlone(admitted);
			return;
		}
		let thrown: unknown = NONE;
		let done: GroupWritten;
		try {
			done = await this.#db.transaction(async (executor) => {
				try {
					return await this.#writer.group(executor, this.#lastSeq, admitted);
				} catch (error) {
					thrown = error;
					throw error;
				}
			});
		} catch (error) {
			if (error !== thrown) {
				const failed = this.#store.fail(error);
				for (const queued of admitted) queued.reject(failed);
				return;
			}
			await this.#eachAlone(admitted);
			return;
		}
		this.#adoptGroup(admitted, done);
	}

	/** Runs admitted commits one by one, each its own step, in order. */
	async #eachAlone(admitted: readonly QueuedCommit[]): Promise<void> {
		for (const queued of admitted) {
			await this.#alone(queued, () => this.admittedStep(queued.writes, queued.fence, queued.context));
		}
	}

	/**
	 * After a group's `COMMIT`, commit by commit as after a lone step: memory follows it, it counts through its own
	 * context (the metadata statement ran on the last one's step), it is adopted. Anything that throws here (an adoption,
	 * a metrics adapter) is an unknown outcome: memory takes the whole group (it is durable), the store stops, and that
	 * commit and the ones after it reject `storage_failed`, unadopted.
	 */
	#adoptGroup(admitted: readonly QueuedCommit[], { steps, written }: GroupWritten): void {
		let index = 0;
		try {
			for (; index < admitted.length; index++) {
				const queued = admitted[index]!;
				const { step, nextId } = steps[index]!;
				this.follow(step.seq, nextId, step.tables);
				const metrics = chordMetrics(queued.context.telemetry.metrics);
				metrics.counter("chord.store.commits").add(1);
				metrics.counter("chord.store.statements").add(step.statements);
				queued.fence.adopt(step.seq, step.created, step.rows);
				queued.resolve(step.seq);
			}
		} catch (error) {
			const last = written.last!;
			this.follow(last.seq, last.nextId, last.tables);
			const failed = this.#store.fail(error);
			for (const rest of admitted.slice(index)) rest.reject(failed);
		}
		// Durable either way: the whole group is stored.
		this.#announcer.announce();
	}

	/**
	 * An admitted commit's step (`commit`'s semantics after admission; `fence` only adopts): it runs to its end, also
	 * when the store closes meanwhile (close waits for it); only a backend failure before it, closing or not, refuses it.
	 */
	async admittedStep(writes: readonly StagedWrite[], fence: CommitFence, context: Context): Promise<number> {
		const stopped = this.#store.stopped();
		if (stopped !== undefined) throw stopped;
		if (writes.length === 0) {
			// An empty commit takes no seq; a throwing `adopt` stops the store as for any commit.
			try {
				fence.adopt(this.#lastSeq, [], 0);
			} catch (error) {
				throw this.#store.fail(error);
			}
			return this.#lastSeq;
		}
		const seq = this.#lastSeq + 1;
		// Past the safe range seqs stop counting exactly (a later one would repeat): the store cannot number further.
		if (seq > Number.MAX_SAFE_INTEGER)
			throw this.#store.fail(new Error("store: no seq past Number.MAX_SAFE_INTEGER"));
		let thrown: unknown = NONE;
		let done: { readonly step: Step; readonly nextId: number };
		try {
			done = await this.#db.transaction(async (executor) => {
				try {
					return await this.#writer.single(executor, seq, writes);
				} catch (error) {
					thrown = error;
					throw error;
				}
			});
		} catch (error) {
			// The facade rolled back and rejects with the step's own error: a refusal, the store goes on (D4).
			if (error === thrown) throw error;
			throw this.#store.fail(error);
		}
		// `COMMIT` returned: the commit is durable, and memory follows.
		const { step, nextId } = done;
		this.follow(seq, nextId, step.tables);
		this.#announcer.announce();
		// Anything that throws from here (a metrics adapter, the adoption) leaves the commit durable and unadopted: an
		// unknown outcome that stops the store.
		try {
			const metrics = chordMetrics(context.telemetry.metrics);
			metrics.counter("chord.store.commits").add(1);
			metrics.counter("chord.store.statements").add(step.statements);
			fence.adopt(seq, step.created, step.rows);
		} catch (error) {
			throw this.#store.fail(error);
		}
		return seq;
	}

	/**
	 * A series inside one backend transaction: per commit a step at the next seq, its check (a throw refuses it, unless
	 * one of its statements failed), then its writes; then, after `COMMIT`, memory and the receipts as after a lone step.
	 */
	async series(
		commits: readonly SeriesCommit[],
		receive: (index: number, seq: number, ids: readonly number[]) => void,
		context: Context,
	): Promise<SeriesResult> {
		this.#store.usable();
		// Past the safe range seqs stop counting exactly (a later one would repeat): the store cannot number further. Only
		// a commit with writes takes a seq, as for `commit`.
		let seqs = 0;
		for (const commit of commits) if (commit.writes.length > 0) seqs++;
		if (this.#lastSeq + seqs > Number.MAX_SAFE_INTEGER) {
			throw this.#store.fail(new Error("store: no seq past Number.MAX_SAFE_INTEGER"));
		}
		let thrown: unknown = NONE;
		let refused: { readonly error: unknown } | undefined;
		let done: Written;
		try {
			done = await this.#db.transaction(async (executor) => {
				try {
					return await this.#writer.series(executor, this.#lastSeq, commits, (error) => {
						refused = { error };
					});
				} catch (error) {
					thrown = error;
					throw error;
				}
			});
		} catch (error) {
			// The facade rolled back and rejects with the series' own error: the store goes on (D4).
			if (error === thrown) throw error;
			throw this.#store.fail(error);
		}
		// `COMMIT` returned: the stored commits are durable, and memory follows.
		const { stored, last, written, statements } = done;
		if (last !== undefined) {
			this.follow(last.seq, last.nextId, last.tables);
			this.#announcer.announce();
		}
		// As after a lone step: a throw from here (a metrics adapter, a receipt) stops the store.
		try {
			const metrics = chordMetrics(context.telemetry.metrics);
			metrics.counter("chord.store.commits").add(written);
			metrics.counter("chord.store.statements").add(statements);
			for (const [index, { seq, created }] of stored.entries()) receive(index, seq, created);
		} catch (error) {
			throw this.#store.fail(error);
		}
		return refused === undefined
			? { kind: "stored", stored: stored.length }
			: { kind: "refused", stored: stored.length, refused: refused.error };
	}
}

/** The `released` error of a commit its fence refused at the step's entry: its attempt ended. */
function discarded(): ChordError {
	return new ChordError({ code: "released", reason: "discarded", message: "store: the commit's attempt ended" });
}
