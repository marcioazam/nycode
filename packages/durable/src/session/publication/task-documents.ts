// The current documents of each live task this Session created, so the commit that ends a task retires them without a scan.

import type { StorageWrite } from "../../storage/types.ts";
import type { DocumentId, DocumentRecord, Seq, TaskId } from "../../types.ts";
import type { AdoptedDocuments } from "../transaction/types.ts";
import type { Transaction } from "../transaction.ts";

/**
 * An entry starts with its task's creation and goes when the task is terminal: bounded by live tasks. Kept in step with
 * the stored commits at their publication.
 */
export class TaskDocumentIndex {
	readonly #byTask = new Map<TaskId, Map<DocumentId, DocumentRecord>>();

	/** Live tasks with their documents indexed, for tests that bound memory. */
	get size(): number {
		return this.#byTask.size;
	}

	/** The current documents of a live task when the Session knows all of them (it created the task), else `undefined`. */
	documentsOf(taskId: TaskId): Iterable<DocumentRecord> | undefined {
		return this.#byTask.get(taskId)?.values();
	}

	/**
	 * At publication of a stored commit: the tasks it creates start with no documents, task documents it creates join
	 * their task, ones it retires leave, and tasks it ends leave the index.
	 */
	apply(tx: Transaction, writes: readonly StorageWrite[], documents: AdoptedDocuments, seq: Seq): void {
		for (const id of tx.createdTaskIds()) this.#byTask.set(id, new Map());
		if (this.#byTask.size === 0) return;
		for (const change of documents.stored) {
			if (change.type !== "document" || change.record.scope.kind !== "task") continue;
			const known = this.#byTask.get(change.record.scope.taskId);
			if (known === undefined) continue;
			if (change.kind === "retire") known.delete(change.record.id);
			else if (change.record.createdAt === seq) known.set(change.record.id, change.record);
		}
		for (const write of writes) {
			if (write.type === "task" && write.value.state.status === "terminal") this.#byTask.delete(write.value.id);
		}
	}

	clear(): void {
		this.#byTask.clear();
	}
}
