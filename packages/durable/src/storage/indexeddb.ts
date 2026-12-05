/// <reference lib="dom" />

import type { Context } from "@nycode/chord/context";
import { StorageRequestError } from "../errors.ts";
import { idFromNumber, seqFromNumber } from "../ids.ts";
import type { CommitResult } from "../session-types.ts";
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
} from "../types.ts";
import { isAliveAt } from "./document-rules.ts";
import { addressPrefix, scopeColumns, writeId } from "./indexeddb/addresses.ts";
import {
	applyDocumentActions,
	applyTableWrite,
	checkDocumentActions,
	checkGlobalIds,
	materializeDocument,
	prepareDocumentActions,
	resolveCopies,
} from "./indexeddb/commit-writes.ts";
import {
	compoundIdRange,
	cursorValues,
	firstCursorValue,
	fromIndexedDb,
	keyRanges,
	primaryRange,
	requestResult,
	scanCompoundRows,
	transactionResult,
} from "./indexeddb/requests.ts";
import {
	ALL_STORES,
	type ConversationRow,
	createSchema,
	DATABASE_VERSION,
	type DocumentAction,
	type DocumentRow,
	type EntryRow,
	INDEXES,
	MAX_KEY,
	META_KEY,
	type MetaRow,
	STORES,
	type StoredTask,
	type SubmissionRow,
	type TaskRow,
} from "./indexeddb/schema.ts";
import { cursorId, scanLimit, scanPage, scanStart } from "./scan.ts";
import type {
	ConversationQuery,
	Cursor,
	DocumentAddress,
	DocumentPoint,
	DocumentQuery,
	EntryQuery,
	Page,
	ScanOrder,
	Storage,
	StorageWrite,
	StoredDocument,
	SubmissionQuery,
	TaskQuery,
} from "./types.ts";

type IndexedDbStorageOptions = {
	readonly indexedDB?: IDBFactory;
};

const page = <T extends { readonly id: Id<string> }>(
	values: readonly T[],
	limit: number,
	order: ScanOrder = "ascending",
): Page<T, Cursor> => scanPage(values, limit, order);

/** Browser IndexedDB implementation of the durable storage contract. One owner must serialize access to each database. */
export class IndexedDbStorage implements Storage {
	private readonly database: IDBDatabase;
	private closed = false;
	private closing: Promise<void> | undefined;
	private activeOperations = 0;
	private operationsDrained: (() => void) | undefined;

	private constructor(database: IDBDatabase) {
		this.database = database;
	}

	/** Open or create a browser-only IndexedDB database. */
	static async open(name: string, options: IndexedDbStorageOptions = {}): Promise<IndexedDbStorage> {
		const factory = options.indexedDB ?? globalThis.indexedDB;
		if (factory === undefined) throw new Error("IndexedDB is not available");
		const request = factory.open(name, DATABASE_VERSION);
		request.addEventListener("upgradeneeded", (event) => {
			if ((event as IDBVersionChangeEvent).oldVersion === 0) createSchema(request.result);
		});
		const database = await requestResult(request);
		try {
			const transaction = database.transaction(STORES.meta, "readonly");
			const done = transactionResult(transaction);
			const metadata = await requestResult(
				transaction.objectStore(STORES.meta).get(META_KEY) as IDBRequest<MetaRow>,
			);
			await done;
			if (metadata === undefined) throw new Error("Durable IndexedDB metadata is missing");
			return new IndexedDbStorage(database);
		} catch (error) {
			database.close();
			throw error;
		}
	}

	/** Delete a closed database. Open connections in this or another owner can block deletion. */
	static async delete(name: string, options: IndexedDbStorageOptions = {}): Promise<void> {
		const factory = options.indexedDB ?? globalThis.indexedDB;
		if (factory === undefined) throw new Error("IndexedDB is not available");
		await requestResult(factory.deleteDatabase(name));
	}

	/**
	 * Commit `batches` in one IndexedDB transaction, each with its own seq. Each batch does every read and check, copy
	 * resolution included, against the state the earlier ones left before it issues its first write; the first one
	 * refused ends the call, and the transaction commits the ones before it. An error of IndexedDB itself aborts the
	 * transaction: the call rejects with nothing stored.
	 */
	async commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		_context: Context,
	): Promise<CommitResult> {
		this.assertOpen();
		const seqs: Seq[] = [];
		let refused: { readonly error: unknown } | undefined;
		await this.transaction(ALL_STORES, "readwrite", async (transaction) => {
			const metaStore = transaction.objectStore(STORES.meta);
			const metadata = await requestResult(metaStore.get(META_KEY) as IDBRequest<MetaRow>);
			if (metadata === undefined) throw new Error("Durable IndexedDB metadata is missing");
			let next = metadata.nextSeq;
			let nextId = metadata.nextId;
			for (const writes of batches) {
				let documentActions: Map<DocumentId, DocumentAction>;
				try {
					documentActions = prepareDocumentActions(writes);
					await checkGlobalIds(transaction, writes);
					await checkDocumentActions(transaction, documentActions);
					await resolveCopies(transaction, documentActions);
				} catch (error) {
					if (fromIndexedDb(error)) throw error;
					refused = { error };
					break;
				}
				const seq = seqFromNumber(next++);
				for (const write of writes) await applyTableWrite(transaction, write, seq);
				await applyDocumentActions(transaction, documentActions, seq);
				for (const write of writes) {
					const id = writeId(write);
					if (id !== undefined) nextId = Math.max(nextId, id + 1);
				}
				seqs.push(seq);
			}
			if (seqs.length > 0) {
				await requestResult(metaStore.put({ key: META_KEY, nextId, nextSeq: next } satisfies MetaRow));
			}
		});
		// The transaction completed: the stored batches are durable.
		for (const [index, seq] of seqs.entries()) receive(index, seq);
		return refused === undefined
			? { kind: "stored", stored: seqs.length }
			: { kind: "refused", stored: seqs.length, refused: refused.error };
	}

	async mintId<I extends Id<string>>(): Promise<I> {
		this.assertOpen();
		return this.transaction(STORES.meta, "readwrite", async (transaction) => {
			const store = transaction.objectStore(STORES.meta);
			const metadata = await requestResult(store.get(META_KEY) as IDBRequest<MetaRow>);
			if (metadata === undefined) throw new Error("Durable IndexedDB metadata is missing");
			if (!Number.isSafeInteger(metadata.nextId)) throw new Error("ID space is exhausted");
			await requestResult(store.put({ ...metadata, nextId: metadata.nextId + 1 }));
			return idFromNumber<I>(metadata.nextId);
		});
	}

	conversation(id: ConversationId, _context: Context): Promise<ConversationRecord | undefined> {
		return this.transaction(
			STORES.conversations,
			"readonly",
			async (transaction) =>
				(
					await requestResult(
						transaction.objectStore(STORES.conversations).get(id) as IDBRequest<ConversationRow | undefined>,
					)
				)?.record,
		);
	}

	async scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<ConversationRecord, Cursor>> {
		scanLimit(limit);
		const start = scanStart(query.order, cursor, "ascending");
		return this.transaction(STORES.conversations, "readonly", async (transaction) => {
			const store = transaction.objectStore(STORES.conversations);
			const accept = (row: ConversationRow) =>
				query.ownerConversationId === undefined || row.ownerConversationId === query.ownerConversationId;
			let rows: ConversationRow[];
			if (query.ownerTaskId !== undefined) {
				rows = await scanCompoundRows(
					store.index(INDEXES.conversationsByOwnerTask),
					[query.ownerTaskId],
					start,
					limit + 1,
					accept,
				);
			} else if (query.ownerConversationId !== undefined) {
				rows = await scanCompoundRows(
					store.index(INDEXES.conversationsByOwnerConversation),
					[query.ownerConversationId],
					start,
					limit + 1,
					accept,
				);
			} else {
				rows = await cursorValues<ConversationRow>(
					store,
					primaryRange(start),
					start.order === "ascending" ? "next" : "prev",
					limit + 1,
					accept,
				);
			}
			return page(
				rows.map((row) => row.record),
				limit,
				start.order,
			);
		});
	}

	entry(id: EntryId, context: Context): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
	entry(
		conversationId: ConversationId,
		id: EntryId,
		context: Context,
	): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
	entry(
		idOrConversationId: EntryId | ConversationId,
		idOrContext: EntryId | Context,
		context?: Context,
	): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined> {
		return this.transaction([STORES.conversations, STORES.entries], "readonly", async (transaction) => {
			const id =
				context === undefined
					? idFromNumber<EntryId>(idOrConversationId)
					: typeof idOrContext === "number"
						? idFromNumber<EntryId>(idOrContext)
						: undefined;
			if (id === undefined) throw new StorageRequestError("Storage.entry() requires an entry ID");
			let conversation: ConversationRecord | undefined;
			if (context !== undefined) {
				const conversationId = idFromNumber<ConversationId>(idOrConversationId);
				conversation = await this.readConversation(transaction, conversationId);
				if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
			}
			const row = await requestResult(
				transaction.objectStore(STORES.entries).get(id) as IDBRequest<EntryRow | undefined>,
			);
			if (row === undefined) return undefined;
			if (conversation !== undefined) {
				let upperEntryId = MAX_KEY;
				while (conversation.id !== row.conversationId) {
					if (conversation.parent === undefined) return undefined;
					upperEntryId = Math.min(upperEntryId, conversation.parent.at);
					conversation = await this.readParent(transaction, conversation.parent.conversationId);
				}
				if (row.id > upperEntryId) return undefined;
			}
			return { entry: row.record, commitSeq: row.commitSeq };
		});
	}

	findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		_context: Context,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
		return this.transaction([STORES.conversations, STORES.entries], "readonly", async (transaction) => {
			let conversation = await this.readConversation(transaction, conversationId);
			if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
			let upper = atOrBeforeEntryId ?? MAX_KEY;
			const index = transaction.objectStore(STORES.entries).index(INDEXES.entryHeadsByConversation);
			while (true) {
				const row = await firstCursorValue<EntryRow>(index, compoundIdRange([conversation.id], 0, upper), "prev");
				if (row !== undefined) return row.record as EntryRecord & { readonly head: EntryId };
				if (conversation.parent === undefined) return undefined;
				upper = Math.min(upper, conversation.parent.at);
				conversation = await this.readParent(transaction, conversation.parent.conversationId);
			}
		});
	}

	async scanEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<EntryRecord, Cursor>> {
		scanLimit(limit);
		const start = scanStart(query.order, cursor, "descending");
		return this.transaction([STORES.conversations, STORES.entries], "readonly", async (transaction) => {
			const values =
				start.order === "ascending"
					? await this.readEntriesAscending(transaction, query, limit, start.after)
					: await this.readEntriesDescending(transaction, query, limit, start.after);
			return page(values, limit, start.order);
		});
	}

	task(id: TaskId, _context: Context): Promise<StoredTask | undefined> {
		return this.transaction(
			STORES.tasks,
			"readonly",
			async (transaction) =>
				(await requestResult(transaction.objectStore(STORES.tasks).get(id) as IDBRequest<TaskRow | undefined>))
					?.record,
		);
	}

	async scanTasks(
		query: TaskQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<StoredTask, Cursor>> {
		scanLimit(limit);
		const start = scanStart(query.order, cursor, "ascending");
		return this.transaction(STORES.tasks, "readonly", async (transaction) => {
			const store = transaction.objectStore(STORES.tasks);
			const accept = (row: TaskRow) =>
				(query.conversationId === undefined || row.conversationId === query.conversationId) &&
				(query.kind === undefined || row.kind === query.kind) &&
				(query.status === undefined || row.status === query.status) &&
				(query.abortRequested === undefined || row.abortRequested === (query.abortRequested ? 1 : 0)) &&
				(query.background === undefined || row.background === (query.background ? 1 : 0));
			/** The index a filter selects, and the filter's value as its key prefix; none scans the store. */
			const byIndex = (name: string, value: IDBValidKey) => ({ index: store.index(name), prefix: [value] });
			const selected =
				query.status !== undefined
					? byIndex(INDEXES.tasksByStatus, query.status)
					: query.conversationId !== undefined
						? byIndex(INDEXES.tasksByConversation, query.conversationId)
						: query.kind !== undefined
							? byIndex(INDEXES.tasksByKind, query.kind)
							: query.abortRequested !== undefined
								? byIndex(INDEXES.tasksByAbortRequested, query.abortRequested ? 1 : 0)
								: query.background !== undefined
									? byIndex(INDEXES.tasksByBackground, query.background ? 1 : 0)
									: undefined;
			const rows =
				selected === undefined
					? await cursorValues<TaskRow>(
							store,
							primaryRange(start),
							start.order === "ascending" ? "next" : "prev",
							limit + 1,
							accept,
						)
					: await scanCompoundRows<TaskRow>(selected.index, selected.prefix, start, limit + 1, accept);
			return page(
				rows.map((row) => row.record),
				limit,
				start.order,
			);
		});
	}

	submission(id: SubmissionId, _context: Context): Promise<SubmissionRecord | undefined> {
		return this.transaction(
			STORES.submissions,
			"readonly",
			async (transaction) =>
				(
					await requestResult(
						transaction.objectStore(STORES.submissions).get(id) as IDBRequest<SubmissionRow | undefined>,
					)
				)?.record,
		);
	}

	async scanSubmissions(
		query: SubmissionQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<SubmissionRecord, Cursor>> {
		scanLimit(limit);
		const start = scanStart(query.order, cursor, "ascending");
		return this.transaction(STORES.submissions, "readonly", async (transaction) => {
			const store = transaction.objectStore(STORES.submissions);
			const accept = (row: SubmissionRow) =>
				(query.conversationId === undefined || row.conversationId === query.conversationId) &&
				(query.status === undefined || row.status === query.status);
			let rows: SubmissionRow[];
			if (query.status !== undefined) {
				rows = await scanCompoundRows(
					store.index(INDEXES.submissionsByStatus),
					[query.status],
					start,
					limit + 1,
					accept,
				);
			} else if (query.conversationId !== undefined) {
				rows = await scanCompoundRows(
					store.index(INDEXES.submissionsByConversation),
					[query.conversationId],
					start,
					limit + 1,
					accept,
				);
			} else {
				rows = await cursorValues<SubmissionRow>(
					store,
					primaryRange(start),
					start.order === "ascending" ? "next" : "prev",
					limit + 1,
					accept,
				);
			}
			return page(
				rows.map((row) => row.record),
				limit,
				start.order,
			);
		});
	}

	submissionByRequest(
		conversationId: ConversationId,
		requestId: string,
		_context: Context,
	): Promise<SubmissionRecord | undefined> {
		return this.transaction(STORES.submissions, "readonly", async (transaction) => {
			const row = await requestResult(
				transaction
					.objectStore(STORES.submissions)
					.index(INDEXES.submissionsByRequest)
					.get([conversationId, requestId]) as IDBRequest<SubmissionRow | undefined>,
			);
			return row?.record;
		});
	}

	findDocument(address: DocumentAddress, at: DocumentPoint, _context: Context): Promise<DocumentRecord | undefined> {
		return this.transaction(STORES.documents, "readonly", async (transaction) => {
			const row = await firstCursorValue<DocumentRow>(
				transaction.objectStore(STORES.documents).index(INDEXES.documentsByAddress),
				keyRanges().bound([...addressPrefix(address), 0, 0], [...addressPrefix(address), MAX_KEY, MAX_KEY]),
				"prev",
				(value) => isAliveAt(value.record, at),
			);
			return row?.record;
		});
	}

	document(id: DocumentId, at: DocumentPoint, _context: Context): Promise<StoredDocument | undefined> {
		return this.transaction([STORES.documents, STORES.documentRevisions], "readonly", (transaction) =>
			materializeDocument(transaction, id, at),
		);
	}

	async scanDocuments(
		query: DocumentQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<DocumentRecord, Cursor>> {
		scanLimit(limit);
		const after = cursorId<DocumentId>(cursor);
		return this.transaction(STORES.documents, "readonly", async (transaction) => {
			const scope = scopeColumns(query.scope);
			const store = transaction.objectStore(STORES.documents);
			const index =
				query.kind === undefined
					? store.index(INDEXES.documentsByScope)
					: store.index(INDEXES.documentsByScopeKind);
			const prefix: readonly IDBValidKey[] =
				query.kind === undefined ? [scope.scopeKind, scope.ownerId] : [scope.scopeKind, scope.ownerId, query.kind];
			const rows = await cursorValues<DocumentRow>(
				index,
				compoundIdRange(prefix, after ?? 0, MAX_KEY, after !== undefined),
				"next",
				limit + 1,
				(row) => isAliveAt(row.record, query.at),
			);
			return page(
				rows.map((row) => row.record),
				limit,
			);
		});
	}

	close(_context: Context): Promise<void> {
		if (this.closing === undefined) {
			this.closed = true;
			this.closing = this.closeDatabase();
		}
		return this.closing;
	}

	private async closeDatabase(): Promise<void> {
		if (this.activeOperations > 0) {
			await new Promise<void>((resolve) => {
				this.operationsDrained = resolve;
			});
		}
		this.database.close();
	}

	private async transaction<T>(
		stores: string | readonly string[],
		mode: IDBTransactionMode,
		operation: (transaction: IDBTransaction) => Promise<T>,
	): Promise<T> {
		this.assertOpen();
		this.activeOperations++;
		try {
			const transaction = this.database.transaction(stores, mode);
			const done = transactionResult(transaction);
			try {
				const value = await operation(transaction);
				await done;
				return value;
			} catch (error) {
				try {
					transaction.abort();
				} catch {
					// It may already have aborted or committed.
				}
				try {
					await done;
				} catch {
					// Preserve the operation failure.
				}
				throw error;
			}
		} finally {
			if (--this.activeOperations === 0) this.operationsDrained?.();
		}
	}

	/** A fork's parent conversation: committed before the fork, so its absence is a damaged database. */
	private async readParent(transaction: IDBTransaction, id: ConversationId): Promise<ConversationRecord> {
		const parent = await this.readConversation(transaction, id);
		if (parent === undefined) throw new Error(`Missing parent conversation: ${id}`);
		return parent;
	}

	private async readConversation(
		transaction: IDBTransaction,
		id: ConversationId,
	): Promise<ConversationRecord | undefined> {
		return (
			await requestResult(
				transaction.objectStore(STORES.conversations).get(id) as IDBRequest<ConversationRow | undefined>,
			)
		)?.record;
	}

	private async readEntriesDescending(
		transaction: IDBTransaction,
		query: EntryQuery,
		limit: number,
		after: number | undefined,
	): Promise<EntryRecord[]> {
		let conversation = await this.readConversation(transaction, query.conversationId);
		if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
		let upper = query.maxEntryId ?? MAX_KEY;
		if (after !== undefined) upper = Math.min(upper, after - 1);
		const minimum = query.minEntryId ?? 0;
		const values: EntryRecord[] = [];
		const index = transaction.objectStore(STORES.entries).index(INDEXES.entriesByConversation);
		while (true) {
			if (upper >= minimum) {
				const rows = await cursorValues<EntryRow>(
					index,
					compoundIdRange([conversation.id], minimum, upper),
					"prev",
					limit + 1 - values.length,
				);
				values.push(...rows.map((row) => row.record));
			}
			if (values.length > limit || conversation.parent === undefined) break;
			upper = Math.min(upper, conversation.parent.at);
			if (upper < minimum) break;
			conversation = await this.readParent(transaction, conversation.parent.conversationId);
		}
		return values;
	}

	private async readEntriesAscending(
		transaction: IDBTransaction,
		query: EntryQuery,
		limit: number,
		after: number | undefined,
	): Promise<EntryRecord[]> {
		const segments: { readonly conversationId: ConversationId; readonly upper: number }[] = [];
		let conversation = await this.readConversation(transaction, query.conversationId);
		if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
		let upper = query.maxEntryId ?? MAX_KEY;
		const requestedMinimum = query.minEntryId ?? 0;
		while (true) {
			segments.push({ conversationId: conversation.id, upper });
			if (conversation.parent === undefined) break;
			upper = Math.min(upper, conversation.parent.at);
			if (upper < requestedMinimum) break;
			conversation = await this.readParent(transaction, conversation.parent.conversationId);
		}
		const minimum = after === undefined ? requestedMinimum : Math.max(requestedMinimum, after + 1);
		const values: EntryRecord[] = [];
		const index = transaction.objectStore(STORES.entries).index(INDEXES.entriesByConversation);
		for (const segment of segments.reverse()) {
			if (segment.upper < minimum) continue;
			const rows = await cursorValues<EntryRow>(
				index,
				compoundIdRange([segment.conversationId], minimum, segment.upper),
				"next",
				limit + 1 - values.length,
			);
			values.push(...rows.map((row) => row.record));
			if (values.length > limit) break;
		}
		return values;
	}

	private assertOpen(): void {
		if (this.closed) throw new Error("IndexedDbStorage is closed");
	}
}

export type { IndexedDbStorageOptions };
