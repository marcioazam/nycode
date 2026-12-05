// The store (slice 6a §2, §3, slice 6b §1): opened over a backend, one commit queue that serializes only the commit
// step (the seal fence's admission check, `BEGIN`, the writes in their order, the outbox commit, `lastSeq` and the
// allocator's value, `COMMIT`, then the owner's adoption), group commit (S18: the commits queued behind a running step
// share the next step's backend transaction), the id allocator, the claims of its tables and documents, reads guarded
// as Durable's `GuardedStorage` guards them, Durable's Storage semantics for a refused step (D4), and the stop after an
// unknown outcome.

import { awaitWithContext, type Context } from "../context/index.ts";
import { ChordError } from "../data/index.ts";
import { invalid } from "../data/internal.ts";
import type { SqliteDatabase, SqliteExecutor } from "../sqlite/index.ts";
import type { Batch } from "../state/internal.ts";
import type { ArchivePart } from "./archive/archive.ts";
import { StoreExport } from "./archive/export.ts";
import type { Backend } from "./backend.ts";
import { Caches } from "./cache-commits/caches.ts";
import { readCatalog, type TableRecord } from "./catalog.ts";
import { CommitAnnouncer } from "./commit-step/commit-announcer.ts";
import { CommitWriter, type SeriesCommit } from "./commit-step/commit-writes.ts";
import type { StagedWrite } from "./commit-step/step.ts";
import { CommitSteps } from "./commit-step/steps.ts";
import { IdAllocator } from "./commits/allocator.ts";
import { Outbox } from "./commits/outbox.ts";
import { Claims } from "./owners/claims.ts";
import { Reads } from "./reads/reads.ts";
import { applyStoreSchema, type MetaRow, TABLES } from "./schema.ts";

export type { SeriesCommit };

/** A store as apps hold it: opened by `openStore`, owned and closed by the app. */
export interface Store {
	/** The seq of the store's last commit (0 for a new store). */
	readonly lastSeq: number;
	/** The outbox the sync layer reads; `undefined` without one. */
	readonly outbox: Outbox | undefined;
	/**
	 * Turns the outbox on (it records every commit after the current `lastSeq`) or off (its recorded commits dropped),
	 * persisted as `openStore`'s `outbox` option is. Runs in the commit queue, so a commit is recorded whole or not at
	 * all: those queued before it as the outbox was, those after as it is now. Asking for the current setting changes
	 * nothing. Stop whatever reads the outbox before turning it off: its next read finds the commits gone.
	 */
	setOutbox(on: boolean, context: Context): Promise<void>;
	/**
	 * Calls `listener` with the new `lastSeq` after commits are durable and adopted (a commit, a group, a series, an
	 * applied batch): in a microtask of its own, never inside a commit, once for however many commits it covers. A
	 * listener that throws is removed and its error handed to `onError`, never to the commit. Commits a listener makes
	 * are announced like any other. Returns its removal.
	 */
	onCommitted(listener: (lastSeq: number) => void, onError: (error: unknown) => void): () => void;
	/**
	 * The store's state after its `lastSeq` as archive parts (slice 6a §13), holding the commit queue from the first
	 * `next()` until the iteration ends, throws, is closed or `context` aborts.
	 */
	export(context: Context): AsyncIterableIterator<ArchivePart>;
	/**
	 * Closes the store: waits for a running commit step (a group's, its commits' solo runs included), rejects queued
	 * commits and reads `released`, closes the backend. Idempotent, also after `storage_failed`; `context` ends only
	 * this caller's wait (the close goes on).
	 */
	close(context: Context): Promise<void>;
}

/** What `openStore` takes besides the backend. */
export type StoreOptions = {
	/** Turns the outbox on (`true`) or off (`false`); omitted, the persisted setting stays (a new store: off). */
	readonly outbox?: boolean;
};

/**
 * Opens a store over `backend`: the store's schema migrations, the UTF-8 check, the metadata read once, the outbox
 * switched when asked. A failure closes the backend and rejects (rule 12).
 */
export async function openStore(backend: Backend, context: Context, options: StoreOptions = {}): Promise<ChordStore> {
	const { db } = backend;
	try {
		context.abortSignal?.throwIfAborted();
		const meta = await switchOutboxAtOpen(db, await applyStoreSchema(db), options.outbox);
		return new ChordStore(db, meta, await readCatalog(db));
	} catch (error) {
		try {
			await db.close();
		} catch {
			// The open's own failure is the one to report.
		}
		throw error;
	}
}

/**
 * At open, before the store exists: turns the outbox on (from the current `lastSeq`) or off (its commits dropped) when
 * `outbox` asks for the other. An open store switches with `setOutbox`.
 */
async function switchOutboxAtOpen(db: SqliteDatabase, meta: MetaRow, outbox: boolean | undefined): Promise<MetaRow> {
	if (outbox === undefined || outbox === (meta.outbox === 1)) return meta;
	const floor = outbox ? meta.last_seq : 0;
	await db.transaction((executor) => writeOutboxSetting(executor, outbox, floor));
	return { ...meta, outbox: outbox ? 1 : 0, outbox_floor: floor };
}

/** The outbox setting as the metadata keeps it: on from `floor`, or off with its recorded commits dropped. */
async function writeOutboxSetting(executor: SqliteExecutor, on: boolean, floor: number): Promise<void> {
	await executor.run(`UPDATE ${TABLES.meta} SET outbox = ?, outbox_floor = ? WHERE singleton = 1`, on ? 1 : 0, floor);
	if (!on) await executor.run(`DELETE FROM ${TABLES.outbox}`);
}

/** The seal fence's two checks of a commit (§1.3), as the commit step calls them. */
export type CommitFence = {
	/** At the step's entry: `false` rejects the commit `released` and writes nothing. */
	admit(): boolean;
	/**
	 * After `COMMIT`: adopts the commit, `ids` being its created documents' ids in the order of their writes, `rows` the
	 * table rows its writes changed.
	 */
	adopt(seq: number, ids: readonly number[], rows: number): void;
};

/** What a series stored: how many of its commits (`stored`: all of them), and, when one was refused (`refused`), why. */
export type SeriesResult =
	| { readonly kind: "stored"; readonly stored: number }
	| { readonly kind: "refused"; readonly stored: number; readonly refused: unknown };

/** What the open host gives the store: its `storage_failed` listener and its batch, in which adapters publish (§1.3). */
export type Attachment = {
	readonly failed: (error: unknown) => void;
	readonly batch: Batch;
};

/** A commit waiting in the commit queue for its group's turn: what `commit` was given, and its caller's promise. */
export type QueuedCommit = {
	readonly writes: readonly StagedWrite[];
	readonly fence: CommitFence;
	readonly context: Context;
	readonly resolve: (seq: number) => void;
	readonly reject: (error: unknown) => void;
};

/** Where a replayed batch leaves the store: its last commit's seq and allocator value, the tables it changed. */
export type Replayed = {
	readonly lastSeq: number;
	readonly nextId: number;
	readonly tables: ReadonlyMap<string, TableRecord>;
};

/**
 * Work queued in the commit queue by `ChordStore.inLine`: what it resolves with, and whether it is still the last thing
 * queued (work asked now would come at the same point of the queue: no commit, export or other work is between).
 */
export type QueuedWork<T> = { readonly done: Promise<T>; readonly last: boolean };

/** Where a store stands: open, stopped by a backend error, or closed. */
type StoreState =
	| { readonly kind: "open" }
	| { readonly kind: "failed"; readonly error: unknown }
	| { readonly kind: "closed" };

const NOTHING = (): void => {};

/** The step's own error, until its callback throws one: a distinct value no thrown error can be. */
const NONE: unique symbol = Symbol("none");

/** The store behind `Store`, with what Chord's layers use: commits, guarded reads, the host's failure listener. */
export class ChordStore implements Store {
	readonly #db: SqliteDatabase;
	readonly #ids: IdAllocator;
	/** Writes the commits' statements inside a backend transaction (`commit-step/commit-writes.ts`). */
	readonly #writer: CommitWriter;
	/** The commit steps' execution and the memory that follows each `COMMIT` (`commit-step/steps.ts`). */
	readonly #steps: CommitSteps;
	/** The claims of its tables and documents (slice 6b). */
	readonly claims = new Claims();
	/** Its reads by table and its column-set bindings (slice 14). */
	readonly reads = new Reads();
	/** The caches its commit steps keep current, by table (ERNDL-1354). */
	readonly caches = new Caches();
	#outbox: Outbox | undefined;
	#state: StoreState = { kind: "open" };
	/**
	 * The backend error that stopped the store, also when it happened while the store was closing (the state stays
	 * `closed` then): an admitted commit still running after it is refused.
	 */
	#failure: { readonly error: unknown } | undefined;
	/** Set once a batch's recorded count did not reproduce (S17): no batch applies any more. */
	#diverged = false;
	/** The commit queue's tail: each step starts after the one before it settled. */
	#tail: Promise<void> = Promise.resolve();
	/** The group the next commit joins: queued last, its turn not yet come; `undefined` once anything queued after it. */
	#open: QueuedCommit[] | undefined;
	/** The work `inLine` queued last, until anything is queued after it (one field write per enqueue). */
	#lastWork: QueuedWork<unknown> | undefined;
	/** Reads and maintenance writes underway, which `close` waits for. */
	#underway = 0;
	/** Resolves `close`'s wait once no read is underway. */
	#drained: (() => void) | undefined;
	/** The open host's listener for `storage_failed` (told once) and batch; one host per store (rule 7). */
	#attachment: Attachment | undefined;
	#closing: Promise<void> | undefined;
	/** The versions migrations of tables announced (`announceTable`), by SQL name, until their last commit. */
	readonly #announced = new Map<string, number>();
	/** The recorded tables, by SQL name; changed only after a step's `COMMIT`. */
	readonly #catalog: Map<string, TableRecord>;
	/** The ends of the exports holding the queue or waiting for it, which closing the store calls. */
	readonly #held = new Set<() => void>();
	/** The `onCommitted` listeners and their announcement (one per microtask, with the last `lastSeq`). */
	readonly #announcer = new CommitAnnouncer(() => this.#steps.lastSeq);

	constructor(db: SqliteDatabase, meta: MetaRow, catalog: Map<string, TableRecord>) {
		this.#db = db;
		this.#catalog = catalog;
		this.#ids = new IdAllocator(meta.next_id);
		this.#outbox = meta.outbox === 1 ? new Outbox(this, meta.outbox_floor) : undefined;
		this.#writer = new CommitWriter(this.#ids, catalog, this.caches, () => this.#outbox !== undefined);
		this.#steps = new CommitSteps(
			db,
			this.#writer,
			catalog,
			this.#announcer,
			{ lastSeq: meta.last_seq, nextId: meta.next_id },
			{
				usable: () => this.assertUsable(),
				fail: (error) => this.#fail(error),
				stopped: () => (this.#failure === undefined ? undefined : storageFailed(this.#failure.error)),
			},
		);
	}

	get lastSeq(): number {
		return this.#steps.lastSeq;
	}

	get outbox(): Outbox | undefined {
		return this.#outbox;
	}

	setOutbox(on: boolean, context: Context): Promise<void> {
		try {
			this.assertUsable();
		} catch (error) {
			return Promise.reject(error);
		}
		// Nothing joins a group queued before the switch: its commits are recorded as the outbox was.
		this.#queued(undefined);
		// A switch whose caller gave up before its turn does not run, and the caller waits for the turn's outcome: an
		// early rejection while the switch still ran told an aborted caller nothing changed, while turning the outbox
		// off dropped what it recorded.
		const turn = this.#tail.then(() => {
			context.abortSignal?.throwIfAborted();
			return this.#switchOutbox(on);
		});
		this.#tail = turn.then(NOTHING, NOTHING);
		return turn;
	}

	/** The switch's turn in the commit queue: the setting written, and the outbox in memory with it. */
	async #switchOutbox(on: boolean): Promise<void> {
		this.assertUsable();
		if (on === (this.#outbox !== undefined)) return;
		const floor = on ? this.#steps.lastSeq : 0;
		try {
			await this.#db.transaction(async (executor) => {
				await writeOutboxSetting(executor, on, floor);
				// Inside the transaction: a trim's transaction (outside the commit queue; the backend runs one at a
				// time) sees the switch whole, or not at all. A failed switch fails the store.
				this.#outbox = on ? new Outbox(this, floor) : undefined;
			});
		} catch (error) {
			throw this.#fail(error);
		}
	}

	onCommitted(listener: (lastSeq: number) => void, onError: (error: unknown) => void): () => void {
		return this.#announcer.add(listener, onError);
	}

	/** The allocator's value as the last commit persisted it. */
	get nextId(): number {
		return this.#steps.nextId;
	}

	/** The id allocator: `mint` takes the next id, `raise` makes room above an explicit one (D3). */
	get ids(): IdAllocator {
		return this.#ids;
	}

	/** Takes the next id from the allocator (Durable's `mintId`); refused once the store stopped or closed. */
	mintId(): number {
		this.assertUsable();
		return this.#ids.mint();
	}

	/** The open host's batch, in which an adapter publishes its commits; `undefined` without a host. */
	get batch(): Batch | undefined {
		return this.#attachment?.batch;
	}

	/** Every recorded table, by SQL name, as of the last commit. */
	get tables(): ReadonlyMap<string, TableRecord> {
		return this.#catalog;
	}

	export(context: Context): AsyncIterableIterator<ArchivePart> {
		this.assertUsable();
		return new StoreExport(this, context);
	}

	/**
	 * Takes the commit queue (an export): resolves once every earlier commit settled, with the release that lets the
	 * later ones run (idempotent). Closing the store calls `end` (from the call on, also while waiting, and at once for a
	 * store closed before the call took the queue), which must release.
	 */
	take(end: () => void): Promise<() => void> {
		const held = Promise.withResolvers<void>();
		const release = (): void => {
			this.#held.delete(end);
			held.resolve();
		};
		this.#held.add(end);
		this.#queued(undefined);
		const taken = this.#tail.then(() => {
			// A store closed meanwhile (also before the export's first `next()`) holds nothing: the export ends.
			if (this.#state.kind === "closed") {
				release();
				end();
			}
			return release;
		});
		this.#tail = taken.then(() => held.promise);
		return taken;
	}

	/**
	 * Resolves once every commit queued before the call settled (stored and adopted, or rejected), also on a stopped or
	 * closed store; commits queued later are not waited for. For a caller that has ended a source of commits and must
	 * not go on while one it queued can still be adopted (the workers component, at a worker's exit).
	 */
	settled(): Promise<void> {
		// Every turn of the queue ends its own failures: the tail never rejects.
		return this.#tail;
	}

	/** The recorded table `name` (its SQL name), as of the last commit. */
	table(name: string): TableRecord | undefined {
		return this.#catalog.get(name);
	}

	/**
	 * The version table `name` is at or is being migrated to: the recorded one, or a higher one a migration announced
	 * before its first commit (`announceTable`), so an old handle is refused before its SQL could queue behind the
	 * migration's DDL (fix round 1, Sol 8).
	 */
	tableVersion(name: string): number | undefined {
		const recorded = this.#catalog.get(name)?.version;
		const announced = this.#announced.get(name);
		return announced === undefined || (recorded !== undefined && recorded >= announced) ? recorded : announced;
	}

	/** Announces a migration of table `name` to `version` until the returned withdrawal (after its last commit). */
	announceTable(name: string, version: number): () => void {
		this.#announced.set(name, version);
		return () => {
			if (this.#announced.get(name) === version) this.#announced.delete(name);
		};
	}

	/** Attaches the open host; a store attached to an open host is refused (rule 7). */
	attach(attachment: Attachment): void {
		if (this.#attachment !== undefined) {
			throw new ChordError({ code: "invalid", reason: "args", message: "store: already attached to an open host" });
		}
		this.#attachment = attachment;
	}

	/** The host closed: the store may serve another one. */
	detach(): void {
		this.#attachment = undefined;
	}

	/**
	 * Commits `writes` as one seq when the commit queue reaches it: `fence.admit()` at the entry of its step (its
	 * group's), the writes in their order (step checks, retirements, creations, the rest), the outbox commit, `lastSeq`
	 * and the allocator's value, `COMMIT`, then `fence.adopt` before the next step starts. Resolves with the seq. A refused
	 * admission rejects `released`. A step the backend rolled back after the step's own code threw (a refusal, D4)
	 * rejects with that error unchanged and the store goes on; any other failure (`BEGIN`, `COMMIT`, `ROLLBACK`, a
	 * throwing `adopt` or metrics adapter) is an unknown outcome that stops the store (`storage_failed`). `context`
	 * counts the step (no abort once queued).
	 *
	 * Group commit: the commits queued while a step runs form one group, which the next turn admits and writes in one
	 * backend transaction (each commit its own seq, outbox commit and adoption, in queue order; the metadata once), so a
	 * busy store costs a transaction per group, not per commit. If one of them refuses, the group rolls back and its
	 * commits run again one by one as above: the refusal stays its own commit's.
	 */
	commit(writes: readonly StagedWrite[], fence: CommitFence, context: Context): Promise<number> {
		try {
			this.assertUsable();
		} catch (error) {
			return Promise.reject(error);
		}
		const { promise, resolve, reject } = Promise.withResolvers<number>();
		const queued: QueuedCommit = { writes, fence, context, resolve, reject };
		// An empty commit takes no transaction: it neither joins nor opens a group.
		if (writes.length > 0 && this.#open !== undefined) {
			this.#open.push(queued);
			return promise;
		}
		const group = [queued];
		// What a turn throws past its own handling (a host's `failed` listener throwing in `#fail`) rejects its commits,
		// as it rejected a lone step; rejecting a settled one does nothing. The queue goes on either way.
		this.#tail = this.#tail
			.then(() => this.#group(group))
			.catch((error: unknown) => {
				for (const each of group) each.reject(error);
			});
		this.#queued(undefined);
		this.#open = writes.length > 0 ? group : undefined;
		return promise;
	}

	/**
	 * Commits `commits` in one backend transaction when the commit queue reaches them, one seq each, in order: each
	 * commit's `check`, which writes nothing, then its writes as `commit` writes them, with its own outbox commit and the
	 * metadata (a commit without writes takes no seq: it stands at the one before). A `check` that throws refuses its
	 * commit: the series stops there and the transaction commits the ones before it. A check whose backend statement
	 * failed, and a throw of a commit's writes, roll the whole series back and reject with that error, the store going
	 * on (D4); any other failure is an unknown outcome that stops the store, as for `commit`. After `COMMIT`,
	 * `receive(index, seq, ids)` is called per stored commit, in order, before the next step starts (`ids`: its created
	 * documents). Resolves with what it stored.
	 */
	commitSeries(
		commits: readonly SeriesCommit[],
		receive: (index: number, seq: number, ids: readonly number[]) => void,
		context: Context,
	): Promise<SeriesResult> {
		try {
			this.assertUsable();
		} catch (error) {
			return Promise.reject(error);
		}
		this.#queued(undefined);
		const series = this.#tail.then(() => this.#steps.series(commits, receive, context));
		this.#tail = series.then(NOTHING, NOTHING);
		return series;
	}

	/**
	 * Runs `read` on the backend under the guard (rule 11, Durable's `GuardedStorage`): refused once the store stopped
	 * or closed; a backend error fails the store unless `context` was aborted (then `aborted`); a read settling after
	 * the store stopped rejects `unavailable/storage_failed`. `read` returns data and never throws for a request: an
	 * adapter checks a request from what it returned, after the guard (slice 6b §1.4).
	 */
	read<T>(read: (executor: SqliteExecutor) => Promise<T>, context: Context): Promise<T> {
		return this.#guarded(() => read(this.#db), context);
	}

	/**
	 * Runs `work` in the commit queue, between commits: after every commit queued before it was adopted, before any
	 * queued after it starts (nothing joins a group queued before it). A list's `more`, whose rows must be those its
	 * window's adopted ones extend. What it throws rejects it; the queue goes on. It waits as a commit does: behind an
	 * export holding the queue too. The queued work says while it is the last thing queued (a list's load takes the
	 * requests asked until then, design §11).
	 */
	inLine<T>(work: () => Promise<T>): QueuedWork<T> {
		const done = this.#tail.then(work);
		this.#tail = done.then(NOTHING, NOTHING);
		const store = this;
		const queued: QueuedWork<T> = {
			done,
			get last() {
				return store.#lastWork === queued;
			},
		};
		// A commit queued after it must not run before it by joining a group queued before it.
		this.#queued(queued);
		return queued;
	}

	/**
	 * Something is queued now: nothing joins the commit group or the work in line queued before it (one field write each,
	 * at every enqueue: a commit opening a group, a series, an export, a replay, an outbox switch, a turn in line);
	 * `last`: the work in line it is, else `undefined`.
	 */
	#queued(last: QueuedWork<unknown> | undefined): void {
		this.#open = undefined;
		this.#lastWork = last;
	}

	/**
	 * `read` for several queries that must see one state (S4, a document from its record and revisions): one backend
	 * transaction, guarded as `read`.
	 */
	readTransaction<T>(read: (executor: SqliteExecutor) => Promise<T>, context: Context): Promise<T> {
		return this.#guarded(() => this.#db.transaction(read), context);
	}

	async #guarded<T>(run: () => Promise<T>, context: Context): Promise<T> {
		this.assertUsable();
		this.#underway++;
		let result: T;
		try {
			// A read throwing before its first await is the backend's too: inside the `try`.
			result = await run();
		} catch (error) {
			const signal = context.abortSignal;
			// Latched before the closed check: a backend failure while closing still refuses later admitted commits.
			if (!signal?.aborted) this.#failure ??= { error };
			this.assertUsable();
			if (signal?.aborted)
				throw new ChordError({ code: "aborted", message: "store: read aborted" }, { cause: signal.reason });
			throw this.#fail(error);
		} finally {
			this.#settle();
		}
		this.assertUsable();
		return result;
	}

	/** One read or maintenance write settled: `close` goes on once none is underway. */
	#settle(): void {
		if (--this.#underway === 0) this.#drained?.();
	}

	/**
	 * Runs `write` on the backend outside the commit queue (the outbox's `trim`, an owner's rewrite of its own rows'
	 * layout), in a backend transaction, guarded as a read without a context: any error stops the store. It takes no seq
	 * and writes no outbox commit.
	 */
	async maintain(write: (executor: SqliteExecutor) => Promise<void>): Promise<void> {
		this.assertUsable();
		this.#underway++;
		try {
			await this.#db.transaction(write);
		} catch (error) {
			// Latched before the closed check, as for a read.
			this.#failure ??= { error };
			this.assertUsable();
			throw this.#fail(error);
		} finally {
			this.#settle();
		}
	}

	close(context: Context): Promise<void> {
		this.#closing ??= this.#close();
		return awaitWithContext(this.#closing, context);
	}

	async #close(): Promise<void> {
		this.#state = { kind: "closed" };
		for (const end of [...this.#held]) end();
		await this.#tail;
		if (this.#underway > 0) {
			await new Promise<void>((resolve) => {
				this.#drained = resolve;
			});
		}
		await this.#db.close();
	}

	/** A group's turn (it takes no more commits from here): the steps' machinery runs it (`commit-step/steps.ts`). */
	async #group(group: readonly QueuedCommit[]): Promise<void> {
		if (this.#open === group) this.#open = undefined;
		await this.#steps.group(group);
	}

	/**
	 * Batch apply's turn (slice 6b §1.6, S5): refused (`invalid/args`) while an owner holds a claim (its memory would
	 * go stale) and once the store diverged; otherwise `apply` runs in the commit queue, in one backend transaction, and
	 * returns the position its last commit leaves (`lastSeq`, the allocator's value) and the tables it changed, which
	 * memory takes after `COMMIT`. `apply`'s own error rolls back and rejects as a refusal (a `Diverged` one marks the
	 * store diverged); any other failure stops the store.
	 */
	replay(
		apply: (executor: SqliteExecutor, catalog: ReadonlyMap<string, TableRecord>) => Promise<Replayed>,
		isDivergence: (error: unknown) => boolean,
	): Promise<void> {
		try {
			this.#assertReplayable();
		} catch (error) {
			return Promise.reject(error);
		}
		this.#queued(undefined);
		const turn = this.#tail.then(() => this.#replay(apply, isDivergence));
		this.#tail = turn.then(NOTHING, NOTHING);
		return turn;
	}

	/** At its call and again at its turn: a claim or a divergence may come between the two. */
	#assertReplayable(): void {
		this.assertUsable();
		if (this.#diverged) throw invalid("args", "store: diverged; a batch can no longer apply");
		if (this.claims.held) throw invalid("args", "store: an owner holds claims; a batch would stale its memory");
	}

	async #replay(
		apply: (executor: SqliteExecutor, catalog: ReadonlyMap<string, TableRecord>) => Promise<Replayed>,
		isDivergence: (error: unknown) => boolean,
	): Promise<void> {
		this.#assertReplayable();
		// While it applies, no owner may claim (and read) what it is changing.
		const unlock = this.claims.lock();
		try {
			await this.#applyReplay(apply, isDivergence);
		} finally {
			unlock();
		}
	}

	async #applyReplay(
		apply: (executor: SqliteExecutor, catalog: ReadonlyMap<string, TableRecord>) => Promise<Replayed>,
		isDivergence: (error: unknown) => boolean,
	): Promise<void> {
		let thrown: unknown = NONE;
		let replayed: Replayed;
		try {
			replayed = await this.#db.transaction(async (executor) => {
				try {
					return await apply(executor, this.#catalog);
				} catch (error) {
					thrown = error;
					throw error;
				}
			});
		} catch (error) {
			if (error !== thrown) throw this.#fail(error);
			if (isDivergence(error)) this.#diverged = true;
			throw error;
		}
		this.#steps.follow(replayed.lastSeq, replayed.nextId, replayed.tables);
		this.#ids.raise(replayed.nextId - 1);
		this.#announcer.announce();
	}

	/** Whether the store has an outbox, which a replayed batch writes too. */
	get recordsOutbox(): boolean {
		return this.#outbox !== undefined;
	}

	/** Throws `unavailable/storage_failed` once the store stopped, `released` once it closed. */
	assertUsable(): void {
		const state = this.#state;
		if (state.kind === "failed") throw storageFailed(state.error);
		if (state.kind === "closed")
			throw new ChordError({ code: "released", reason: "closed", message: "store: closed" });
	}

	/**
	 * Stops the store after `error` (once; its host is told once), latching it also when the store is closing; returns
	 * the error the caller rejects with.
	 */
	#fail(error: unknown): ChordError {
		this.#failure ??= { error };
		if (this.#state.kind === "open") {
			this.#state = { kind: "failed", error };
			this.#attachment?.failed(error);
		}
		return storageFailed(error);
	}
}

/** The `unavailable/storage_failed` error of a stopped store, its backend error as the cause. */
function storageFailed(error: unknown): ChordError {
	return new ChordError(
		{ code: "unavailable", reason: "storage_failed", message: "store: storage failed" },
		{ cause: error },
	);
}
