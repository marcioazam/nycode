// A Transaction's part in deferred commits (`CommitPersistence`): what it holds in memory, takes back, and writes.
import type { Op } from "@nycode/chord/delta";
import type { DocumentCommitChange, DocumentContent, StorageWrite } from "../../storage/types.ts";
import type { DocumentId, JsonObject } from "../../types.ts";
import { documentKey, incarnationKey, scopeKey, tableKeys } from "../keys.ts";
import type { TransactionState } from "./state.ts";
import type { HeldDocument, LoadedDocument } from "./types.ts";

/** No operations: a change that adds nothing to a hold, and a retirement's. */
export const NO_OPERATIONS: readonly Op[] = [];

/**
 * What a deferred commit holds in memory instead of storing (`CommitPersistence`), each changed incarnation with its
 * operations and whether they selected a base; `undefined` when the commit must be stored. It may be held only when
 * every write changes an existing `latest`, `initial`-fork conversation document at its stored version.
 */
export function holdable(
	s: TransactionState,
): { readonly loaded: LoadedDocument; readonly ops: readonly Op[]; readonly base: boolean }[] | undefined {
	if (s.writes.some((write) => write.type !== "document.change")) return undefined;
	const held = [];
	for (const plan of s.plans) {
		const { content, change } = plan;
		if (content === undefined && !plan.retire) continue;
		if (plan.retire || change?.loaded === undefined || content?.type !== "document.change") return undefined;
		const { loaded, prepared, version } = change;
		const record = loaded.record;
		if (record.scope.kind !== "conversation" || record.history !== "latest" || record.fork !== "initial") {
			return undefined;
		}
		// A migration stores a base at once.
		if (loaded.storedVersion !== version) return undefined;
		held.push({ loaded, ops: prepared.ops, base: content.content.kind === "base" });
	}
	return held;
}

/**
 * Adopt a held commit (`holdable()`) in memory only. Trackers advance by pointer swap; stored versions and delta counts
 * stay, as nothing was stored. Returns its publication for the Session's own observers.
 */
export function adoptHeld(s: TransactionState): DocumentCommitChange[] {
	const publications: DocumentCommitChange[] = [];
	for (const plan of s.plans) {
		// Every plan of a held commit changes or reads a loaded incarnation (`holdable()`).
		const { tracker, prepared, version, loaded } = plan.change!;
		if (prepared.ops.length === 0) {
			prepared.abort();
			continue;
		}
		tracker.adopt(prepared);
		const record = loaded!.record;
		const conversationId = plan.conversationId;
		publications.push({
			type: "document",
			kind: "change",
			record,
			conversationId,
			version,
			value: prepared.value,
			ops: prepared.ops,
		});
	}
	return publications;
}

/**
 * Store the held changes of every incarnation this commit reads or writes in front of its own, so a stored document
 * never misses an operation its later ones build on. Called right before Storage admission, after every fallible
 * step, because it empties the holds: a failure earlier keeps them. Returns the holds it took.
 */
export function takeHeld<H extends HeldDocument>(s: TransactionState, held: (id: DocumentId) => H | undefined): H[] {
	const taken: H[] = [];
	for (const plan of s.plans) {
		// A new incarnation holds nothing yet.
		if (plan.kind === "new") continue;
		const hold = held(plan.record.id);
		if (hold === undefined) continue;
		taken.push(hold);
		const own = plan.content?.type === "document.change" ? plan.content : undefined;
		const change = plan.change;
		const value = change?.prepared.value ?? hold.loaded.tracker.value;
		const stored = storeHeld(hold, change?.prepared.ops ?? NO_OPERATIONS, value, hold.loaded.valueVersion);
		// A base this commit selected or must write covers what was held.
		const content = own?.content.kind === "base" ? own.content : stored.content;
		const write = { type: "document.change", id: plan.record.id, content } as const;
		if (own !== undefined) s.writes[s.writes.indexOf(own)] = write;
		else insertBeforeRetirement(s, write);
		if (!plan.retire) plan.held = { ops: stored.ops, observed: own !== undefined };
		plan.content = write;
		// Held documents are conversation documents; one this commit only read has no owner resolved yet.
		if (plan.record.scope.kind === "conversation") plan.conversationId = plan.record.scope.conversationId;
	}
	return taken;
}

/**
 * The keys this commit writes, once settled (and after `takeHeld()`), for the Session's unpublished write set: its table
 * records, and the address and incarnation of every document it creates, changes, or retires, with the scope of every
 * incarnation it creates or retires.
 */
export function writeKeys(s: TransactionState): string[] {
	const keys: string[] = [];
	tableKeys(s.writes, keys);
	for (const plan of s.plans) {
		if (plan.content === undefined && !plan.retire) continue;
		keys.push(documentKey(plan.addressId), incarnationKey(plan.record.id));
		if (plan.retire || plan.kind === "new") keys.push(scopeKey(plan.record.scope));
	}
	return keys;
}

/** Stage a content write for an incarnation, before its retirement when it retires. */
function insertBeforeRetirement(
	s: TransactionState,
	write: Extract<StorageWrite, { readonly type: "document.change" }>,
): void {
	const at = s.writes.findIndex((candidate) => candidate.type === "document.retire" && candidate.id === write.id);
	if (at < 0) s.writes.push(write);
	else s.writes.splice(at, 0, write);
}

/**
 * Take a hold's changes after `ops`, a commit's own on top of them, as one stored content for an incarnation now at
 * `value`, and the operations a reader of the stored state applies to reach it: the folded ones, or a root replacement
 * after the queue overflowed, which stores a base, as does a hold whose commits selected one.
 */
export function storeHeld(
	hold: HeldDocument,
	ops: readonly Op[],
	value: JsonObject,
	version: number,
): { readonly content: DocumentContent; readonly ops: readonly Op[] } {
	hold.pending.push(ops);
	const taken = hold.pending.take();
	if (taken.kind === "replace") return { content: { version, kind: "base", value }, ops: [["r", value]] };
	if (hold.base) return { content: { version, kind: "base", value }, ops: taken.ops };
	return { content: { version, kind: "delta", ops: taken.ops }, ops: taken.ops };
}
