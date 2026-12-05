import type { Op } from "@nycode/chord/delta";
import type { DocumentCreate, DocumentId, DocumentRecord, Seq } from "../../types.ts";
import type { DocumentAddress, DocumentContent } from "../types.ts";

// MemoryStorage's document indexes: map keys for scopes and addresses, and the delta runs a read folds.

export type DocumentRevision = DocumentContent & { readonly seq: Seq };

export function* documentDeltaBatches(
	id: DocumentId,
	version: number,
	revisions: readonly DocumentRevision[],
	start: number,
): Generator<readonly Op[]> {
	for (let index = start; index < revisions.length; index++) {
		const revision = revisions[index];
		if (revision?.kind !== "delta" || revision.version !== version) {
			throw new Error(`Document ${id} crosses a stored version boundary without a base`);
		}
		yield revision.ops;
	}
}

export const scopeKey = (scope: DocumentRecord["scope"]): string => {
	switch (scope.kind) {
		case "session":
			return JSON.stringify(["session"]);
		case "conversation":
			return JSON.stringify(["conversation", scope.conversationId]);
		case "task":
			return JSON.stringify(["task", scope.taskId]);
	}
};

export const addressKey = (address: DocumentAddress): string =>
	JSON.stringify([
		address.kind,
		scopeKey(address.scope),
		address.key === undefined ? ["singleton"] : ["family", address.key],
	]);

export const recordAddressKey = (record: DocumentRecord | DocumentCreate): string =>
	addressKey({ kind: record.kind, scope: record.scope, key: record.key });
