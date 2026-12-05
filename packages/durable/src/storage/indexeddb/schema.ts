import type { Op } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import type {
	ConversationId,
	ConversationRecord,
	DocumentCreate,
	DocumentId,
	DocumentRecord,
	EntryId,
	EntryRecord,
	JsonObject,
	Seq,
	SubmissionId,
	SubmissionRecord,
	TaskId,
	TaskRecord,
} from "../../types.ts";
import type { DocumentContent, StorageWrite } from "../types.ts";

// The IndexedDB layout of a Durable database: its version, object stores, indexes, row shapes, and how a new
// database is created.

export const DATABASE_VERSION = 1;
export const MAX_KEY = Number.MAX_SAFE_INTEGER;
export const META_KEY = "state";

export const STORES = {
	meta: "meta",
	recordIds: "record_ids",
	conversations: "conversations",
	entries: "entries",
	tasks: "tasks",
	submissions: "submissions",
	documents: "documents",
	documentRevisions: "document_revisions",
} as const;

export const ALL_STORES = Object.values(STORES);

export const INDEXES = {
	conversationsByOwnerConversation: "conversations_by_owner_conversation",
	conversationsByOwnerTask: "conversations_by_owner_task",
	entriesByConversation: "entries_by_conversation",
	entryHeadsByConversation: "entry_heads_by_conversation",
	tasksByStatus: "tasks_by_status",
	tasksByConversation: "tasks_by_conversation",
	tasksByKind: "tasks_by_kind",
	tasksByAbortRequested: "tasks_by_abort_requested",
	tasksByBackground: "tasks_by_background",
	submissionsByRequest: "submissions_by_request",
	submissionsByConversation: "submissions_by_conversation",
	submissionsByStatus: "submissions_by_status",
	documentsByAddress: "documents_by_address",
	documentsByScope: "documents_by_scope",
	documentsByScopeKind: "documents_by_scope_kind",
	documentRevisionsByKind: "document_revisions_by_kind",
} as const;

export type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;
export type TableName = "conversation" | "entry" | "task" | "submission" | "document";
export type DocumentAction = {
	create?: DocumentCreate;
	copy?: Extract<StorageWrite, { readonly type: "document.copy" }>["source"];
	content?: DocumentContent;
	retire: boolean;
};
export type ScopeColumns = {
	readonly scopeKind: DocumentRecord["scope"]["kind"];
	readonly ownerId: number;
};
export type MetaRow = { readonly key: typeof META_KEY; readonly nextId: number; readonly nextSeq: number };
export type RecordIdRow = { readonly id: number; readonly recordType: TableName };
export type ConversationRow = {
	readonly id: ConversationId;
	readonly ownerConversationId?: ConversationId;
	readonly ownerTaskId?: TaskId;
	readonly record: ConversationRecord;
};
export type EntryRow = {
	readonly id: EntryId;
	readonly conversationId: ConversationId;
	readonly headConversationId?: ConversationId;
	readonly commitSeq: Seq;
	readonly record: EntryRecord;
};
export type TaskRow = {
	readonly id: TaskId;
	readonly conversationId: ConversationId;
	readonly kind: string;
	readonly status: StoredTask["state"]["status"];
	readonly abortRequested: 0 | 1;
	readonly background: 0 | 1;
	readonly record: StoredTask;
};
export type SubmissionRow = {
	readonly id: SubmissionId;
	readonly conversationId: ConversationId;
	readonly requestId?: string;
	readonly status: SubmissionRecord["status"];
	readonly record: SubmissionRecord;
};
export type DocumentRow = {
	readonly id: DocumentId;
	readonly kind: string;
	readonly family: 0 | 1;
	readonly keyValue: string;
	readonly scopeKind: DocumentRecord["scope"]["kind"];
	readonly ownerId: number;
	readonly createdAt: Seq;
	readonly retiredAt?: Seq;
	readonly record: DocumentRecord;
};
export type RevisionRow = {
	readonly documentId: DocumentId;
	readonly seq: Seq;
	readonly kind: DocumentContent["kind"];
	readonly version: number;
	readonly content: JsonObject | readonly Op[];
};

export function createSchema(database: IDBDatabase): void {
	const meta = database.createObjectStore(STORES.meta, { keyPath: "key" });
	meta.add({ key: META_KEY, nextId: 2, nextSeq: 1 } satisfies MetaRow);
	database.createObjectStore(STORES.recordIds, { keyPath: "id" });

	const conversations = database.createObjectStore(STORES.conversations, { keyPath: "id" });
	conversations.createIndex(INDEXES.conversationsByOwnerConversation, ["ownerConversationId", "id"]);
	conversations.createIndex(INDEXES.conversationsByOwnerTask, ["ownerTaskId", "id"]);

	const entries = database.createObjectStore(STORES.entries, { keyPath: "id" });
	entries.createIndex(INDEXES.entriesByConversation, ["conversationId", "id"]);
	entries.createIndex(INDEXES.entryHeadsByConversation, ["headConversationId", "id"]);

	const tasks = database.createObjectStore(STORES.tasks, { keyPath: "id" });
	tasks.createIndex(INDEXES.tasksByStatus, ["status", "id"]);
	tasks.createIndex(INDEXES.tasksByConversation, ["conversationId", "id"]);
	tasks.createIndex(INDEXES.tasksByKind, ["kind", "id"]);
	tasks.createIndex(INDEXES.tasksByAbortRequested, ["abortRequested", "id"]);
	tasks.createIndex(INDEXES.tasksByBackground, ["background", "id"]);

	const submissions = database.createObjectStore(STORES.submissions, { keyPath: "id" });
	submissions.createIndex(INDEXES.submissionsByRequest, ["conversationId", "requestId"]);
	submissions.createIndex(INDEXES.submissionsByConversation, ["conversationId", "id"]);
	submissions.createIndex(INDEXES.submissionsByStatus, ["status", "id"]);

	const documents = database.createObjectStore(STORES.documents, { keyPath: "id" });
	documents.createIndex(INDEXES.documentsByAddress, [
		"kind",
		"scopeKind",
		"ownerId",
		"family",
		"keyValue",
		"createdAt",
		"id",
	]);
	documents.createIndex(INDEXES.documentsByScope, ["scopeKind", "ownerId", "id"]);
	documents.createIndex(INDEXES.documentsByScopeKind, ["scopeKind", "ownerId", "kind", "id"]);

	const revisions = database.createObjectStore(STORES.documentRevisions, { keyPath: ["documentId", "seq"] });
	revisions.createIndex(INDEXES.documentRevisionsByKind, ["documentId", "kind", "seq"]);
}
