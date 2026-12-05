// What one Transaction stages, and the guards every operation of it goes through.
import type { Context } from "@nycode/chord/context";
import { ReadAfterWrite } from "../../errors.ts";
import type { StorageWrite } from "../../storage/types.ts";
import type { ConversationId, DocumentId, SubmissionId, SubmissionRecord, TaskId } from "../../types.ts";
import type {
	AnyTaskRecord,
	DocumentEntry,
	DocumentPlan,
	SubmissionChange,
	TransactionHost,
	TransactionScope,
	TransactionTask,
} from "./types.ts";

/**
 * The memory of one Transaction, held in a `#state` field of it: the functions of this directory take it as their
 * first parameter, so the Transaction's own members stay its public ones.
 *
 * Every asynchronous operation is tracked so callback settlement can reject and drain unfinished work.
 */
export class TransactionState {
	readonly host: TransactionHost;
	context: Context;
	readonly scope: TransactionScope;
	readonly pendingOperations = new Set<Promise<unknown>>();
	sealed = false;
	hasTableWrite = false;

	/** Atomic batch; conversation and entry writes stage eagerly, while task and document writes assemble later. */
	readonly writes: StorageWrite[] = [];
	readonly createdConversationIds = new Set<ConversationId>();
	readonly forkSourceConversationIds = new Set<ConversationId>();
	readonly forkSourceDocumentIds = new Set<DocumentId>();
	/** One entry per task touched by a public read, candidate write, or document-owner lookup. */
	readonly tasksById = new Map<TaskId, TransactionTask>();
	/** Submissions created by this transaction, by ID. */
	readonly submissions = new Map<SubmissionId, SubmissionRecord>();
	/** Submission settlements and placements in staging order; resolved against the latest candidate record during assembly. */
	readonly submissionChanges: { readonly id: SubmissionId; readonly change: SubmissionChange }[] = [];

	/** Write and publication plans of every staged incarnation, built during assembly. */
	readonly plans: DocumentPlan[] = [];
	/** Every document acquisition or retirement marker in staging order. */
	readonly documents: DocumentEntry[] = [];
	/** Latest transaction-local incarnation or retirement marker at each logical address. */
	readonly latestDocumentByAddress = new Map<string, DocumentEntry>();

	constructor(host: TransactionHost, context: Context, scope: TransactionScope) {
		this.host = host;
		this.context = context;
		this.scope = scope;
	}

	assertOpen(): void {
		if (this.sealed) throw new Error("Transaction has settled");
	}

	/** Register an operation so callback settlement can reject and drain it. */
	track<T>(operation: Promise<T>): Promise<T> {
		this.pendingOperations.add(operation);
		const settle = (): void => {
			this.pendingOperations.delete(operation);
		};
		operation.then(settle, settle);
		return operation;
	}

	/** A table read of the caller: refused once the transaction staged a table write. */
	read<T>(method: string, read: () => Promise<T>): Promise<T> {
		try {
			this.assertOpen();
			if (this.hasTableWrite) throw new ReadAfterWrite(`Tx.${method}()`);
			return this.track(read());
		} catch (error) {
			return Promise.reject(error);
		}
	}

	/** A table write of the caller: from here on table reads throw `ReadAfterWrite`. */
	write<T>(write: () => Promise<T>): Promise<T> {
		try {
			this.assertOpen();
			this.hasTableWrite = true;
			return this.track(write());
		} catch (error) {
			return Promise.reject(error);
		}
	}

	async requireConversation(id: ConversationId): Promise<void> {
		if (this.createdConversationIds.has(id)) return;
		if ((await this.host.storage.conversation(id, this.context)) === undefined) {
			throw new Error(`Conversation ${id} does not exist`);
		}
	}

	taskEntry(id: TaskId): TransactionTask {
		let task = this.tasksById.get(id);
		if (task === undefined) {
			task = {};
			this.tasksById.set(id, task);
		}
		return task;
	}

	/** Latest candidate task record, falling back to committed state; not a caller table read. */
	async currentTask(id: TaskId): Promise<AnyTaskRecord | undefined> {
		return this.tasksById.get(id)?.write?.record ?? (await this.committedTask(id));
	}

	committedTask(id: TaskId): Promise<AnyTaskRecord | undefined> {
		const task = this.taskEntry(id);
		task.committedRead ??= this.host.storage.task(id, this.context);
		return task.committedRead;
	}
}
