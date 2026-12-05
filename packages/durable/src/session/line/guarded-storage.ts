// The Session's Storage behind its failure guard: the first error a backend call throws fails the Session.
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { SessionFailed, StorageRequestError } from "../../errors.ts";
import { type Identity, identityProblem } from "../../ids.ts";
import type { CommitResult } from "../../session-types.ts";
import type {
	ConversationQuery,
	Cursor,
	DocumentAddress,
	DocumentPoint,
	DocumentQuery,
	EntryQuery,
	Page,
	Storage,
	StorageWrite,
	StoredDocument,
	SubmissionQuery,
	TaskQuery,
} from "../../storage/types.ts";
import type {
	ConversationId,
	ConversationRecord,
	DocumentId,
	DocumentRecord,
	EntryId,
	EntryRecord,
	Id,
	Seq,
	SubmissionId,
	SubmissionRecord,
	TaskId,
	TaskRecord,
} from "../../types.ts";
import { scopeOf } from "../cached-storage.ts";

/** What the guard needs of its Session: the failure so far, and how to fail it. */
type FailureLatch = {
	readonly failure: { readonly error: unknown } | undefined;
	fail(error: unknown): void;
};

/**
 * The Session's Storage behind its failure guard; every component of the Session reads and writes through it. Before a
 * call, a failed Session gets `SessionFailed` without reaching the backend. A call that throws fails the Session and
 * rethrows the backend's error, unless it is a `StorageRequestError` or a read whose caller's context was aborted:
 * neither says the Storage is broken. A read of an identity no backend can keep is refused as such before the backend,
 * where it could match another record or fail the Session; a document key is made well-formed first, as stored.
 * `close()` always reaches the backend, so a failed Session still closes it.
 */
export class GuardedStorage implements Storage {
	readonly #storage: Storage;
	readonly #latch: FailureLatch;
	/** Backend calls underway, also those off the Session line, which close waits for before it closes the backend. */
	readonly #underway = new Set<Promise<unknown>>();
	#closing = false;

	constructor(storage: Storage, latch: FailureLatch) {
		this.#storage = storage;
		this.#latch = latch;
	}

	/** The backend's own scope for a publication (`Storage.publishing`), when it has one; not a call to guard. */
	get publishing(): Storage["publishing"] {
		return scopeOf(this.#storage);
	}

	/**
	 * Guarded like every call, but its outcome is the Session writer's to judge: it publishes the batches received first,
	 * then fails the Session for a refusal or a rejection, and for a Session that failed meanwhile.
	 */
	async commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		context: Context,
	): Promise<CommitResult> {
		this.#assertHealthy();
		if (this.#closing) throw new Error("Session is closed");
		const call = (async () => this.#storage.commit(batches, receive, context))();
		this.#underway.add(call);
		try {
			return await call;
		} finally {
			this.#underway.delete(call);
		}
	}

	mintId<I extends Id<string>>(): Promise<I> {
		return this.#call(undefined, () => this.#storage.mintId<I>());
	}

	conversation(id: ConversationId, context: Context): Promise<ConversationRecord | undefined> {
		return this.#call(context, () => this.#storage.conversation(id, context));
	}

	scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<ConversationRecord, Cursor>> {
		return this.#call(context, () => this.#storage.scanConversations(query, limit, cursor, context));
	}

	entry(id: EntryId, context: Context): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
	entry(
		conversationId: ConversationId,
		id: EntryId,
		context: Context,
	): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
	entry(
		first: EntryId | ConversationId,
		second: EntryId | Context,
		third?: Context,
	): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined> {
		if (third === undefined) {
			const context = second as Context;
			return this.#call(context, () => this.#storage.entry(first as EntryId, context));
		}
		return this.#call(third, () => this.#storage.entry(first as ConversationId, second as EntryId, third));
	}

	findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		context: Context,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
		return this.#call(context, () => this.#storage.findLatestHeadMarker(conversationId, atOrBeforeEntryId, context));
	}

	scanEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>> {
		return this.#call(context, () => this.#storage.scanEntries(query, limit, cursor, context));
	}

	task(id: TaskId, context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined> {
		return this.#call(context, () => this.#storage.task(id, context));
	}

	scanTasks(
		query: TaskQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>> {
		return this.#call(context, () => {
			checkReadIdentity("Task kind", query.kind);
			return this.#storage.scanTasks(query, limit, cursor, context);
		});
	}

	submission(id: SubmissionId, context: Context): Promise<SubmissionRecord | undefined> {
		return this.#call(context, () => this.#storage.submission(id, context));
	}

	scanSubmissions(
		query: SubmissionQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<SubmissionRecord, Cursor>> {
		return this.#call(context, () => this.#storage.scanSubmissions(query, limit, cursor, context));
	}

	submissionByRequest(
		conversationId: ConversationId,
		requestId: string,
		context: Context,
	): Promise<SubmissionRecord | undefined> {
		return this.#call(context, () => {
			checkReadIdentity("Request ID", requestId);
			return this.#storage.submissionByRequest(conversationId, requestId, context);
		});
	}

	findDocument(address: DocumentAddress, at: DocumentPoint, context: Context): Promise<DocumentRecord | undefined> {
		return this.#call(context, () => {
			checkReadIdentity("Document kind", address.kind);
			if (address.key === undefined) return this.#storage.findDocument(address, at, context);
			// The key as `resolveAddress` stores it.
			const key = address.key.toWellFormed();
			checkReadIdentity("Document key", key);
			return this.#storage.findDocument(key === address.key ? address : { ...address, key }, at, context);
		});
	}

	document(id: DocumentId, at: DocumentPoint, context: Context): Promise<StoredDocument | undefined> {
		return this.#call(context, () => this.#storage.document(id, at, context));
	}

	scanDocuments(
		query: DocumentQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<DocumentRecord, Cursor>> {
		return this.#call(context, () => {
			checkReadIdentity("Document kind", query.kind);
			return this.#storage.scanDocuments(query, limit, cursor, context);
		});
	}

	/**
	 * Close the backend once every call underway has settled, so none outlives it or fails after `closed` settles. New
	 * calls are refused from here on: a paged read must not start its next page while the backend closes.
	 */
	async close(context: Context): Promise<void> {
		this.#closing = true;
		await Promise.allSettled([...this.#underway]);
		return this.#storage.close(context);
	}

	/**
	 * Run one backend call under the guard. `read` is a read's context; `commit()` and `mintId()` pass none, so nothing
	 * exempts their errors: once a batch is admitted, whether it committed is unknown. A call still underway when another
	 * fails the Session ends with `SessionFailed` too, whatever it returns: nothing it read or wrote is used.
	 */
	async #call<T>(read: Context | undefined, run: () => Promise<T>): Promise<T> {
		this.#assertHealthy();
		if (this.#closing) throw new Error("Session is closed");
		let result: T;
		// An async wrapper, so a backend that throws synchronously is guarded too.
		const call = (async () => run())();
		this.#underway.add(call);
		try {
			result = await call;
		} catch (error) {
			this.#assertHealthy();
			// An invalid read, or one its caller cancelled, says nothing about the Storage; it fails that call only.
			const exempt =
				read !== undefined && (error instanceof StorageRequestError || read.abortSignal?.aborted === true);
			if (!exempt) this.#latch.fail(error);
			throw error;
		} finally {
			this.#underway.delete(call);
		}
		this.#assertHealthy();
		return result;
	}

	#assertHealthy(): void {
		const failure = this.#latch.failure;
		if (failure !== undefined) throw new SessionFailed(failure.error);
	}
}

/** Refuses a read of an identity no backend can keep (`identityProblem`): an invalid request, failing that read only. */
function checkReadIdentity(what: Identity, value: string | undefined): void {
	if (value === undefined) return;
	const problem = identityProblem(what, value);
	if (problem !== undefined) throw new StorageRequestError(problem);
}
