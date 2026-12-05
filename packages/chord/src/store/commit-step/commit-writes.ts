// The writes of the commit step inside its backend transaction (slice 6a §3, slice 6b §1.3, S18): a lone commit, a group
// of commits and a series, each commit on a step of its own at the next seq, its staged writes in their phases, the
// catalog, the outbox commit and, once per transaction, the metadata. What memory takes after `COMMIT` (`lastSeq`, the
// allocator's value, the catalog) is the store's: these functions only describe it in what they return.

import type { SqliteExecutor } from "../../sqlite/index.ts";
import type { Caches } from "../cache-commits/caches.ts";
import { type TableRecord, writeCatalog } from "../catalog.ts";
import type { IdAllocator } from "../commits/allocator.ts";
import { OUTBOX_FORMAT } from "../commits/outbox.ts";
import type { StoreWrite } from "../commits/writes.ts";
import { TABLES } from "../schema.ts";
import { type StagedWrite, Step, type WriteOrder } from "./step.ts";

/**
 * One commit of a series (`ChordStore.commitSeries`): its own checks, which write nothing, and its writes. The checks
 * read through the commit's step, which sees what the series' earlier commits wrote.
 */
export type SeriesCommit = {
	/** Throws to refuse the commit: the series stops before it, the commits before it stand. */
	check(step: Step): Promise<void>;
	readonly writes: readonly StagedWrite[];
};

/**
 * The commits of one backend transaction (a series or a group) as it leaves them: each stored commit's seq and created
 * documents; once a commit wrote, the last seq, the allocator's value after it and the table records they changed; the
 * commits that wrote and the statements run.
 */
export type Written = {
	readonly stored: readonly { readonly seq: number; readonly created: readonly number[] }[];
	readonly last:
		| { readonly seq: number; readonly nextId: number; readonly tables: ReadonlyMap<string, TableRecord> }
		| undefined;
	readonly written: number;
	readonly statements: number;
};

/** A group as its transaction leaves it: each commit's step and the allocator's value after it, in order; the whole. */
export type GroupWritten = {
	readonly steps: readonly { readonly step: Step; readonly nextId: number }[];
	readonly written: Written;
};

/**
 * The commits of one backend transaction (a series or a group) while it runs: the seq before it, each stored commit's
 * seq and created documents, the last step that wrote, the allocator's value after it, the table records they changed (a
 * copy of the catalog, made once one changed) and the statements run.
 */
type Progress = {
	readonly lastSeq: number;
	readonly stored: { readonly seq: number; readonly created: readonly number[] }[];
	last: Step | undefined;
	nextId: number;
	changed: Map<string, TableRecord> | undefined;
	statements: number;
};

const ORDER: readonly WriteOrder[] = ["check", "retire", "create", "write"];

/**
 * Writes commits on a backend transaction for the store that owns it: its id allocator and catalog (read as they stand
 * when a transaction runs) and whether its commits are also recorded in the outbox. The caller gives the seq the store
 * stood at when the transaction began: the commit queue lets nothing change it meanwhile.
 */
export class CommitWriter {
	readonly #ids: IdAllocator;
	readonly #catalog: ReadonlyMap<string, TableRecord>;
	readonly #caches: Caches;
	readonly #hasOutbox: () => boolean;

	constructor(ids: IdAllocator, catalog: ReadonlyMap<string, TableRecord>, caches: Caches, hasOutbox: () => boolean) {
		this.#ids = ids;
		this.#catalog = catalog;
		this.#caches = caches;
		this.#hasOutbox = hasOutbox;
	}

	/** One commit on a step at `seq`, with the metadata; resolves with the step and the allocator's value after it. */
	async single(
		executor: SqliteExecutor,
		seq: number,
		writes: readonly StagedWrite[],
	): Promise<{ readonly step: Step; readonly nextId: number }> {
		const step = new Step(executor, seq, this.#ids, this.#catalog, this.#caches);
		const nextId = await this.#staged(step, writes);
		await writeMeta(step, nextId);
		return { step, nextId };
	}

	/** The admitted commits' writes, each on its own step, then the metadata once. */
	async group(
		executor: SqliteExecutor,
		lastSeq: number,
		admitted: readonly { readonly writes: readonly StagedWrite[] }[],
	): Promise<GroupWritten> {
		const progress = this.#begin(lastSeq);
		const steps: { step: Step; nextId: number }[] = [];
		for (const { writes } of admitted) {
			// A grouped commit has writes: `ChordStore.commit` never groups an empty one.
			const step = (await this.#commit(writes, executor, progress))!;
			steps.push({ step, nextId: progress.nextId });
		}
		return { steps, written: await this.#end(progress) };
	}

	/**
	 * The commits of a series, until one is refused (`refuse`): each commit's check, then its writes; the metadata once,
	 * at the end.
	 */
	async series(
		executor: SqliteExecutor,
		lastSeq: number,
		commits: readonly SeriesCommit[],
		refuse: (error: unknown) => void,
	): Promise<Written> {
		const calls = { failed: false };
		const watched = watchCalls(executor, calls);
		const progress = this.#begin(lastSeq);
		for (const commit of commits) {
			const refusal = await this.#check(commit, watched, calls, progress);
			if (refusal !== undefined) {
				refuse(refusal.error);
				break;
			}
			await this.#commit(commit.writes, executor, progress);
		}
		return this.#end(progress);
	}

	#begin(lastSeq: number): Progress {
		return { lastSeq, stored: [], last: undefined, nextId: this.#ids.value, changed: undefined, statements: 0 };
	}

	/**
	 * Runs `commit`'s check on a step at the series' next seq whose backend calls are watched; resolves with its refusal,
	 * if it refused. A check one of whose backend calls failed throws instead: a failure, not a refusal.
	 */
	async #check(
		commit: SeriesCommit,
		watched: SqliteExecutor,
		calls: { failed: boolean },
		progress: Progress,
	): Promise<{ readonly error: unknown } | undefined> {
		const step = new Step(watched, nextSeq(progress), this.#ids, progress.changed ?? this.#catalog, this.#caches);
		calls.failed = false;
		try {
			await commit.check(step);
			return undefined;
		} catch (error) {
			if (calls.failed) throw error;
			return { error };
		} finally {
			progress.statements += step.statements;
		}
	}

	/**
	 * Writes a commit's `writes` on its own step at the transaction's next seq (`#staged`), unwatched, and keeps the
	 * table records it changed in a copy of the catalog, made only once one changed; resolves with the step. A commit
	 * without writes takes no seq and no step.
	 */
	async #commit(
		writes: readonly StagedWrite[],
		executor: SqliteExecutor,
		progress: Progress,
	): Promise<Step | undefined> {
		const seq = nextSeq(progress);
		if (writes.length === 0) {
			progress.stored.push({ seq: seq - 1, created: [] });
			return undefined;
		}
		const step = new Step(executor, seq, this.#ids, progress.changed ?? this.#catalog, this.#caches);
		progress.nextId = await this.#staged(step, writes);
		progress.statements += step.statements;
		if (step.tables.size > 0) {
			progress.changed ??= new Map(this.#catalog);
			for (const [name, record] of step.tables) progress.changed.set(name, record);
		}
		progress.last = step;
		progress.stored.push({ seq, created: step.created });
		return step;
	}

	/** Ends a transaction's writes with the metadata once, after its last commit that wrote; returns what memory takes. */
	async #end(progress: Progress): Promise<Written> {
		const { lastSeq, stored, last, nextId, changed, statements } = progress;
		if (last === undefined) return { stored, last: undefined, written: 0, statements };
		await writeMeta(last, nextId);
		return {
			stored,
			last: { seq: last.seq, nextId, tables: changed ?? new Map() },
			written: last.seq - lastSeq,
			statements: statements + 1,
		};
	}

	/**
	 * The step's writes inside its backend transaction: each staged write in its phase, the catalog, the outbox commit.
	 * Returns the allocator's value, taken once, after the writes applied (mints meanwhile only raise it); the metadata
	 * (`writeMeta`) is the caller's.
	 */
	async #staged(step: Step, writes: readonly StagedWrite[]): Promise<number> {
		const recorded: StoreWrite[] | undefined = this.#hasOutbox() ? [] : undefined;
		for (const order of ORDER) {
			for (const write of writes) {
				if (write.order !== order) continue;
				const done = await write.apply(step);
				recorded?.push(...done);
			}
		}
		await writeCatalog(step);
		const nextId = this.#ids.value;
		if (recorded !== undefined) {
			await step.run(
				`INSERT INTO ${TABLES.outbox} (seq, format, next_id, writes) VALUES (?, ?, ?, ?)`,
				step.seq,
				OUTBOX_FORMAT,
				nextId,
				JSON.stringify(recorded),
			);
		}
		return nextId;
	}
}

/** The seq the transaction's next commit takes. */
function nextSeq(progress: Progress): number {
	return (progress.last?.seq ?? progress.lastSeq) + 1;
}

/** Records `step`'s seq as the store's last, and the allocator's value `nextId`. */
function writeMeta(step: Step, nextId: number): Promise<void> {
	return step.run(`UPDATE ${TABLES.meta} SET last_seq = ?, next_id = ? WHERE singleton = 1`, step.seq, nextId);
}

/**
 * `executor`, setting `calls.failed` when one of its calls throws, synchronously or by rejecting, with any value: a
 * check that throws then failed in the backend, not by its own decision.
 */
function watchCalls(executor: SqliteExecutor, calls: { failed: boolean }): SqliteExecutor {
	const watched = async <T>(call: () => Promise<T>): Promise<T> => {
		try {
			return await call();
		} catch (error) {
			calls.failed = true;
			throw error;
		}
	};
	return {
		exec: (sql) => watched(() => executor.exec(sql)),
		run: (sql, ...params) => watched(() => executor.run(sql, ...params)),
		runCounted: (sql, ...params) => watched(() => executor.runCounted(sql, ...params)),
		get: (sql, ...params) => watched(() => executor.get(sql, ...params)),
		all: (sql, ...params) => watched(() => executor.all(sql, ...params)),
	};
}
