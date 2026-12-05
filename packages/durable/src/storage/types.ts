// The storage contract: scan pages, cursors and filters, document reads and copies, the writes of one atomic commit,
// their publication, and `Storage` itself.

import type { Context } from "@nycode/chord/context";
import type { Op } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import type { CommitResult } from "../session-types.ts";
import type {
	ConversationId,
	ConversationRecord,
	DocumentCreate,
	DocumentId,
	DocumentRecord,
	EntryId,
	EntryRecord,
	Id,
	JsonObject,
	Seq,
	SubmissionId,
	SubmissionRecord,
	TaskId,
	TaskRecord,
	TaskState,
} from "../types.ts";

/** One ordered scan result and its optional continuation state. */
export type Page<T, C> = {
	readonly items: readonly T[];
	readonly next?: C;
};

/**
 * Backend-owned JSON continuation state that callers only round-trip to the same scan. It carries the scan's order: a
 * scan given a cursor continues in that order, and rejects a different `order` in its query.
 */
export type Cursor = Readonly<Record<string, JsonValue>>;

/** ID order of a scan: `ascending` is oldest first, `descending` newest first. */
export type ScanOrder = "ascending" | "descending";

/** Optional filters for an ordered conversation scan. */
export type ConversationQuery = {
	readonly ownerConversationId?: ConversationId;
	readonly ownerTaskId?: TaskId;
	/** Default `ascending`; with a cursor, the cursor's order. */
	readonly order?: ScanOrder;
};

/** Inclusive ID bounds for a scan of one conversation's fork-aware history. */
export type EntryQuery = {
	readonly conversationId: ConversationId;
	/** Oldest entry ID that may be returned. */
	readonly minEntryId?: EntryId;
	/** Newest entry ID that may be returned. */
	readonly maxEntryId?: EntryId;
	/** Default `descending`; with a cursor, the cursor's order. */
	readonly order?: ScanOrder;
};

/** Optional filters for an ordered scan of durable task records. */
export type TaskQuery = {
	readonly conversationId?: ConversationId;
	readonly kind?: string;
	readonly status?: TaskState<JsonValue, JsonValue>["status"];
	readonly abortRequested?: boolean;
	readonly background?: boolean;
	/** Default `ascending`; with a cursor, the cursor's order. */
	readonly order?: ScanOrder;
};

/** Optional filters for an ordered scan of submission records. */
export type SubmissionQuery = {
	readonly conversationId?: ConversationId;
	readonly status?: SubmissionRecord["status"];
	/** Default `ascending`; with a cursor, the cursor's order. */
	readonly order?: ScanOrder;
};

/** Current state or one historical commit sequence used for document membership and content reads. */
export type DocumentPoint = Seq | "current";

/** Exact logical identity of a singleton or one keyed family member. */
export type DocumentAddress = {
	readonly kind: string;
	readonly scope: DocumentRecord["scope"];
	/** Absent selects the singleton; present selects one family member. */
	readonly key?: string;
};

/** Ordered scan of document incarnations alive in one exact scope at one point. */
export type DocumentQuery = {
	readonly scope: DocumentRecord["scope"];
	readonly at: DocumentPoint;
	readonly kind?: string;
};

/** Complete checkpoint or Chord operation batch selected by the owning Session. */
export type DocumentContent =
	| {
			readonly version: number;
			readonly kind: "base";
			readonly value: JsonObject;
	  }
	| {
			readonly version: number;
			readonly kind: "delta";
			readonly ops: readonly Op[];
	  };

/** Exact persisted source selected for a definition-free document copy. */
export type DocumentCopySource = {
	readonly id: DocumentId;
	readonly at: DocumentPoint;
};

/** Detached materialized value and stored definition version at a selected point. */
export type StoredDocument = {
	readonly record: DocumentRecord;
	readonly version: number;
	readonly value: JsonObject;
	/** Deltas replayed after the selected base to materialize `value`. */
	readonly deltasSinceBase: number;
};

/** One record or document mutation in an atomic storage commit. */
export type StorageWrite =
	| { readonly type: "conversation"; readonly value: ConversationRecord }
	| { readonly type: "entry"; readonly value: EntryRecord }
	| { readonly type: "task"; readonly value: TaskRecord<JsonValue, JsonValue, JsonValue> }
	| { readonly type: "submission"; readonly value: SubmissionRecord }
	| {
			readonly type: "document.create";
			readonly record: DocumentCreate;
			readonly content: Extract<DocumentContent, { readonly kind: "base" }>;
	  }
	| { readonly type: "document.copy"; readonly record: DocumentCreate; readonly source: DocumentCopySource }
	| {
			readonly type: "document.change";
			readonly id: DocumentId;
			readonly content: DocumentContent;
	  }
	| { readonly type: "document.retire"; readonly id: DocumentId };

/**
 * Committed change of one document incarnation: `type: "document"` with `kind: "change"` (a creation or an update) or
 * `kind: "retire"` (this commit retired the incarnation), or a `document.copy`.
 */
export type DocumentCommitChange =
	| {
			readonly type: "document";
			readonly kind: "change";
			readonly record: DocumentRecord;
			/** Conversation owning the document; task documents derive it from their task record. Undefined only for Session documents. */
			readonly conversationId: ConversationId | undefined;
			/** Definition version of `value`. */
			readonly version: number;
			/** Exact adopted immutable revision. */
			readonly value: JsonObject;
			/** Exact adopted operations for an ordinary update; empty for creation. */
			readonly ops: readonly Op[];
	  }
	| {
			readonly type: "document";
			readonly kind: "retire";
			readonly record: DocumentRecord;
			/** Conversation owning the document; task documents derive it from their task record. Undefined only for Session documents. */
			readonly conversationId: ConversationId | undefined;
	  }
	| {
			/** Definition-free child initialization; consumers hydrate through watch acquisition. */
			readonly type: "document.copy";
			readonly record: DocumentRecord;
			readonly conversationId: ConversationId;
			readonly source: DocumentCopySource;
	  };

/** Complete table record committed without another publication copy. */
export type TableCommitChange = Extract<
	StorageWrite,
	{ readonly type: "conversation" | "entry" | "task" | "submission" }
>;

export type CommitChange = TableCommitChange | DocumentCommitChange;

/**
 * Every immutable change one Session storage transaction stored, with its `seq`. Change order is unspecified. A commit
 * held in memory (`CommitPersistence`) is published once it is stored: by the next commit that reads or writes its
 * document, alone (`seq` of its own), or with that commit, whose document change then carries the held operations
 * followed by its own.
 */
export type CommitPublication = {
	readonly seq: Seq;
	readonly changes: readonly CommitChange[];
};

/**
 * Atomic persistence boundary for Session records.
 *
 * Storage trusts the owning Session to supply semantically valid records, references,
 * ancestry, and transitions. Task kinds, request IDs, document kinds and keys, written or read,
 * are well-formed text without NUL, and request IDs and document keys are not empty (the Session
 * checks them where they come in, `identityProblem`), so backends keep them as plain text.
 * Implementations enforce atomicity, global ID ownership,
 * immutable conversation/entry creation, document record consistency, and detached values;
 * Session serializes commits.
 *
 * An error a method throws is final: it fails the Session, which nothing retries, so retry transient failures inside
 * the method. Two errors of a read fail only that read: a `StorageRequestError` for an invalid request (an unknown
 * conversation, a foreign or malformed cursor, history a document does not keep), which must have no durable effect, and a
 * rejection because its caller's context was aborted. Any error from `commit()` or `mintId()` is fatal.
 */
export interface Storage {
	/**
	 * Persist `batches` in order, each as one ordinary atomic commit with its own seq, checked against the state the
	 * earlier ones left, in as few round trips as the backend can. Every batch has at least one write: a commit without
	 * writes never reaches Storage, so the Session never sends an empty batch. Stops at the first batch Durable's own checks refuse
	 * (global IDs, document actions, copy resolution): the batches before it are durable, it and the ones after are not.
	 * Calls `receive(index, seq)` once per durable batch, in order, synchronously, after all of them are durable and
	 * before the next commit starts. Resolves with the number of durable batches and the refusal, if any. Rejects for an
	 * unknown outcome (connection lost, statement or commit failed); `receive` calls made before the rejection still
	 * stand. `receive` is a durability receipt, not publication: the Session publishes later. Once it resolved, later
	 * reads through this storage observe the stored batches.
	 */
	commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		context: Context,
	): Promise<CommitResult>;

	/**
	 * Optional. Run `publish`, the Session's publication of one stored or held commit (its cache write-through,
	 * adoption, and observers), inside this storage's own scope, such as a store's attached host batch, so what the
	 * publication marks lands together. Call `publish` exactly once, now or soon after; the Session publishes the next
	 * commit only once it ran. Without it, the Session publishes directly.
	 */
	publishing?(publish: () => void, context: Context): void;

	/**
	 * Return a fresh branded candidate from the Session-global numeric ID namespace, greater than every ID minted since
	 * this storage was opened and every ID stored, also across reopen: scans order by ID as creation order, and the
	 * Harness relies on it.
	 */
	mintId<I extends Id<string>>(): Promise<I>;

	/** Look up one conversation by exact ID. */
	conversation(id: ConversationId, context: Context): Promise<ConversationRecord | undefined>;

	/** Scan conversations in `query.order` (default ascending) by ID. */
	scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<ConversationRecord, Cursor>>;

	/** Look up one global entry and the sequence of the commit that persisted it. */
	entry(id: EntryId, context: Context): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
	/** Look up one entry only when it is visible through the requested conversation's ancestry. */
	entry(
		conversationId: ConversationId,
		id: EntryId,
		context: Context,
	): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;

	/**
	 * Return the newest visible entry with a `head` at or below the optional inclusive cutoff.
	 * The returned entry is the marker; its `head` value is the range's actual lower bound.
	 */
	findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		context: Context,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined>;

	/** Scan the inclusive visible range in `query.order` (default descending), returning at most `limit` entries. */
	scanEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>>;

	/** Look up the latest complete record for one task. */
	task(id: TaskId, context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined>;

	/** Scan task records matching every supplied filter in `query.order` (default ascending) by ID. */
	scanTasks(
		query: TaskQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>>;

	/** Look up the latest complete record for one admitted submission. */
	submission(id: SubmissionId, context: Context): Promise<SubmissionRecord | undefined>;

	/** Scan submissions matching every supplied filter in `query.order` (default ascending) by ID. */
	scanSubmissions(
		query: SubmissionQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<SubmissionRecord, Cursor>>;

	/** Find a submission by its conversation-scoped host deduplication key. */
	submissionByRequest(
		conversationId: ConversationId,
		requestId: string,
		context: Context,
	): Promise<SubmissionRecord | undefined>;

	/** Resolve the incarnation occupying one exact logical address at the selected point. */
	findDocument(address: DocumentAddress, at: DocumentPoint, context: Context): Promise<DocumentRecord | undefined>;

	/** Materialize one specific incarnation by ID at the selected point without following a replacement at its address. */
	document(id: DocumentId, at: DocumentPoint, context: Context): Promise<StoredDocument | undefined>;

	/** Scan incarnations alive in one exact scope at the selected point. */
	scanDocuments(
		query: DocumentQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<DocumentRecord, Cursor>>;

	/** Release backend resources; all later operations must reject. */
	close(context: Context): Promise<void>;
}
