// The shapes a Transaction stages, plans and publishes, and what it needs of its Session.
import type { Context } from "@nycode/chord/context";
import type { Change, Draft, Op, PendingOps, Prepared, Tracker } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import type { AnyDocDefinition } from "../../definitions/documents.ts";
import type {
	DocumentAddress,
	DocumentCommitChange,
	DocumentCopySource,
	Storage,
	StorageWrite,
} from "../../storage/types.ts";
import type {
	ConversationId,
	ConversationRecord,
	DocumentCreate,
	DocumentId,
	DocumentRecord,
	EntryId,
	EntryRecord,
	JsonObject,
	SubmissionId,
	SubmissionSettlement,
	TaskId,
	TaskOptions,
	TaskRecord,
} from "../../types.ts";
import type { Transaction } from "../transaction.ts";

export type AnyTaskRecord = TaskRecord<JsonValue, JsonValue, JsonValue>;

/** Internal run creation resolves submission carriers against staged records before reading storage. */
export type TaskCreationOptions = TaskOptions & { readonly submissionIds?: readonly SubmissionId[] };

/** A staged submission change: a settlement, or the placement of a queued submission at its entry. */
export type SubmissionChange = SubmissionSettlement | { readonly status: "placed"; readonly entry: EntryId };

/** One committed document incarnation owned by the Session tracker cache. */
export type LoadedDocument = {
	readonly addressId: string;
	readonly record: DocumentRecord;
	/** Persisted definition version; older while the tracked value is migrated only in memory. */
	storedVersion: number;
	/** Definition version whose shape the tracked value has; access with another version reloads from Storage. */
	readonly valueVersion: number;
	/** Stored deltas after the newest base; advanced by adoption so the next predicate call needs no read. */
	deltasSinceBase: number;
	readonly tracker: Tracker<JsonObject>;
};

/**
 * The changes of a cached incarnation that deferred commits adopted in memory and the Session has not stored yet
 * (`CommitPersistence`), folded. The Session owns it; a commit that stores them takes them.
 */
export type HeldDocument = {
	readonly loaded: LoadedDocument;
	readonly pending: PendingOps;
	/** Set when a held commit selected a base (`checkpointWhen`): their store writes the whole value. */
	base: boolean;
};

/** What adoption publishes: to the Session's own observers, and the stored changes to `observeCommits()`. */
export type AdoptedDocuments = {
	/** This commit's own changes, as memory adopted them. */
	readonly observed: readonly DocumentCommitChange[];
	/** What Storage got: `observed`, unless the commit also stored held changes, which precede its own. */
	readonly stored: readonly DocumentCommitChange[];
};

/** Session services used by a transaction while it holds the mutation line. */
export interface TransactionHost {
	/** Reads wait while their key has an unpublished writer (`GatedStorage`). */
	readonly storage: Storage;
	/** Wait while `key` has an unpublished writer; `undefined` when it has none. */
	touch(key: string): Promise<void> | undefined;
	/** Wall clock for task lifecycle times. */
	now(): number;
	/** Return the cached current incarnation without loading. */
	cached(addressId: string): LoadedDocument | undefined;
	/** Return the cached current incarnation, cold-loading and migrating it when necessary. */
	load(
		definition: AnyDocDefinition,
		addressId: string,
		address: DocumentAddress,
		context: Context,
	): Promise<LoadedDocument | undefined>;
	/** Install a newly committed incarnation. */
	install(document: LoadedDocument): void;
	/** Remove a retired incarnation if it is still the cached occupant of its address. */
	evict(addressId: string, recordId: DocumentId): void;
	/** Stage writes that belong to every newly created or forked conversation, in its creating transaction. */
	conversationCreated(tx: Transaction, record: ConversationRecord): Promise<void>;
	/** The newest entry ID visible from a conversation, known from the Session's commits. */
	latestEntryId(conversationId: ConversationId, context: Context): Promise<EntryId | undefined>;
	/**
	 * The current documents of a live task when the Session knows all of them (it created the task), else `undefined`.
	 */
	taskDocuments(taskId: TaskId): Iterable<DocumentRecord> | undefined;
	/** The newest visible head marker of a conversation, known from the Session's commits. */
	latestHeadMarker(
		conversationId: ConversationId,
		context: Context,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined>;
}

/** Committed and candidate state for one task touched by this transaction. */
export type TransactionTask = {
	committedRead?: Promise<AnyTaskRecord | undefined>;
	write?: { readonly kind: "create" | "replace"; readonly record: AnyTaskRecord };
	publicationConversationId?: ConversationId;
};

/** Defaults a commit binds to: `tx.createTask()` conversation and the task attributed to appended entries. */
export type TransactionScope = {
	readonly conversationId?: ConversationId;
	/** Task whose runtime commit this is; stamped as `byTaskId` on appended entries. */
	readonly taskId?: TaskId;
};

/** Storage/cache provenance of one staged document incarnation. */
export type DocumentTarget =
	| { readonly kind: "loaded"; readonly document: LoadedDocument }
	| {
			readonly kind: "created";
			readonly record: DocumentCreate;
			readonly version: number;
			readonly tracker: Tracker<JsonObject>;
	  }
	| {
			readonly kind: "fork-copy";
			readonly record: DocumentCreate;
			readonly source: DocumentCopySource;
	  }
	| { readonly kind: "retire-only"; readonly record: DocumentRecord };

/** One document incarnation acquired, created, or retired by this transaction. */
export type DocumentEntry = {
	readonly addressId: string;
	readonly address: DocumentAddress;
	/** Absent for definition-free fork copies and retirement entries discovered by a terminal-task scan. */
	definition?: AnyDocDefinition;
	/** Memoized public acquisition; absent for metadata-only retirement. */
	draftPromise?: Promise<Draft<JsonObject>>;
	/** Set after acquisition or retirement lookup finds the affected incarnation. */
	target?: DocumentTarget;
	change?: Change<JsonObject>;
	prepared?: Prepared<JsonObject>;
	retireOnCommit: boolean;
};

/**
 * What one staged incarnation writes and publishes, decided once before Storage admission so adoption only applies it.
 * `record` is a `DocumentCreate` for a new incarnation (kind `new`) and a `DocumentRecord` for one already committed.
 */
export type DocumentPlan = DocumentPlanFields &
	(
		| { readonly kind: "new"; readonly record: DocumentCreate }
		| { readonly kind: "committed"; readonly record: DocumentRecord }
	);

/** What every `DocumentPlan` holds besides its incarnation's record. */
type DocumentPlanFields = {
	readonly addressId: string;
	retire: boolean;
	/** Creation, copy, or change content; absent when only retirement is written. */
	content?: Extract<StorageWrite, { readonly type: "document.create" | "document.copy" | "document.change" }>;
	/** Prepared change of a tracked incarnation; absent for fork copies and retirement-only entries. */
	readonly change?: {
		readonly tracker: Tracker<JsonObject>;
		readonly prepared: Prepared<JsonObject>;
		readonly version: number;
		/** The cached incarnation this change updates; absent when it creates one. */
		readonly loaded?: LoadedDocument;
		readonly definition?: AnyDocDefinition;
	};
	/** Resolved before Storage admission so adoption performs no reads. */
	conversationId?: ConversationId;
	/**
	 * Set when this commit also stores held changes of the incarnation (`takeHeld()`): the operations its stored change
	 * publishes, held first, and whether it has a change of its own to show the Session's observers.
	 */
	held?: { readonly ops: readonly Op[]; readonly observed: boolean };
};
