// The Session's contract: a transaction (`Tx`), document watches and observers, commits and their options, and the
// Session itself, owner of one mutation line.

import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import type { WatchCall, WatchEnd, WatchHandle } from "@nycode/chord/watch";
import type {
	ConversationDocFamilyToken,
	ConversationDocToken,
	RewindableConversationDocFamilyToken,
	RewindableConversationDocToken,
	SessionDocFamilyToken,
	SessionDocToken,
	TaskDocFamilyToken,
	TaskDocToken,
} from "./definitions/document-types.ts";
import type { SignalResult, SignalToken } from "./definitions/signals.ts";
import type { CommitPublication, ConversationQuery, Cursor, EntryQuery, Page, TaskQuery } from "./storage/types.ts";
import type {
	ConversationId,
	ConversationOwnership,
	ConversationRecord,
	Entry,
	EntryDraft,
	EntryId,
	EntryRecord,
	JsonObject,
	SubmissionCreate,
	SubmissionId,
	SubmissionRecord,
	SubmissionSettlement,
	Task,
	TaskId,
	TaskOptions,
	TaskRecord,
	TypedEntry,
	TypedEntryDraft,
} from "./types.ts";

/**
 * Transaction surface of one Session commit callback.
 * Table reads and creation results are trusted immutable values and may be shared with internal commit state; the
 * Session may freeze them (its caches and context ranges keep them), so mutating one can throw.
 */
export interface Tx {
	conversation(id: ConversationId): Promise<ConversationRecord | undefined>;
	entry(id: EntryId): Promise<EntryRecord | undefined>;
	/** Undefined when the entry is absent or has another kind. */
	entry<D extends JsonValue>(token: Entry<D>, id: EntryId): Promise<TypedEntry<D> | undefined>;
	task(id: TaskId): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined>;
	scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor?: Cursor,
	): Promise<Page<ConversationRecord, Cursor>>;
	scanEntries(query: EntryQuery, limit: number, cursor?: Cursor): Promise<Page<EntryRecord, Cursor>>;
	/** Newest visible entry of the conversation that carries a `head`. */
	latestHeadMarker(conversationId: ConversationId): Promise<(EntryRecord & { readonly head: EntryId }) | undefined>;
	/** ID of the newest entry visible from the conversation; `undefined` when it has none. */
	latestEntryId(conversationId: ConversationId): Promise<EntryId | undefined>;
	scanTasks(
		query: TaskQuery,
		limit: number,
		cursor?: Cursor,
	): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>>;
	/** Committed submission record, such as one of `nycode.live.run.inputs`; a placed input's `entry` is its transcript entry. */
	submission(id: SubmissionId): Promise<SubmissionRecord | undefined>;
	/** Committed submission with a conversation-scoped request ID. */
	submissionByRequest(conversationId: ConversationId, requestId: string): Promise<SubmissionRecord | undefined>;

	/** Create a conversation with explicitly selected ownership. */
	createConversation(options: { readonly ownership: ConversationOwnership }): Promise<ConversationRecord>;
	/** Create a history fork at one concrete visible entry with explicitly selected ownership. */
	forkConversation(
		parentConversationId: ConversationId,
		at: EntryId,
		options: { readonly ownership: ConversationOwnership },
	): Promise<ConversationRecord>;
	/** Returned records are Session-owned immutable values and may be shared with commit listeners. */
	appendEntry(conversationId: ConversationId, value: EntryDraft): Promise<EntryRecord>;
	/** The token supplies `kind` and types `data`. */
	appendEntry<D extends JsonValue>(
		token: Entry<D>,
		conversationId: ConversationId,
		value: TypedEntryDraft<NoInfer<D>>,
	): Promise<TypedEntry<D>>;
	createTask<I, S extends { phase: string }, R, H extends object>(
		task: Task<I, S, R, H>,
		input: I,
		options: TaskOptions,
	): Promise<TaskId<R>>;
	/**
	 * Create a raw submission record with a fresh ID. No admission rules apply: no busy check, no inbox queueing, no
	 * placement. Use `Conversation.submit()` or a conversation handle unless the caller implements admission itself.
	 */
	createSubmission(create: SubmissionCreate): Promise<SubmissionRecord>;
	/**
	 * Settle a queued or placed submission; only a placed input or continue can be answered, and a settled submission stays
	 * unchanged. Resolved against this transaction's latest record of the submission, so it works after table writes.
	 * Run tasks settle the inputs they answer.
	 */
	settleSubmission(id: SubmissionId, settlement: SubmissionSettlement): void;
	/**
	 * Place a queued submission at `entry`: an input becomes `placed`, a write `done`. Resolved like
	 * `settleSubmission()`. Inbox boundaries place the submissions they select.
	 */
	placeSubmission(id: SubmissionId, entry: EntryId): void;
	/**
	 * Deliver `value` to task `taskId` under `key`: stored in the task until a sleep on the key wakes on it, also when the
	 * task does not sleep on it yet. Reads the task, so it throws `ReadAfterWrite` after the commit's first table write;
	 * the result is provisional until the commit is stored. Checks nothing about the caller.
	 */
	signal<T>(taskId: TaskId, token: SignalToken<T>, key: string, value: T): Promise<SignalResult>;

	doc<T extends JsonObject>(token: SessionDocToken<T>): Promise<Draft<T>>;
	doc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<Draft<T>>;
	doc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: SessionDocFamilyToken<T, I>,
		key: string,
		seed: I,
	): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		seed: I,
	): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
		seed: I,
	): Promise<Draft<T>>;

	retireDoc<T extends JsonObject>(token: SessionDocToken<T>): Promise<void>;
	retireDoc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<void>;
	retireDoc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(token: SessionDocFamilyToken<T, I>, key: string): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
	): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
	): Promise<void>;
}

/**
 * Watch of one document address (kind, scope, and key), from the incarnation found at acquisition on. A retirement is a
 * call with `retired` set, the last value the watch was given and no ops (a change made in the retiring commit itself
 * is not shown: that commit publishes the retirement only); the watch goes on, and a document created at the address
 * later arrives as `[["r", value]]`, folded with what is pending. It ends `ended` when its scope's owner ends: a task
 * document's watch once the retirement call of the commit that makes its task terminal returned, every watch at Session
 * close (a pending retirement dropped); `failed` with the error that failed the Session.
 */
export type DocumentWatch<T extends JsonObject> = WatchHandle<Readonly<T>>;

/**
 * A synchronous observer of committed Durable state, for adapters such as a Chord source (`observeDoc()`,
 * `Harness.observeConversation()`, `Harness.observeTaskGraph()`), with the shapes of Chord's watch: `advance` gets a
 * `WatchCall`, `end` a `WatchEnd`. `advance` gets every change, unfolded, as memory adopts it: for a stored commit at its
 * publication once Storage stored it, for a deferred one before it is stored. A view or the graph gets at most one call
 * per commit, a document observer one per change at its address (two for a commit that retires and recreates it); the
 * task graph also advances outside any commit's publication, on the Session line, when a registry change or a failed
 * migration changes a
 * `blocked` reason. Durable's failures are final, so every call is a `value` call; a failure ends the observer. Calls
 * may come before the attaching promise resolves; their ops apply from `Observation.value`. `advance` must only record
 * the call, synchronously and quickly, never await, call the Session, or throw. A throw is reported as
 * `listener_error`, detaches the observer, and ends it `listener_error` with the error. `end` is called once: `ended`
 * when the observed scope's owner ends (a task document's task, after its retirement change, inside that commit's
 * `adopt`), `failed` with "session closed" when the Session closes (an adapter follows the next Session) or with the
 * error that failed the Session; never after `detach()`.
 */
export type Observer<T> = {
	advance(call: WatchCall<T>, context: Context): void;
	end(end: WatchEnd): void;
};

/**
 * A synchronous observer of stored commits (`Session.observeCommits()`): `advance` gets each `CommitPublication`, `end`
 * the Session's close (`failed` with "session closed", or with the error that failed the Session).
 */
export type CommitObserver = {
	advance(publication: CommitPublication, context: Context): void;
	end(end: WatchEnd): void;
};

/** An attached `CommitObserver`: how to detach it. Idempotent: no `advance` or `end` follows it. */
export type CommitObservation = { detach(): void };

/** An attached `Observer`: the value at attachment, which every later `advance` starts from, and how to detach it. */
export type Observation<T> = {
	readonly value: T;
	/** Idempotent: no `advance` or `end` follows it, not even for the rest of a commit underway. */
	detach(): void;
};

/** Committed document reads. */
export type DocumentReader = Pick<Session, "snapshot" | "snapshotAsOf">;

/** Non-creating document watch acquisition shared by Session and later invocation APIs. */
export interface DocumentObserver {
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
}

/** Why a Session ended, by `kind`: `close()`, or a failed Storage call, whose error it carries. */
export type SessionEnd = { readonly kind: "closed" } | { readonly kind: "failed"; readonly error: unknown };

/**
 * When a commit reaches Storage. `immediate`, the default: before `commit()` resolves. `deferred`: when every write of
 * the commit changes an existing conversation document with `history: "latest"` and `fork: "initial"` (no creation,
 * migration, or retirement), the Session adopts it in memory, shows it to watches and views, and resolves, but stores it
 * later: with the next commit that reads (`tx.doc()`) or writes that document, before the document leaves memory or
 * retires, at `close()`, and at the latest about `withinMs` after the commit (default `settings.progress.persistWithinMs`,
 * 1,000 ms; `Infinity` waits for one of the others). A commit that writes anything else is immediate. A crash loses what
 * is held, so only state whose loss is acceptable, such as streamed progress, should be deferred, and nothing durable may
 * depend on it without reading it in a commit.
 */
export type CommitPersistence =
	| { readonly kind: "immediate" }
	| { readonly kind: "deferred"; readonly withinMs?: number };

/** Options of one Session commit. */
export type CommitOptions = { readonly persistence?: CommitPersistence };

/** Owner of one mutation line, its records, and its tracked documents. */
export interface Session extends DocumentObserver {
	/**
	 * Run one atomic transaction on the Session mutation line. Inside the callback read only through `tx`: `snapshot()`, `watchDoc()`, `getTask()`, and the other Session and runtime reads may queue on the line the callback holds, and then never resolve.
	 * `options.persistence` may defer storing it (`CommitPersistence`). The callback may run while an earlier commit is
	 * being stored: at its first read or write of what an unpublished commit wrote, it waits until that commit is stored
	 * and published; code before that runs early, so act on what it computes only once the commit resolves. Resolves
	 * once the commit is stored and published, after every earlier commit's outcome.
	 */
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context, options?: CommitOptions): Promise<T>;
	/** Seal admission, settle admitted commits, then close storage. */
	close(context: Context): Promise<void>;
	/**
	 * Settles once the Session has closed, Storage included: after `close()`, or after the first failed Storage call,
	 * which closes the Session itself. A failed Session is reopened from Storage; nothing else is left to clean up.
	 */
	readonly closed: Promise<SessionEnd>;
	/**
	 * Attach a synchronous `Observer` to one document address, atomically on the Session line, as `watchDoc()` acquires
	 * a watch: the observation's value includes every commit before it, and `advance` gets every later one, retirements
	 * and later incarnations included. `undefined` when the address is absent. `context` governs only the attachment:
	 * cancelled while attaching, the promise rejects and nothing stays attached.
	 */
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
	/**
	 * Observe stored commits, each with exactly what it stored, except that a document the commit retires is published
	 * as its retirement only; a commit held in memory is published when it is stored (`CommitPublication`). Commits are
	 * published in line order once Storage stored them, a macrotask apart; a publication queues one dispatch, which runs
	 * a microtask later, before every wait the commit resolves and every abort it queues, and calls the observers
	 * attached by then; a commit published while none was attached has no dispatch. There is no order relative to watch listeners. `advance` runs synchronously and must not block or
	 * call Session APIs; a throw is reported as `listener_error`, detaches the observer, and ends it `listener_error`.
	 * `end` is called once, when the Session closes (`ended`, after its last publication) or fails (`failed`), never
	 * after `detach()`. Attaches synchronously; the observation has no `value`: commits are events, not a state, and the
	 * Session does not know Storage's newest `seq` before its own first commit.
	 */
	observeCommits(observer: CommitObserver): CommitObservation;
	/**
	 * Observe close synchronously when it begins, also when a failed Storage call closes the Session. The listener must
	 * not block or call Session APIs.
	 */
	subscribeClose(listener: () => void): () => void;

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
}

/**
 * What `Storage.commit()` stored: the number of durable batches (`stored`: every one), and, when one was refused
 * (`refused`), why.
 */
export type CommitResult =
	| { readonly kind: "stored"; readonly stored: number }
	| { readonly kind: "refused"; readonly stored: number; readonly refused: unknown };
