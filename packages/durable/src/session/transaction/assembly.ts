// Settlement of a Transaction: sealing it, preparing its changes, and assembling the atomic batch.
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import { addressId } from "../../definitions/documents.ts";
import { deliverSignal, isSettled, SubmissionSettled } from "../../definitions/signals.ts";
import type { SettledSubmissionRecord } from "../../harness/types.ts";
import type { Cursor, StorageWrite } from "../../storage/types.ts";
import type { DocumentId, DocumentRecord, SubmissionNotify, SubmissionRecord, TaskId } from "../../types.ts";
import { SCAN_PAGE_SIZE } from "../forks.ts";
import { scopeKey } from "../keys.ts";
import { planDocument, publishes } from "./document-plans.ts";
import type { TransactionState } from "./state.ts";
import { stageTask } from "./table-staging.ts";
import type { DocumentPlan, SubmissionChange } from "./types.ts";

/**
 * Complete record after applying one change. Placement turns a queued input `placed` and a queued write `done`; a
 * continue is never queued, so never placed. Only a placed input or continue can be answered. A settled record stays.
 */
function applySubmissionChange(current: SubmissionRecord, change: SubmissionChange): SubmissionRecord {
	if (current.status === "done" || current.status === "unanswered") return current;
	if (change.status === "placed") {
		if (current.status !== "queued") throw new Error(`Submission ${current.id} is not queued`);
		const status = current.type === "input" ? "placed" : "done";
		return { ...current, status, entry: change.entry } as SubmissionRecord;
	}
	if (change.status === "done" && current.status !== "placed") {
		throw new Error(`Submission ${current.id} is not a placed input or continue`);
	}
	// Queued and placed records carry no answer, reason, or detail; an unanswered input keeps its entry.
	return { ...current, ...change } as SubmissionRecord;
}

/** Seal after callback failure: abort every change and observe every pending operation. */
export async function settleFailure(s: TransactionState): Promise<void> {
	s.sealed = true;
	abortChanges(s);
	await Promise.allSettled(s.pendingOperations);
	s.context = BACKGROUND_CONTEXT;
}

/**
 * Seal after callback success, prepare every open change, and assemble the atomic batch.
 * Any failure aborts every change before Storage admission.
 */
export async function settleSuccess(s: TransactionState): Promise<readonly StorageWrite[]> {
	s.sealed = true;
	if (s.pendingOperations.size > 0) {
		abortChanges(s);
		await Promise.allSettled(s.pendingOperations);
		s.context = BACKGROUND_CONTEXT;
		throw new Error("Session commit callback settled before its pending Tx operations");
	}
	try {
		// Synchronously prepare every open change; this revokes every draft.
		for (const document of s.documents) {
			if (document.change !== undefined) document.prepared = document.change.prepare();
		}
		return await assemble(s);
	} catch (error) {
		abortChanges(s);
		throw error;
	} finally {
		s.context = BACKGROUND_CONTEXT;
	}
}

/** Abort every change not yet adopted: after a Storage failure, or when no write is required. */
export function abortChanges(s: TransactionState): void {
	for (const document of s.documents) document.change?.abort();
}

async function assemble(s: TransactionState): Promise<StorageWrite[]> {
	const storage = s.host.storage;
	const plans = s.plans;
	for (const document of s.documents) {
		const plan = planDocument(document);
		if (plan !== undefined) plans.push(plan);
	}
	rejectForkSourceWrites(s, plans);
	await validateOwners(s);
	for (const [id, task] of s.tasksById) {
		if (task.write?.kind !== "replace") continue;
		const committed = await s.committedTask(id);
		if (committed === undefined) throw new Error(`Task ${id} does not exist`);
		if (committed.state.status === "terminal") throw new Error(`Task ${id} is already terminal`);
		if (committed.conversationId !== task.write.record.conversationId) {
			throw new Error(`Task ${id} cannot change conversations`);
		}
	}

	// Terminal settlement retires every task document, including ones created by this transaction.
	const terminalTaskIds = new Set<TaskId>();
	for (const task of s.tasksById.values()) {
		if (task.write?.record.state.status === "terminal") terminalTaskIds.add(task.write.record.id);
	}
	if (terminalTaskIds.size > 0) {
		const retiring = new Set<DocumentId>();
		for (const plan of plans) {
			const scope = plan.record.scope;
			if (scope.kind !== "task" || !terminalTaskIds.has(scope.taskId)) continue;
			plan.retire = true;
			retiring.add(plan.record.id);
		}
		const retire = (record: DocumentRecord): void => {
			if (retiring.has(record.id)) return;
			plans.push({ kind: "committed", addressId: addressId(record), record, retire: true });
			retiring.add(record.id);
		};
		for (const taskId of terminalTaskIds) {
			if (s.tasksById.get(taskId)?.write?.kind === "create") continue;
			// The Session knows the documents of the tasks it created; any other task's are scanned.
			const gate = s.host.touch(scopeKey({ kind: "task", taskId }));
			if (gate !== undefined) await gate;
			const known = s.host.taskDocuments(taskId);
			if (known !== undefined) {
				for (const record of known) retire(record);
				continue;
			}
			let cursor: Cursor | undefined;
			do {
				const page = await storage.scanDocuments(
					{ scope: { kind: "task", taskId }, at: "current" },
					SCAN_PAGE_SIZE,
					cursor,
					s.context,
				);
				for (const record of page.items) retire(record);
				cursor = page.next;
			} while (cursor !== undefined);
		}
	}

	// Resolve publication ownership before Storage admission so adoption remains synchronous.
	for (const plan of plans) {
		if (!publishes(plan)) continue;
		const scope = plan.record.scope;
		if (scope.kind === "conversation") plan.conversationId = scope.conversationId;
		if (scope.kind !== "task") continue;
		const task = s.taskEntry(scope.taskId);
		if (task.publicationConversationId === undefined) {
			const current = await s.currentTask(scope.taskId);
			if (current !== undefined) task.publicationConversationId = current.conversationId;
		}
		plan.conversationId = task.publicationConversationId;
	}

	// Created settled, or settled by a change: each one with `notify` signals its task (spec suspendable §4.5).
	const settling = [...s.submissions.values()].filter(isSettled);
	for (const { id, change } of s.submissionChanges) {
		const current = s.submissions.get(id) ?? (await storage.submission(id, s.context));
		if (current === undefined) throw new Error(`Submission ${id} does not exist`);
		const next = applySubmissionChange(current, change);
		if (next === current) continue;
		s.submissions.set(id, next);
		if (isSettled(next)) settling.push(next);
	}
	for (const record of settling) if (record.notify !== undefined) await notify(s, record, record.notify);

	const writes = s.writes;
	for (const value of s.submissions.values()) writes.push({ type: "submission", value });
	for (const task of s.tasksById.values()) {
		if (task.write !== undefined) writes.push({ type: "task", value: task.write.record });
	}
	for (const plan of plans) {
		const change = plan.change;
		// Checkpoint predicates run last, after every validation.
		if (plan.content?.type === "document.change" && plan.content.content.kind === "delta" && change?.loaded) {
			const { prepared, version } = change;
			const info = { deltasSinceBase: change.loaded.deltasSinceBase };
			if (change.definition!.checkpointWhen(prepared.value, prepared.ops, info)) {
				plan.content = { ...plan.content, content: { version, kind: "base", value: prepared.value } };
			}
		}
		if (plan.content !== undefined) writes.push(plan.content);
		if (plan.retire) writes.push({ type: "document.retire", id: plan.record.id });
	}
	return writes;
}

/**
 * Deliver `SubmissionSettled` for a submission this commit settles, against the transaction's latest candidate of the
 * task; a delivery the task refuses changes nothing and fails nothing.
 */
async function notify(s: TransactionState, record: SettledSubmissionRecord, to: SubmissionNotify): Promise<void> {
	const committed = await s.committedTask(to.taskId);
	const target = s.tasksById.get(to.taskId)?.write?.record ?? committed;
	const delivered = deliverSignal(target, SubmissionSettled, to.key, record, s.host.now());
	if (delivered.record !== undefined) stageTask(s, delivered.record);
}

/**
 * New owned work needs a live owner, judged on the owner's final candidate: not `completing`, terminal, or
 * abort-marked. A task therefore cannot create owned work in the commit that finishes it (spec §5.5).
 */
async function validateOwners(s: TransactionState): Promise<void> {
	const owners: { readonly what: string; readonly taskId: TaskId }[] = [];
	for (const write of s.writes) {
		if (write.type !== "conversation" || write.value.owner === undefined) continue;
		owners.push({ what: "Conversation owner task", taskId: write.value.owner.taskId });
	}
	for (const task of s.tasksById.values()) {
		const record = task.write?.kind === "create" ? task.write.record : undefined;
		if (record?.owner !== undefined) owners.push({ what: "Task owner", taskId: record.owner });
	}
	for (const { what, taskId } of owners) {
		const task = await s.currentTask(taskId);
		if (task === undefined) throw new Error(`${what} ${taskId} does not exist`);
		if (task.state.status === "terminal" || task.state.status === "completing") {
			throw new Error(`${what} ${taskId} is ${task.state.status}`);
		}
		if (task.abortRequested) throw new Error(`${what} ${taskId} is abort-marked`);
	}
}

function rejectForkSourceWrites(s: TransactionState, plans: readonly DocumentPlan[]): void {
	for (const plan of plans) {
		if (plan.content === undefined && !plan.retire) continue;
		const record = plan.record;
		if (s.forkSourceDocumentIds.has(record.id)) {
			throw new Error(`Cannot change fork source document ${record.id} in the fork transaction`);
		}
		const scope = plan.record.scope;
		if (
			scope.kind === "conversation" &&
			s.forkSourceConversationIds.has(scope.conversationId) &&
			record.scope.kind === "conversation" &&
			record.fork === "current"
		) {
			throw new Error(
				`Cannot fork conversation ${scope.conversationId} while changing its current-policy documents`,
			);
		}
	}
}
