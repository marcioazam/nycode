// What a staged document writes and publishes, decided before Storage admission, and its adoption after Storage.

import type { DocumentCommitChange } from "../../storage/types.ts";
import type { DocumentRecord, Seq } from "../../types.ts";
import { NO_OPERATIONS } from "./held-commits.ts";
import type { TransactionState } from "./state.ts";
import type { AdoptedDocuments, DocumentEntry, DocumentPlan } from "./types.ts";

/** Plan of one staged document: its record, content write, and prepared change. Retirement is decided later. */
export function planDocument(document: DocumentEntry): DocumentPlan | undefined {
	const target = document.target;
	if (target === undefined) return undefined;
	const plan = { addressId: document.addressId, retire: document.retireOnCommit };
	switch (target.kind) {
		case "created": {
			const prepared = document.prepared!;
			const { record, version, tracker } = target;
			const content = { version, kind: "base", value: prepared.value } as const;
			return {
				...plan,
				kind: "new",
				record,
				content: { type: "document.create", record, content },
				change: { tracker, prepared, version },
			};
		}
		case "fork-copy":
			return {
				...plan,
				kind: "new",
				record: target.record,
				content: { type: "document.copy", record: target.record, source: target.source },
			};
		case "retire-only":
			return { ...plan, kind: "committed", record: target.record };
		case "loaded": {
			const loaded = target.document;
			const definition = document.definition!;
			const prepared = document.prepared!;
			const version = definition.version;
			const id = loaded.record.id;
			// A version change stores a base even without operations; otherwise only a change stores a delta.
			const content =
				loaded.storedVersion < version
					? ({ type: "document.change", id, content: { version, kind: "base", value: prepared.value } } as const)
					: prepared.ops.length > 0
						? ({ type: "document.change", id, content: { version, kind: "delta", ops: prepared.ops } } as const)
						: undefined;
			const change = {
				tracker: loaded.tracker,
				prepared,
				version,
				loaded,
				definition,
			};
			return {
				...plan,
				kind: "committed",
				record: loaded.record,
				change,
				...(content === undefined ? {} : { content }),
			};
		}
	}
}

/**
 * Whether adoption publishes the plan: every creation, copy, and retirement, and a loaded incarnation that writes
 * content, which includes a migration-only base so observers of the older shape receive the new value.
 */
export function publishes(plan: DocumentPlan): boolean {
	return plan.retire || plan.change?.loaded === undefined || plan.content !== undefined;
}

/** Adopt every prepared change by pointer swap after Storage success and describe the publication. */
export function adopt(s: TransactionState, seq: Seq): AdoptedDocuments {
	const publications: DocumentCommitChange[] = [];
	// Only when the commit stored held changes: then what Storage got differs from what memory adopted.
	let stored: DocumentCommitChange[] | undefined;
	for (const plan of s.plans) {
		const committed = plan.kind === "committed";
		let record: DocumentRecord = plan.kind === "committed" ? plan.record : { ...plan.record, createdAt: seq };
		if (plan.retire) record = { ...record, retiredAt: seq };
		const change = plan.change;
		if (change !== undefined) {
			const { tracker, prepared, loaded, version } = change;
			// A new incarnation is adopted unless it retires in the same commit; a loaded one only when it changed.
			if (loaded === undefined ? !plan.retire : prepared.ops.length > 0) tracker.adopt(prepared);
			else prepared.abort();
			if (loaded !== undefined) {
				if (loaded.storedVersion < version) loaded.storedVersion = version;
				if (plan.content?.type === "document.change") {
					if (plan.content.content.kind === "base") loaded.deltasSinceBase = 0;
					else loaded.deltasSinceBase++;
				}
			} else if (!plan.retire) {
				s.host.install({
					addressId: plan.addressId,
					record,
					storedVersion: version,
					valueVersion: version,
					deltasSinceBase: 0,
					tracker,
				});
			}
		}
		if (plan.retire && committed) s.host.evict(plan.addressId, record.id);
		const publication = describe(plan, record);
		if (publication === undefined) continue;
		const held = plan.held;
		if (held === undefined) {
			publications.push(publication);
			stored?.push(publication);
			continue;
		}
		stored ??= [...publications];
		if (held.observed) publications.push(publication);
		// Only a document change of a loaded incarnation carries held operations; a retirement is published alone.
		stored.push(
			publication.type === "document" && publication.kind === "change"
				? { ...publication, ops: held.ops }
				: publication,
		);
	}
	return { observed: publications, stored: stored ?? publications };
}

/** The publication of one adopted plan, if it publishes (`publishes()`), with `record` as committed. */
function describe(plan: DocumentPlan, record: DocumentRecord): DocumentCommitChange | undefined {
	const conversationId = plan.conversationId;
	if (plan.retire) return { type: "document", kind: "retire", record, conversationId };
	if (plan.content?.type === "document.copy") {
		return { type: "document.copy", record, conversationId: conversationId!, source: plan.content.source };
	}
	const change = plan.change;
	if (change === undefined || !publishes(plan)) return undefined;
	const ops = change.loaded === undefined ? NO_OPERATIONS : change.prepared.ops;
	return {
		type: "document",
		kind: "change",
		record,
		conversationId,
		version: change.version,
		value: change.prepared.value,
		ops,
	};
}
