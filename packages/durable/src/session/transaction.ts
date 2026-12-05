import type { Context } from "@nycode/chord/context";
import type { Draft, Op } from "@nycode/chord/delta";
import type { JsonValue } from "@nycode/chord/json";
import type {
	ConversationDocFamilyToken,
	ConversationDocToken,
	SessionDocFamilyToken,
	SessionDocToken,
	TaskDocFamilyToken,
	TaskDocToken,
} from "../definitions/document-types.ts";
import type { AnyDocToken } from "../definitions/documents.ts";
import type { SignalResult, SignalToken } from "../definitions/signals.ts";
import type { Tx } from "../session-types.ts";
import type {
	ConversationQuery,
	Cursor,
	DocumentCommitChange,
	EntryQuery,
	StorageWrite,
	TaskQuery,
} from "../storage/types.ts";
import type {
	ConversationId,
	ConversationOwnership,
	ConversationRecord,
	DocumentId,
	Entry,
	EntryDraft,
	EntryId,
	EntryRecord,
	JsonObject,
	Seq,
	SubmissionCreate,
	SubmissionId,
	SubmissionRecord,
	SubmissionSettlement,
	Task,
	TaskId,
	TypedEntry,
	TypedEntryDraft,
} from "../types.ts";
import { abortChanges, settleFailure, settleSuccess } from "./transaction/assembly.ts";
import { adopt } from "./transaction/document-plans.ts";
import { doc, retireDoc } from "./transaction/document-staging.ts";
import { adoptHeld, holdable, takeHeld, writeKeys } from "./transaction/held-commits.ts";
import { TransactionState } from "./transaction/state.ts";
import {
	appendEntry,
	createConversation,
	createRootConversation,
	createSubmission,
	createTask,
	forkConversation,
	placeSubmission,
	setTask,
	settleSubmission,
	signal,
} from "./transaction/table-staging.ts";
import type {
	AdoptedDocuments,
	AnyTaskRecord,
	HeldDocument,
	LoadedDocument,
	TaskCreationOptions,
	TransactionHost,
	TransactionScope,
} from "./transaction/types.ts";

export type { TaskCreationOptions };

/**
 * Transaction for one Session commit callback.
 *
 * Every asynchronous operation is tracked so callback settlement can reject and drain unfinished work. Session calls
 * one settlement method, then either discards prepared changes or adopts them once after Storage succeeds. What it
 * stages lives in `#state`, which the modules of `transaction/` work on.
 */
export class Transaction implements Tx {
	readonly #host: TransactionHost;
	readonly #state: TransactionState;

	constructor(host: TransactionHost, context: Context, scope: TransactionScope = {}) {
		this.#host = host;
		this.#state = new TransactionState(host, context, scope);
	}

	/** Internal: the context of the commit this transaction belongs to. */
	get context(): Context {
		return this.#state.context;
	}

	/** Internal: whether a table write was staged, after which table reads throw `ReadAfterWrite`. */
	get hasTableWrite(): boolean {
		return this.#state.hasTableWrite;
	}

	/**
	 * Internal: whether `tx` is a transaction of a commit of the Session behind `host`. A brand check, so a proxy or
	 * another wrapper of a transaction is not one.
	 */
	static ownedBy(tx: Tx, host: TransactionHost): tx is Transaction {
		return #host in tx && tx.#host === host;
	}

	// ─── Table reads ────────────────────────────────────────────────────────

	conversation(id: ConversationId): Promise<ConversationRecord | undefined> {
		const s = this.#state;
		return s.read("conversation", () => s.host.storage.conversation(id, s.context));
	}

	entry(id: EntryId): Promise<EntryRecord | undefined>;
	entry<D extends JsonValue>(token: Entry<D>, id: EntryId): Promise<TypedEntry<D> | undefined>;
	entry(first: EntryId | { readonly kind: string }, second?: EntryId): Promise<EntryRecord | undefined> {
		const s = this.#state;
		const kind = typeof first === "number" ? undefined : first.kind;
		const id = typeof first === "number" ? first : second!;
		return s.read("entry", async () => {
			const entry = (await s.host.storage.entry(id, s.context))?.entry;
			return kind === undefined || entry?.kind === kind ? entry : undefined;
		});
	}

	task(id: TaskId): Promise<AnyTaskRecord | undefined> {
		const s = this.#state;
		return s.read("task", () => s.committedTask(id));
	}

	scanConversations(query: ConversationQuery, limit: number, cursor?: Cursor) {
		const s = this.#state;
		return s.read("scanConversations", () => s.host.storage.scanConversations(query, limit, cursor, s.context));
	}

	scanEntries(query: EntryQuery, limit: number, cursor?: Cursor) {
		const s = this.#state;
		return s.read("scanEntries", () => s.host.storage.scanEntries(query, limit, cursor, s.context));
	}

	latestHeadMarker(conversationId: ConversationId) {
		const s = this.#state;
		return s.read("latestHeadMarker", () => s.host.latestHeadMarker(conversationId, s.context));
	}

	latestEntryId(conversationId: ConversationId): Promise<EntryId | undefined> {
		const s = this.#state;
		return s.read("latestEntryId", () => s.host.latestEntryId(conversationId, s.context));
	}

	scanTasks(query: TaskQuery, limit: number, cursor?: Cursor) {
		const s = this.#state;
		return s.read("scanTasks", () => s.host.storage.scanTasks(query, limit, cursor, s.context));
	}

	/** Committed submission record. */
	submission(id: SubmissionId): Promise<SubmissionRecord | undefined> {
		const s = this.#state;
		return s.read("submission", () => s.host.storage.submission(id, s.context));
	}

	/** Committed submission with a conversation-scoped request ID. */
	submissionByRequest(conversationId: ConversationId, requestId: string): Promise<SubmissionRecord | undefined> {
		const s = this.#state;
		return s.read("submissionByRequest", () =>
			s.host.storage.submissionByRequest(conversationId, requestId, s.context),
		);
	}

	// ─── Table writes ───────────────────────────────────────────────────────

	createConversation(options: { readonly ownership: ConversationOwnership }): Promise<ConversationRecord> {
		return createConversation(this, this.#state, options.ownership);
	}

	/** Internal final-form bootstrap path for the reserved root identity. */
	createRootConversation(): Promise<ConversationRecord> {
		return createRootConversation(this, this.#state);
	}

	forkConversation(
		parentConversationId: ConversationId,
		at: EntryId,
		options: { readonly ownership: ConversationOwnership },
	): Promise<ConversationRecord> {
		return forkConversation(this, this.#state, parentConversationId, at, options.ownership);
	}

	appendEntry(conversationId: ConversationId, value: EntryDraft): Promise<EntryRecord>;
	appendEntry<D extends JsonValue>(
		token: Entry<D>,
		conversationId: ConversationId,
		value: TypedEntryDraft<NoInfer<D>>,
	): Promise<TypedEntry<D>>;
	appendEntry(
		first: ConversationId | { readonly kind: string },
		second: ConversationId | EntryDraft,
		third?: object,
	): Promise<EntryRecord> {
		if (typeof first === "number") return appendEntry(this.#state, first, second as EntryDraft);
		return appendEntry(this.#state, second as ConversationId, { ...third, kind: first.kind } as EntryDraft);
	}

	createTask<I, S extends { phase: string }, R, H extends object>(
		task: Task<I, S, R, H>,
		input: I,
		options: TaskCreationOptions,
	): Promise<TaskId<R>> {
		return createTask(this.#state, task, input, options);
	}

	/** Create a raw submission record with a fresh ID; no admission rules apply. */
	createSubmission(create: SubmissionCreate): Promise<SubmissionRecord> {
		return createSubmission(this.#state, create);
	}

	/**
	 * Settle a submission. Resolved during assembly against the transaction's latest candidate record, falling back to
	 * committed state, so it is not a caller table read and works after the first table write.
	 */
	settleSubmission(id: SubmissionId, settlement: SubmissionSettlement): void {
		settleSubmission(this.#state, id, settlement);
	}

	/** Place a queued submission at `entry`; resolved during assembly like `settleSubmission()`. */
	placeSubmission(id: SubmissionId, entry: EntryId): void {
		placeSubmission(this.#state, id, entry);
	}

	/** Deliver a signal to a task (spec suspendable §3.2): a read of the task, then a write of it when the key changes. */
	signal<T>(taskId: TaskId, token: SignalToken<T>, key: string, value: T): Promise<SignalResult> {
		return signal(this.#state, taskId, token, key, value);
	}

	/**
	 * Internal: replace one task record. Tasks change their own state through their runtime. A live replacement keeps the
	 * memos an earlier write of this transaction staged, so no write erases another.
	 */
	setTask(value: AnyTaskRecord): void {
		setTask(this.#state, value);
	}

	/** Internal: candidate records of the tasks this transaction created or replaced so far. */
	stagedTasks(): AnyTaskRecord[] {
		const records: AnyTaskRecord[] = [];
		for (const task of this.#state.tasksById.values()) if (task.write !== undefined) records.push(task.write.record);
		return records;
	}

	/** Internal: IDs of the tasks this transaction creates. */
	createdTaskIds(): TaskId[] {
		const ids: TaskId[] = [];
		for (const [id, task] of this.#state.tasksById) if (task.write?.kind === "create") ids.push(id);
		return ids;
	}

	/** Internal: conversations this transaction created or forked so far. */
	stagedConversations(): ConversationRecord[] {
		const records: ConversationRecord[] = [];
		for (const write of this.#state.writes) if (write.type === "conversation") records.push(write.value);
		return records;
	}

	// ─── Documents ──────────────────────────────────────────────────────────
	doc<T extends JsonObject>(token: SessionDocToken<T>): Promise<Draft<T>>;
	doc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<Draft<T>>;
	doc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: SessionDocFamilyToken<T, I>,
		key: string,
		seed: I,
	): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
		seed: I,
	): Promise<Draft<T>>;
	doc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
		seed: I,
	): Promise<Draft<T>>;
	doc(token: AnyDocToken, ...args: readonly unknown[]): Promise<Draft<JsonObject>> {
		return doc(this.#state, token, args);
	}

	retireDoc<T extends JsonObject>(token: SessionDocToken<T>): Promise<void>;
	retireDoc<T extends JsonObject>(token: ConversationDocToken<T>, conversationId: ConversationId): Promise<void>;
	retireDoc<T extends JsonObject>(token: TaskDocToken<T>, taskId: TaskId): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(token: SessionDocFamilyToken<T, I>, key: string): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(
		token: ConversationDocFamilyToken<T, I>,
		conversationId: ConversationId,
		key: string,
	): Promise<void>;
	retireDoc<T extends JsonObject, I extends JsonValue>(
		token: TaskDocFamilyToken<T, I>,
		taskId: TaskId,
		key: string,
	): Promise<void>;
	retireDoc(token: AnyDocToken, ...args: readonly unknown[]): Promise<void> {
		return retireDoc(this.#state, token, args);
	}

	// ─── Settlement ─────────────────────────────────────────────────────────

	/** Seal after callback failure: abort every change and observe every pending operation. */
	settleFailure(): Promise<void> {
		return settleFailure(this.#state);
	}

	/**
	 * Seal after callback success, prepare every open change, and assemble the atomic batch.
	 * Any failure aborts every change before Storage admission.
	 */
	settleSuccess(): Promise<readonly StorageWrite[]> {
		return settleSuccess(this.#state);
	}

	/** Abort every prepared change after Storage failure or when no write is required. */
	discard(): void {
		abortChanges(this.#state);
	}

	/**
	 * Internal: what a deferred commit holds in memory instead of storing (`CommitPersistence`), each changed incarnation
	 * with its operations and whether they selected a base; `undefined` when the commit must be stored.
	 */
	holdable(): { readonly loaded: LoadedDocument; readonly ops: readonly Op[]; readonly base: boolean }[] | undefined {
		return holdable(this.#state);
	}

	/**
	 * Internal: adopt a held commit (`holdable()`) in memory only. Trackers advance by pointer swap; stored versions and
	 * delta counts stay, as nothing was stored. Returns its publication for the Session's own observers.
	 */
	adoptHeld(): DocumentCommitChange[] {
		return adoptHeld(this.#state);
	}

	/**
	 * Internal: store the held changes of every incarnation this commit reads or writes in front of its own. Called right
	 * before Storage admission, after every fallible step, because it empties the holds: a failure earlier keeps them.
	 * Returns the holds it took.
	 */
	takeHeld<H extends HeldDocument>(held: (id: DocumentId) => H | undefined): H[] {
		return takeHeld(this.#state, held);
	}

	/**
	 * Internal: the keys this commit writes, once settled (and after `takeHeld()`), for the Session's unpublished write
	 * set.
	 */
	writeKeys(): string[] {
		return writeKeys(this.#state);
	}

	/** Adopt every prepared change by pointer swap after Storage success and describe the publication. */
	adopt(seq: Seq): AdoptedDocuments {
		return adopt(this.#state, seq);
	}
}
