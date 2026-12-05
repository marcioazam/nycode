import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withoutAbortSignal } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type {
	ConversationDocFamilyToken,
	ConversationDocToken,
	RewindableConversationDocFamilyToken,
	RewindableConversationDocToken,
	SessionDocFamilyToken,
	SessionDocToken,
	TaskDocFamilyToken,
	TaskDocToken,
} from "../definitions/document-types.ts";
import { type AnyDocToken, checkRecordScope, checkRecordVersion, resolveAddress } from "../definitions/documents.ts";
import { SessionFailed } from "../errors.ts";
import { idFromNumber } from "../ids.ts";
import type {
	CommitObservation,
	CommitObserver,
	CommitOptions,
	CommitPersistence,
	DocumentWatch,
	Observation,
	Observer,
	Session,
	SessionEnd,
	Tx,
} from "../session-types.ts";
import type { Storage, StorageWrite } from "../storage/types.ts";
import { hostTimers, type Timers } from "../timers.ts";
import type {
	ConversationId,
	ConversationRecord,
	DocumentRecord,
	EntryId,
	JsonObject,
	ReportInfo,
	SetTimer,
	TaskId,
} from "../types.ts";
import { DocumentAccess } from "./cache/document-access.ts";
import { DocumentCache } from "./cache/document-cache.ts";
import { EntryReads } from "./cache/entry-reads.ts";
import { HeldChanges } from "./cache/held-changes.ts";
import { guardedClock, guardedPersistWithin, guardedRetention } from "./cache/retention.ts";
import { CachedStorage } from "./cached-storage.ts";
import { ConversationTails, type HeadMarker } from "./conversation-tails.ts";
import { ALL_KEYS, GatedStorage } from "./keys.ts";
import { GuardedStorage } from "./line/guarded-storage.ts";
import { MutationLine } from "./line/mutation-line.ts";
import {
	CommitPublisher,
	LISTENER,
	type ObservedCommit,
	publishInStorageScope,
} from "./publication/commit-publisher.ts";
import { CommitRunner } from "./publication/commit-runner.ts";
import { closeEnds, contained } from "./publication/observer-guards.ts";
import { TaskDocumentIndex } from "./publication/task-documents.ts";
import type { TransactionHost, TransactionScope } from "./transaction/types.ts";
import { Transaction } from "./transaction.ts";
import { Writer } from "./writer.ts";

const NO_KEYS: readonly string[] = [];

const ignore = (): void => {};

/**
 * Open a Session kernel over one storage backend. `now` is the wall clock for task times; default `Date.now`.
 * `setTimer` arms the timers that evict idle documents; default `setTimeout` (see `HarnessOptions.setTimer`). The first
 * error a Storage method throws fails the Session (`SessionFailed`); see `SessionImpl`.
 */
export function createSession(
	storage: Storage,
	options?: {
		readonly now?: () => number;
		readonly documentRetentionMs?: number;
		readonly setTimer?: SetTimer;
		/** Default `withinMs` of a deferred commit (`CommitPersistence`); default 1,000. */
		readonly persistWithinMs?: number;
	},
): Session {
	const retention = options?.documentRetentionMs;
	const within = options?.persistWithinMs;
	return new SessionImpl(
		storage,
		options?.now,
		retention === undefined ? undefined : () => retention,
		options?.setTimer,
		false,
		() => within,
	);
}

/**
 * Session kernel: one mutation line, the loaded document tracker cache, and committed publication.
 *
 * The cache is bounded by use: a document with no watch attached leaves it once it was not read or
 * written for the retention period, and the next access loads it from Storage. Eviction runs as a job on the mutation
 * line, so no transaction ever holds a tracker that leaves.
 *
 * Only committed state is observable. A deferred commit (`CommitPersistence`) is committed in memory first: it is
 * adopted and shown to the Session's own observers, and its changes wait, folded per document and pinned in the cache,
 * for the first commit that reads or writes the document, the document's deadline, a drop of its tracker, or close,
 * which store them.
 *
 * Group commit: the line runs one job at a time, a commit's callback and settlement; a commit with writes then joins
 * the writer's pending batch (logical admission, `Writer`) and the line goes on. The writer stores every commit admitted
 * while no call is in flight in one `commit()` call, off the line, and publishes them one by one, in line order, a
 * macrotask apart: the read caches, adoption, telemetry events, the Session's own observers, and one microtask later
 * `observeCommits()` observers, before every wait the commit resolves and every abort it queues. Host listeners and
 * watch listeners have no order. A deferred commit is published when the commits before it are. A job's every read
 * touches its key (`touch()`); while an unpublished commit writes that key, the job waits for its publication, so no
 * job observes state that is not stored. Outcomes are delivered in line order (`#enqueue()`).
 *
 * Storage failures are final. Every Storage call goes through one guard: the first error a Storage method throws, other
 * than for a cancelled caller, fails the Session, as does a commit it cannot adopt. That call gets the error; every later
 * call and every Storage call still underway gets `SessionFailed`; close listeners run at once with the error, and the
 * Session then closes itself, Storage included, and `closed` settles. Nothing retries: transient errors are the
 * Storage's to retry. Reopening recovers from what was committed.
 */
export class SessionImpl implements Session {
	readonly #storage: GuardedStorage;
	/** Newest entry and head marker per conversation; none for a read-only Session, whose Storage another process writes. */
	readonly #tails: ConversationTails | undefined;
	readonly #entries: EntryReads;
	readonly #clock: () => number;
	readonly #documentRetentionMs: () => number;
	readonly #persistWithinMs: () => number;
	readonly #timers: Timers;
	readonly #closeListeners = new Set<() => void>();
	readonly #host: TransactionHost;
	/** The record cache under the guard, which the writer applies each batch to at its publication. */
	readonly #cached: CachedStorage | undefined;
	readonly #writer: Writer;
	/** The Storage jobs on the line read through: each read waits while its key has an unpublished writer. */
	readonly #gated: GatedStorage;
	readonly #line: MutationLine;
	/** The loaded document trackers, bounded by use. */
	readonly #cache: DocumentCache;
	/** Documents with held changes (`CommitPersistence`). */
	readonly #held: HeldChanges;
	readonly #publisher: CommitPublisher;
	readonly #runner: CommitRunner;
	/** The current documents of each live task this Session created: the commit that ends a task retires them without a scan. */
	readonly #taskDocuments = new TaskDocumentIndex();
	readonly #access: DocumentAccess;
	#closing: Promise<void> | undefined;
	#failure: { readonly error: unknown } | undefined;
	/** Set when close reaches the backend: calls that fail from then on fail because it closes. */
	readonly #failed = Promise.withResolvers<never>();
	readonly #closed = Promise.withResolvers<SessionEnd>();

	get closed(): Promise<SessionEnd> {
		return this.#closed.promise;
	}

	/** Internal: the error that failed the Session, if one did. */
	get failure(): { readonly error: unknown } | undefined {
		return this.#failure;
	}

	/** Internal: rejects with `SessionFailed` the moment the Session fails, before work underway has ended; never resolves. */
	get failed(): Promise<never> {
		return this.#failed.promise;
	}

	constructor(
		storage: Storage,
		now: () => number = Date.now,
		documentRetentionMs: () => number | undefined = () => undefined,
		setTimer?: SetTimer,
		readOnly = false,
		persistWithinMs: () => number | undefined = () => undefined,
	) {
		// Waits race it; none has to.
		this.#failed.promise.catch(() => {});
		// A read-only Session shows a Storage another process writes, so nothing it reads stays current.
		this.#cached = readOnly ? undefined : new CachedStorage(storage);
		this.#storage = new GuardedStorage(this.#cached ?? storage, this);
		this.#gated = new GatedStorage(this.#storage, (key) => this.touch(key));
		this.#writer = new Writer({
			commit: (batches, receive, context) => this.#storage.commit(batches, receive, context),
			stored: (writes) => {
				this.#cached?.published(writes);
				this.#tails?.apply(writes);
			},
			publishing: (publish, context) =>
				publishInStorageScope(this.#storage.publishing, publish, context, (error) =>
					this.report(error, LISTENER, context),
				),
			failure: () => this.#failure,
			fail: (error, at, own) => this.fail(error, undefined, at, own),
			report: (error, context) => this.report(error, LISTENER, context),
		});
		this.#tails = readOnly ? undefined : new ConversationTails();
		this.#entries = new EntryReads(this.#tails, this.#storage, (key) => this.touch(key));
		this.#timers = hostTimers(setTimer, (error) => this.report(error, { kind: "host_error", callback: "setTimer" }));
		this.#clock = guardedClock(now);
		this.#documentRetentionMs = guardedRetention(documentRetentionMs);
		this.#persistWithinMs = guardedPersistWithin(persistWithinMs);
		this.#line = new MutationLine(() => this.#failure);
		this.#cache = new DocumentCache({
			clock: this.#clock,
			retentionMs: this.#documentRetentionMs,
			timers: this.#timers,
			unpublished: (key) => this.#writer.gate(key) !== undefined,
			closing: () => this.#closing !== undefined,
			maintain: (work) => this.#line.maintain(work),
		});
		// Callbacks into the Session call its members when they run, so a Harness's overrides apply.
		this.#publisher = new CommitPublisher((error, info, context) => this.report(error, info, context));
		this.#held = new HeldChanges({
			clock: this.#clock,
			timers: this.#timers,
			writer: this.#writer,
			line: this.#line,
			publisher: this.#publisher,
			cache: this.#cache,
			closing: () => this.#closing !== undefined,
			failed: () => this.#failure !== undefined,
		});
		this.#access = new DocumentAccess({
			line: this.#line,
			cache: this.#cache,
			held: this.#held,
			storage: this.#storage,
			gated: this.#gated,
			touch: (key) => this.touch(key),
			assertHealthy: () => this.#assertHealthy(),
			followCommits: (listener) => this.followCommits(listener),
			subscribeClose: (listener) => this.subscribeClose(listener),
			report: (error) => this.report(error),
			failure: () => this.#failure,
		});
		this.#host = {
			storage: this.#gated,
			touch: (key) => this.touch(key),
			now,
			cached: (id) => this.#cache.cached(id),
			load: (definition, addressId, address, context) => this.#access.load(definition, addressId, address, context),
			install: (document) => this.#cache.install(document),
			evict: (id, recordId) => this.#cache.evict(id, recordId),
			conversationCreated: (tx, record) => this.conversationCreated(tx, record),
			taskDocuments: (taskId) => this.#taskDocuments.documentsOf(taskId),
			latestEntryId: (conversationId, context) => this.latestEntryId(conversationId, context),
			latestHeadMarker: (conversationId, context) => this.latestHeadMarker(conversationId, undefined, context),
		};
		this.#runner = new CommitRunner({
			transactionHost: this.#host,
			writer: this.#writer,
			held: this.#held,
			cache: this.#cache,
			publisher: this.#publisher,
			taskDocuments: this.#taskDocuments,
			readOnly,
			assertHealthy: () => this.#assertHealthy(),
			membershipKeys: (tx) => this.membershipKeys(tx),
		});
	}

	/** The Storage behind the failure guard; every component reads and writes through it. */
	protected get storage(): Storage {
		return this.#storage;
	}

	/**
	 * Internal, on the Session line: the newest entry ID visible from `conversationId`. Known from the Session's own
	 * commits when it owns its Storage, so it costs no Storage read after the first.
	 */
	latestEntryId(conversationId: ConversationId, context: Context): Promise<EntryId | undefined> {
		return this.#entries.latest(conversationId, context);
	}

	/**
	 * Internal: the newest entry ID of `conversationId` as known from the Session's commits right now, without reading;
	 * `undefined` when not known (and always for a read-only Session).
	 */
	knownLatestEntryId(conversationId: ConversationId): EntryId | null | undefined {
		return this.#entries.peek(conversationId);
	}

	/**
	 * Internal, on the Session line: the newest visible head marker of `conversationId` at or before `atOrBefore`, any
	 * when `undefined`; known from the Session's own commits as `latestEntryId()` is.
	 */
	latestHeadMarker(
		conversationId: ConversationId,
		atOrBefore: EntryId | undefined,
		context: Context,
	): Promise<HeadMarker | undefined> {
		return this.#entries.marker(conversationId, atOrBefore, context);
	}

	/**
	 * Internal, on the line: wait, while `key` has an unpublished writer (for `ALL_KEYS`, while anything is unpublished),
	 * until it is published, then check that the Session is healthy; `undefined` when there is nothing to wait for. A
	 * job's every read touches its key first, so it never observes state an earlier job admitted and the writer has not
	 * published.
	 */
	touch(key: string): Promise<void> | undefined {
		const gate = key === ALL_KEYS ? this.#writer.drained() : this.#writer.gate(key);
		if (gate === undefined) return undefined;
		this.#line.markHit();
		return gate.then(() => this.#assertHealthy());
	}

	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context, options?: CommitOptions): Promise<T> {
		return this.commitWith(change, context, undefined, options);
	}

	/**
	 * Internal: fail the Session with `error`, the first wins, and report it once. Admission ends, and close listeners run
	 * now; they read the error from `failure`. The Storage guard calls this; the Harness also calls it for a throw in its
	 * scheduler's own commits. `at` is the line index of the job whose outcome the failure is, by default the job on the
	 * line: later jobs' outcomes become `SessionFailed`.
	 */
	fail(error: unknown, context?: Context, at?: number, own?: readonly number[]): void {
		if (this.#failure !== undefined) return;
		this.#failure = { error };
		// The job that caused it keeps its own outcome; without one, every outcome not delivered yet is `SessionFailed`.
		this.#line.recordFailure(at, own);
		this.#failed.reject(new SessionFailed(error));
		// Seal first, so a report handler that calls back finds the Session failed. Closing runs the close listeners
		// synchronously; a failing backend close is the caller's to see, and here nobody waits.
		this.close(BACKGROUND_CONTEXT).catch(() => {});
		this.report(error, { kind: "storage_failed" }, context);
	}

	/**
	 * Internal commit exposing the concrete transaction and its internal operations, such as the reserved-ID root
	 * bootstrap and task replacement. `scope` sets the default `tx.createTask()` conversation and the task attributed to
	 * appended entries.
	 */
	commitWith<T>(
		change: (tx: Transaction) => T | Promise<T>,
		context: Context,
		scope?: TransactionScope,
		options?: CommitOptions,
	): Promise<T> {
		let withinMs: number | undefined;
		try {
			this.assertUsable();
			withinMs = this.#deferral(options?.persistence);
		} catch (error) {
			return Promise.reject(error);
		}
		return this.#line.enqueue((index) => this.#runner.run(change, context, scope, withinMs, index));
	}

	/**
	 * Internal: `commitWith()` for a commit of the scheduler's own whose outcome goes only to scheduler code. When it
	 * writes nothing and waited at no gate, it is equivalent to having run before every unpublished commit, so its
	 * outcome is delivered at once, ahead of theirs. One that writes is never exempt: its outcome waits for its own
	 * publication and every earlier outcome, so no invocation starts on a reservation that is not durable.
	 */
	commitInternal<T>(change: (tx: Transaction) => T | Promise<T>, context: Context): Promise<T> {
		try {
			this.assertUsable();
		} catch (error) {
			return Promise.reject(error);
		}
		return this.#line.enqueue((index) => this.#runner.run(change, context, undefined, undefined, index), true);
	}

	/**
	 * Internal, on the line: call `end` once the outcome of the job on the line settles, its commit published or never to
	 * be; at once off the line.
	 */
	onJobEnd(end: () => void): void {
		this.#line.onJobEnd(end);
	}

	/** Internal: the Storage jobs on the line read through (`touch()`); off the line, use the plain one. */
	get lineStorage(): Storage {
		return this.#gated;
	}

	/** How long a commit may stay in memory before it is stored; `undefined` when it is immediate. */
	#deferral(persistence: CommitPersistence | undefined): number | undefined {
		if (persistence?.kind !== "deferred") return undefined;
		const ms = persistence.withinMs;
		if (ms === undefined) return this.#persistWithinMs();
		// Public options: checked here, as the types cannot.
		if (typeof ms !== "number" || !(ms >= 0)) {
			throw new TypeError("CommitPersistence.withinMs must be a number of milliseconds, 0 or more");
		}
		return ms;
	}

	/** Internal: whether `tx` is the transaction of one of this Session's commits. */
	ownsTransaction(tx: Tx): tx is Transaction {
		return Transaction.ownedBy(tx, this.#host);
	}

	/**
	 * Internal: run a read-only job on the mutation line so multi-read derivations observe one committed state. It reads
	 * through `storage`, whose reads wait for the publication of what the line admitted before; its outcome comes after
	 * theirs.
	 */
	readOnLine<T>(job: (storage: Storage) => Promise<T>): Promise<T> {
		try {
			this.assertUsable();
		} catch (error) {
			return Promise.reject(error);
		}
		return this.#line.enqueue(async () => {
			this.#assertHealthy();
			return { value: await job(this.#gated) };
		});
	}

	/**
	 * Internal: a conversation document's current incarnation and value, for a job already running on the line (see
	 * `readOnLine()`). Absent documents are `undefined`.
	 */
	async conversationDocumentOnLine(
		token: ConversationDocToken<JsonObject>,
		conversationId: ConversationId,
		context: Context,
	): Promise<{ readonly record: DocumentRecord; readonly version: number; readonly value: JsonObject } | undefined> {
		const definition = token.definition;
		const resolved = resolveAddress(definition, [conversationId, context]);
		const loaded = await this.#access.load(definition, resolved.id, resolved.address, context);
		if (loaded === undefined) return undefined;
		checkRecordScope(definition, loaded.record);
		checkRecordVersion(definition, loaded.record, loaded.storedVersion);
		return { record: loaded.record, version: loaded.valueVersion, value: loaded.tracker.value };
	}

	snapshot<T extends JsonObject>(token: SessionDocToken<T>, context: Context): Promise<Readonly<T> | undefined>;
	snapshot<T extends JsonObject>(
		token: ConversationDocToken<T>,
		conversationId: ConversationId,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	snapshot<T extends JsonObject>(
		token: TaskDocToken<T>,
		taskId: TaskId,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	snapshot<T extends JsonObject, I extends JsonValue>(
		token: SessionDocFamilyToken<T, I>,
		key: string,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	snapshot<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	snapshot<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	async snapshot(token: AnyDocToken, ...args: readonly unknown[]): Promise<JsonObject | undefined> {
		this.assertUsable();
		const definition = token.definition;
		const resolved = resolveAddress(definition, args);
		const context = args[resolved.nextArgument] as Context;
		const cached = this.#cache.get(resolved.id);
		if (cached?.valueVersion === definition.version) this.#cache.touch(resolved.id);
		const loaded =
			cached?.valueVersion === definition.version
				? cached
				: await this.#access.loadOnLine(definition, resolved, context);
		if (loaded === undefined) return undefined;
		checkRecordScope(definition, loaded.record);
		checkRecordVersion(definition, loaded.record, loaded.storedVersion);
		return loaded.tracker.value;
	}

	watchDoc<T extends JsonObject>(token: SessionDocToken<T>, context: Context): Promise<DocumentWatch<T> | undefined>;
	watchDoc<T extends JsonObject>(
		token: ConversationDocToken<T>,
		conversationId: ConversationId,
		context: Context,
	): Promise<DocumentWatch<T> | undefined>;
	watchDoc<T extends JsonObject>(
		token: TaskDocToken<T>,
		taskId: TaskId,
		context: Context,
	): Promise<DocumentWatch<T> | undefined>;
	watchDoc<T extends JsonObject, I extends JsonValue>(
		token: SessionDocFamilyToken<T, I>,
		key: string,
		context: Context,
	): Promise<DocumentWatch<T> | undefined>;
	watchDoc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		context: Context,
	): Promise<DocumentWatch<T> | undefined>;
	watchDoc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
		context: Context,
	): Promise<DocumentWatch<T> | undefined>;
	watchDoc(token: AnyDocToken, ...args: readonly unknown[]): Promise<DocumentWatch<JsonObject> | undefined> {
		// Not async, so an attachment costs one async frame, the attachment's; a throw here still rejects.
		try {
			this.assertUsable();
			const definition = token.definition;
			const resolved = resolveAddress(definition, args);
			const context = args[resolved.nextArgument] as Context;
			return this.#access.watch(definition, resolved, context);
		} catch (error) {
			return Promise.reject(error);
		}
	}

	observeDoc<T extends JsonObject>(
		token: SessionDocToken<T>,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc<T extends JsonObject>(
		token: ConversationDocToken<T>,
		conversationId: ConversationId,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc<T extends JsonObject>(
		token: TaskDocToken<T>,
		taskId: TaskId,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc<T extends JsonObject, I extends JsonValue>(
		token: SessionDocFamilyToken<T, I>,
		key: string,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
		observer: Observer<Readonly<T>>,
		context: Context,
	): Promise<Observation<Readonly<T>> | undefined>;
	observeDoc(token: AnyDocToken, ...args: readonly unknown[]): Promise<Observation<Readonly<JsonObject>> | undefined> {
		// Not async, as `watchDoc()`; a throw here still rejects.
		try {
			this.assertUsable();
			const definition = token.definition;
			const resolved = resolveAddress(definition, args);
			const observer = args[resolved.nextArgument] as Observer<Readonly<JsonObject>>;
			const context = args[resolved.nextArgument + 1] as Context;
			return this.#access.observe(definition, resolved, observer, context);
		} catch (error) {
			return Promise.reject(error);
		}
	}

	snapshotAsOf<T extends JsonObject>(
		token: RewindableConversationDocToken<T>,
		conversationId: ConversationId,
		at: EntryId,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	snapshotAsOf<T extends JsonObject, I extends JsonValue>(
		token: RewindableConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		at: EntryId,
		context: Context,
	): Promise<Readonly<T> | undefined>;
	async snapshotAsOf(token: AnyDocToken, ...args: readonly unknown[]): Promise<JsonObject | undefined> {
		this.assertUsable();
		const definition = token.definition;
		const resolved = resolveAddress(definition, args);
		if (resolved.address.scope.kind !== "conversation") {
			throw new TypeError("Session.snapshotAsOf() requires a conversation document");
		}
		const conversationId = resolved.address.scope.conversationId;
		const atValue = args[resolved.nextArgument];
		if (typeof atValue !== "number" || !Number.isSafeInteger(atValue)) {
			throw new TypeError("Session.snapshotAsOf() requires an entry ID");
		}
		const at = idFromNumber<EntryId>(atValue);
		const context = args[resolved.nextArgument + 1] as Context;
		return this.#access.asOf(definition, resolved.address, conversationId, at, context);
	}

	close(context: Context): Promise<void> {
		if (this.#closing === undefined) {
			const cleanup = withoutAbortSignal(context);
			// Seal admission before anything else runs, then stop observers; admitted work settles before Storage closes.
			this.#closing = Promise.resolve()
				.then(() => this.beforeClose())
				.then(() =>
					this.#line.maintain(async () => {
						await this.#drained();
						// Last, after the writes at close (`writeAtClose()`), while the trackers are still here. A failed Session
						// writes nothing; a failing store fails it, and the backend still closes.
						let unstored: { readonly error: unknown } | undefined;
						// Only with something to store: otherwise the backend's close begins in this very job.
						if (this.#failure === undefined && this.#held.size > 0) {
							await this.#held
								.store(() => this.#held.all(), cleanup)
								.catch((error: unknown) => {
									unstored = { error };
								});
						}
						// After the last publication: the commits admitted before the seal have settled, held changes are stored.
						// Commit observers are synchronous observers, all of them.
						this.#publisher.end(closeEnds(this.#failure).observer);
						this.#cache.clear();
						this.#held.clear();
						this.#taskDocuments.clear();
						try {
							await this.#storage.close(cleanup);
						} catch (error) {
							// A Storage that cannot close is a failed one; an earlier failure stays the cause.
							if (this.#failure === undefined) {
								this.#failure = { error };
								this.report(error, { kind: "storage_failed" });
							}
							throw error;
						}
						if (unstored !== undefined) throw unstored.error;
					}),
				)
				.finally(() => {
					const failure = this.#failure;
					this.#closed.resolve(
						failure === undefined ? { kind: "closed" } : { kind: "failed", error: failure.error },
					);
				});
			this.#notifyClose();
		}
		return awaitWithContext(this.#closing, context);
	}

	/** Run the close listeners once, each on its own: one that fails is reported, and the rest still run. */
	#notifyClose(): void {
		this.#cache.disarm();
		this.#held.disarm();
		const listeners = [...this.#closeListeners];
		this.#closeListeners.clear();
		for (const listener of listeners) contained(listener, (error) => this.report(error));
	}

	/**
	 * Internal: the Session's failure, and errors of listeners, which never fail what ran them; `info` defaults to a
	 * listener. A plain Session drops them.
	 */
	report(_error: unknown, _info: ReportInfo = LISTENER, _context?: Context): void {}

	/**
	 * Runs inside every transaction that creates or forks a conversation, after the conversation record is staged. A
	 * plain Session stages nothing; a Harness stages its built-in documents.
	 */
	protected conversationCreated(_tx: Transaction, _record: ConversationRecord): Promise<void> {
		return Promise.resolve();
	}

	/**
	 * Internal, for `beforeClose()`: on the line, after every commit admitted before the seal has settled, write what
	 * `writes()` returns then straight to Storage. Nothing is published, since the Session is closing; a failed Session
	 * writes nothing.
	 */
	protected writeAtClose(writes: () => readonly StorageWrite[]): Promise<void> {
		return this.#line.maintain(async (index) => {
			await this.#drained();
			if (this.#failure !== undefined) return;
			const batch = writes();
			if (batch.length === 0) return;
			const context = BACKGROUND_CONTEXT;
			await this.#writer.admit({
				index,
				writes: batch,
				keys: [],
				context,
				publish: () => undefined,
				discard: ignore,
			}).outcome;
		});
	}

	/**
	 * Keys a commit writes besides its records' (`Transaction.writeKeys()`), at its admission, on the line: a Harness
	 * adds the ownership memberships its task changes write. A plain Session adds none.
	 */
	protected membershipKeys(_tx: Transaction): readonly string[] | Promise<readonly string[]> {
		return NO_KEYS;
	}

	/** Runs after close seals admission and before the line closes Storage; must not reject. */
	protected beforeClose(): Promise<void> {
		return Promise.resolve();
	}

	/**
	 * Attach a synchronous observer of every stored commit, with exactly what it stored (`CommitPublication`). Its
	 * `advance` runs one microtask after the commit's publication, which follows its storage call, in line order, before
	 * every wait the commit resolves and every abort it queues (in no order with watch listeners); it must not block or
	 * call Session operations. A throw is reported, detaches it, and ends it `listener_error`; `end` gets the Session's
	 * close after its last publication.
	 */
	observeCommits(observer: CommitObserver): CommitObservation {
		this.assertUsable();
		return this.#publisher.observeCommits(observer);
	}

	/**
	 * Internal: follow every commit as memory adopts it (`ObservedCommit`), for the Session's own components, whose state
	 * follows memory. A throw leaves that state behind, so it fails the Session instead of being reported. They run at
	 * the commit's publication, synchronously, so they call no Storage method, run no task code, and contain every host
	 * callback; the waits they resolve and the aborts they queue run after host observers.
	 */
	followCommits(listener: (publication: ObservedCommit, context: Context) => void): () => void {
		this.assertUsable();
		return this.#publisher.followCommits(listener);
	}

	/**
	 * Register a listener called synchronously when close begins, also when a failure closes the Session (`failure` is
	 * then set). It must not block or call Session operations; a throw is reported.
	 */
	subscribeClose(listener: () => void): () => void {
		this.assertUsable();
		this.#closeListeners.add(listener);
		return () => this.#closeListeners.delete(listener);
	}

	/** Drop every loaded tracker on the mutation line, held changes stored first; later access cold-loads from Storage. */
	unloadDocuments(): Promise<void> {
		return this.#line.maintain(async () => {
			if (this.#failure === undefined) await this.#held.store(() => this.#held.all(), BACKGROUND_CONTEXT);
			this.#cache.unload();
		});
	}

	/**
	 * Internal, for tests: how many documents the cache holds, how many are idle, how many incarnations are pinned, how
	 * many sweep jobs were queued on the line so far, how many documents have held changes, how many live tasks have
	 * their documents indexed, and how many conversations have their newest entry kept.
	 */
	get documentCacheSizes(): {
		readonly cached: number;
		readonly idle: number;
		readonly attached: number;
		readonly sweeps: number;
		readonly held: number;
		readonly taskDocuments: number;
		readonly tails: number;
	} {
		return {
			...this.#cache.sizes,
			held: this.#held.size,
			taskDocuments: this.#taskDocuments.size,
			tails: this.#tails?.size ?? 0,
		};
	}

	/**
	 * Internal, for tests that bound memory: jobs whose outcome is not delivered yet, keys with an unpublished writer,
	 * and record reads in flight in the cache. All three are 0 once the line is idle.
	 */
	get lineSizes(): { readonly outstanding: number; readonly unpublished: number; readonly reads: number } {
		return {
			outstanding: this.#line.outstanding,
			unpublished: this.#writer.unpublished,
			reads: this.#cached?.readsInFlight ?? 0,
		};
	}

	/** A `*` barrier: once every part admitted so far is published, or never will be. */
	async #drained(): Promise<void> {
		const drained = this.#writer.drained();
		if (drained !== undefined) await drained;
	}

	/** Internal: throw `SessionFailed` when failed, else an error when closing. */
	assertUsable(): void {
		this.#assertHealthy();
		if (this.#closing !== undefined) throw new Error("Session is closed");
	}

	#assertHealthy(): void {
		if (this.#failure !== undefined) throw new SessionFailed(this.#failure.error);
	}
}
