import type { DocumentCreate, DocumentRecord, Id } from "../../types.ts";
import type { DocumentAddress, StorageWrite } from "../types.ts";
import type { ScopeColumns } from "./schema.ts";

// A document address as IndexedDB index columns, and the record ID a write claims.

export const scopeColumns = (scope: DocumentRecord["scope"]): ScopeColumns => {
	switch (scope.kind) {
		case "session":
			return { scopeKind: "session", ownerId: 0 };
		case "conversation":
			return { scopeKind: "conversation", ownerId: scope.conversationId };
		case "task":
			return { scopeKind: "task", ownerId: scope.taskId };
	}
};

export const addressParts = (address: DocumentAddress | DocumentCreate | DocumentRecord) => {
	const scope = scopeColumns(address.scope);
	return {
		kind: address.kind,
		...scope,
		family: address.key === undefined ? (0 as const) : (1 as const),
		keyValue: address.key ?? "",
	};
};

export const addressPrefix = (address: DocumentAddress | DocumentCreate | DocumentRecord): readonly IDBValidKey[] => {
	const parts = addressParts(address);
	return [parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue];
};

export const addressKey = (address: DocumentAddress | DocumentCreate | DocumentRecord): string =>
	JSON.stringify(addressPrefix(address));

export const writeId = (write: StorageWrite): Id<string> | undefined => {
	switch (write.type) {
		case "conversation":
		case "entry":
		case "task":
		case "submission":
			return write.value.id;
		case "document.create":
		case "document.copy":
			return write.record.id;
		case "document.change":
		case "document.retire":
			return undefined;
	}
};
