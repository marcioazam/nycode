import { apply, type Op } from "@nycode/chord/delta";
import { StorageRequestError } from "../../errors.ts";
import type { DocumentCreate, DocumentId, DocumentRecord, Id, JsonObject, Seq } from "../../types.ts";
import { isAliveAt, isCurrentOnly } from "../document-rules.ts";
import type { DocumentAddress, DocumentPoint, StorageWrite, StoredDocument } from "../types.ts";
import { addressKey, addressParts, addressPrefix } from "./addresses.ts";
import { compoundIdRange, cursorValues, firstCursorValue, keyRanges, requestResult } from "./requests.ts";
import {
	type ConversationRow,
	type DocumentAction,
	type DocumentRow,
	type EntryRow,
	INDEXES,
	MAX_KEY,
	type RecordIdRow,
	type RevisionRow,
	STORES,
	type SubmissionRow,
	type TableName,
	type TaskRow,
} from "./schema.ts";

// The writes of one commit inside its IndexedDB transaction: ID claims, document actions and copies, table rows,
// and reading a document incarnation's value back from its revisions.

export async function materializeDocument(
	transaction: IDBTransaction,
	id: DocumentId,
	at: DocumentPoint,
): Promise<StoredDocument | undefined> {
	const record = (
		await requestResult(transaction.objectStore(STORES.documents).get(id) as IDBRequest<DocumentRow | undefined>)
	)?.record;
	if (record === undefined) return undefined;
	if (at !== "current" && isCurrentOnly(record)) {
		throw new StorageRequestError(`Document ${id} does not retain historical content`);
	}
	if (!isAliveAt(record, at)) return undefined;
	const upper = at === "current" ? MAX_KEY : at;
	const revisions = transaction.objectStore(STORES.documentRevisions);
	const base = await firstCursorValue<RevisionRow>(
		revisions.index(INDEXES.documentRevisionsByKind),
		keyRanges().bound([id, "base", 0], [id, "base", upper]),
		"prev",
	);
	if (base === undefined || base.kind !== "base") throw new Error(`Document ${id} is missing a required base`);
	let value = base.content as JsonObject;
	const tail =
		base.seq >= upper
			? []
			: await cursorValues<RevisionRow>(
					revisions,
					keyRanges().bound([id, base.seq], [id, upper], true),
					"next",
					MAX_KEY,
				);
	for (const revision of tail) {
		if (revision.kind !== "delta" || revision.version !== base.version) {
			throw new Error(`Document ${id} crosses a stored version boundary without a base`);
		}
		value = apply(value, revision.content as readonly Op[]) as JsonObject;
	}
	return { record, version: base.version, value, deltasSinceBase: tail.length };
}

export async function checkGlobalIds(transaction: IDBTransaction, writes: readonly StorageWrite[]): Promise<void> {
	const store = transaction.objectStore(STORES.recordIds);
	const claimed = new Map<Id<string>, TableName>();
	for (const write of writes) {
		if (write.type === "document.change" || write.type === "document.retire") continue;
		const document = write.type === "document.create" || write.type === "document.copy";
		const table: TableName = document ? "document" : write.type;
		const id = document ? write.record.id : write.value.id;
		const existing = (await requestResult(store.get(id) as IDBRequest<RecordIdRow | undefined>))?.recordType;
		const earlier = claimed.get(id);
		if (table === "conversation" || table === "entry" || table === "document") {
			if (existing !== undefined) throw new Error(`ID ${id} already belongs to ${existing}`);
			if (earlier !== undefined) throw new Error(`ID ${id} is written more than once`);
		} else {
			if (existing !== undefined && existing !== table) throw new Error(`ID ${id} already belongs to ${existing}`);
			if (earlier !== undefined && earlier !== table) throw new Error(`ID ${id} is written as two record types`);
		}
		claimed.set(id, table);
	}
}

export function prepareDocumentActions(writes: readonly StorageWrite[]): Map<DocumentId, DocumentAction> {
	const actions = new Map<DocumentId, DocumentAction>();
	for (const write of writes) {
		if (
			write.type !== "document.create" &&
			write.type !== "document.copy" &&
			write.type !== "document.change" &&
			write.type !== "document.retire"
		) {
			continue;
		}
		const id = write.type === "document.create" || write.type === "document.copy" ? write.record.id : write.id;
		let action = actions.get(id);
		if (action === undefined) {
			action = { retire: false };
			actions.set(id, action);
		}
		switch (write.type) {
			case "document.create":
				if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
					throw new Error(`Document ${id} has more than one content command`);
				}
				action.create = write.record;
				action.content = write.content;
				break;
			case "document.copy":
				if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
					throw new Error(`Document ${id} has more than one content command`);
				}
				action.create = write.record;
				action.copy = write.source;
				break;
			case "document.change":
				if (action.content !== undefined || action.copy !== undefined) {
					throw new Error(`Document ${id} has more than one content command`);
				}
				action.content = write.content;
				break;
			case "document.retire":
				if (action.retire) throw new Error(`Document ${id} is retired more than once`);
				action.retire = true;
				break;
		}
	}
	return actions;
}

export async function checkDocumentActions(
	transaction: IDBTransaction,
	actions: ReadonlyMap<DocumentId, DocumentAction>,
): Promise<void> {
	const documents = transaction.objectStore(STORES.documents);
	const revisions = transaction.objectStore(STORES.documentRevisions);
	const liveCounts = new Map<string, number>();
	for (const [id, action] of actions) {
		if (action.copy !== undefined && actions.has(action.copy.id)) {
			throw new Error(`Document copy ${id} source is changed in the copy batch`);
		}
		const existing = (await requestResult(documents.get(id) as IDBRequest<DocumentRow | undefined>))?.record;
		const record = action.create ?? existing;
		if (record === undefined) throw new Error(`Unknown document: ${id}`);
		if (action.create !== undefined && existing !== undefined) throw new Error(`Document ${id} already exists`);
		if (existing?.retiredAt !== undefined) throw new Error(`Document ${id} is retired`);
		if (action.content?.kind === "delta") {
			const previous = await firstCursorValue<RevisionRow>(revisions, compoundIdRange([id], 0, MAX_KEY), "prev");
			if (previous === undefined) throw new Error(`Document ${id} delta has no base`);
			if (previous.version !== action.content.version) {
				throw new Error(`Document ${id} version transition requires a base`);
			}
		}
		const key = addressKey(record);
		let live = liveCounts.get(key);
		if (live === undefined) live = (await currentDocumentId(transaction, record)) === undefined ? 0 : 1;
		if (action.retire && existing !== undefined) live--;
		if (action.create !== undefined && !action.retire) live++;
		liveCounts.set(key, live);
	}
	for (const live of liveCounts.values()) {
		if (live > 1) throw new Error("Document address already has a current incarnation");
	}
}

export async function currentDocumentId(
	transaction: IDBTransaction,
	address: DocumentAddress | DocumentCreate | DocumentRecord,
): Promise<DocumentId | undefined> {
	const row = await firstCursorValue<DocumentRow>(
		transaction.objectStore(STORES.documents).index(INDEXES.documentsByAddress),
		keyRanges().bound([...addressPrefix(address), 0, 0], [...addressPrefix(address), MAX_KEY, MAX_KEY]),
		"prev",
		(value) => value.retiredAt === undefined,
	);
	return row?.id;
}

export async function claimId(transaction: IDBTransaction, id: Id<string>, recordType: TableName): Promise<void> {
	await requestResult(transaction.objectStore(STORES.recordIds).put({ id, recordType } satisfies RecordIdRow));
}

export async function applyTableWrite(transaction: IDBTransaction, write: StorageWrite, seq: Seq): Promise<void> {
	switch (write.type) {
		case "conversation":
			await claimId(transaction, write.value.id, "conversation");
			await requestResult(
				transaction.objectStore(STORES.conversations).add({
					id: write.value.id,
					...(write.value.owner === undefined
						? {}
						: {
								ownerConversationId: write.value.owner.conversationId,
								ownerTaskId: write.value.owner.taskId,
							}),
					record: write.value,
				} satisfies ConversationRow),
			);
			break;
		case "entry":
			await claimId(transaction, write.value.id, "entry");
			await requestResult(
				transaction.objectStore(STORES.entries).add({
					id: write.value.id,
					conversationId: write.value.conversationId,
					...(write.value.head === undefined ? {} : { headConversationId: write.value.conversationId }),
					commitSeq: seq,
					record: write.value,
				} satisfies EntryRow),
			);
			break;
		case "task":
			await claimId(transaction, write.value.id, "task");
			await requestResult(
				transaction.objectStore(STORES.tasks).put({
					id: write.value.id,
					conversationId: write.value.conversationId,
					kind: write.value.kind,
					status: write.value.state.status,
					abortRequested: write.value.abortRequested ? 1 : 0,
					background: write.value.background ? 1 : 0,
					record: write.value,
				} satisfies TaskRow),
			);
			break;
		case "submission":
			await claimId(transaction, write.value.id, "submission");
			await requestResult(
				transaction.objectStore(STORES.submissions).put({
					id: write.value.id,
					conversationId: write.value.conversationId,
					...(write.value.requestId === undefined ? {} : { requestId: write.value.requestId }),
					status: write.value.status,
					record: write.value,
				} satisfies SubmissionRow),
			);
			break;
		case "document.create":
		case "document.copy":
		case "document.change":
		case "document.retire":
			break;
	}
}

/** Resolve each copy to a base of its source's state before this batch, which may not change the source. */
export async function resolveCopies(
	transaction: IDBTransaction,
	actions: Map<DocumentId, DocumentAction>,
): Promise<void> {
	for (const [id, action] of actions) {
		const { copy, create } = action;
		// Staging sets a copy's creation with its source.
		if (copy === undefined || create === undefined) continue;
		try {
			const stored = await materializeDocument(transaction, copy.id, copy.at);
			if (stored === undefined) throw new Error(`Fork source document ${copy.id} cannot be read`);
			if (
				stored.record.scope.kind !== "conversation" ||
				create.scope.kind !== "conversation" ||
				stored.record.kind !== create.kind ||
				stored.record.key !== create.key ||
				stored.record.history !== create.history ||
				stored.record.fork !== create.fork
			) {
				throw new Error(`Fork source document ${copy.id} does not match the copied record`);
			}
			action.content = { kind: "base", version: stored.version, value: stored.value };
		} catch (error) {
			throw new Error(`Document copy ${id} was rejected`, { cause: error });
		}
	}
}

export async function applyDocumentActions(
	transaction: IDBTransaction,
	actions: ReadonlyMap<DocumentId, DocumentAction>,
	seq: Seq,
): Promise<void> {
	const documents = transaction.objectStore(STORES.documents);
	const revisions = transaction.objectStore(STORES.documentRevisions);
	for (const [id, action] of actions) {
		// Copies are resolved to their content by `resolveCopies()`.
		const content = action.content;
		let record: DocumentRecord;
		if (action.create !== undefined) {
			record = {
				...action.create,
				createdAt: seq,
				...(action.retire ? { retiredAt: seq } : {}),
			};
			const parts = addressParts(record);
			await claimId(transaction, id, "document");
			await requestResult(
				documents.add({
					id,
					...parts,
					createdAt: seq,
					...(action.retire ? { retiredAt: seq } : {}),
					record,
				} satisfies DocumentRow),
			);
		} else {
			record = (await requestResult(documents.get(id) as IDBRequest<DocumentRow>)).record;
		}

		if (content !== undefined) {
			if (content.kind === "base" && isCurrentOnly(record)) {
				await requestResult(revisions.delete(compoundIdRange([id], 0, MAX_KEY)));
			}
			await requestResult(
				revisions.add({
					documentId: id,
					seq,
					kind: content.kind,
					version: content.version,
					content: content.kind === "base" ? content.value : content.ops,
				} satisfies RevisionRow),
			);
		}

		if (action.retire) {
			if (action.create === undefined) {
				record = { ...record, retiredAt: seq };
				const row = await requestResult(documents.get(id) as IDBRequest<DocumentRow | undefined>);
				if (row === undefined) throw new Error(`Unknown document: ${id}`);
				await requestResult(documents.put({ ...row, retiredAt: seq, record } satisfies DocumentRow));
			}
			if (isCurrentOnly(record)) {
				await requestResult(revisions.delete(compoundIdRange([id], 0, MAX_KEY)));
			}
		}
	}
}
