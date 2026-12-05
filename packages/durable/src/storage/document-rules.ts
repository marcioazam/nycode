import type { DocumentCreate, DocumentRecord } from "../types.ts";
import type { DocumentPoint } from "./types.ts";

// Rules of the storage contract for document records, the same in every backend.

/** Whether a document incarnation is alive at `at`: created at or before it, and not retired by then. */
export const isAliveAt = (record: DocumentRecord, at: DocumentPoint): boolean => {
	if (at === "current") return record.retiredAt === undefined;
	return record.createdAt <= at && (record.retiredAt === undefined || at < record.retiredAt);
};

/** Whether a document keeps only its current state: its revisions go at each new base and at retirement. */
export const isCurrentOnly = (record: DocumentRecord | DocumentCreate): boolean =>
	record.scope.kind !== "conversation" || record.history === "latest";
