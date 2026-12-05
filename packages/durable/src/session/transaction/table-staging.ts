// Staging of a Transaction's table writes: conversations, entries, tasks and submissions.
import { copyJson } from "@nycode/chord/json";
import type { TelemetryCarrier } from "@nycode/telemetry";
import { addressId } from "../../definitions/documents.ts";
import { deliverSignal, type SignalResult, type SignalToken } from "../../definitions/signals.ts";
import { nonObjectCheckpoint } from "../../definitions/tasks.ts";
import { checkIdentity } from "../../ids.ts";
import type {
	ConversationId,
	ConversationOwnership,
	ConversationRecord,
	EntryDraft,
	EntryId,
	EntryRecord,
	SubmissionCreate,
	SubmissionId,
	SubmissionRecord,
	SubmissionSettlement,
	Task,
	TaskId,
	TaskOptions,
} from "../../types.ts";
import { ROOT_CONVERSATION_ID } from "../../types.ts";
import { prepareForkDocumentCopies } from "../forks.ts";
import type { Transaction } from "../transaction.ts";
import type { TransactionState } from "./state.ts";
import type { AnyTaskRecord, DocumentEntry, TaskCreationOptions } from "./types.ts";

const TABLE_JSON_COPY_OPTIONS = { omitUndefinedProperties: true } as const;

/** The new conversation record: an ownerless root, a child of a task, or a fork of `parent`'s history. */
export function createConversation(
	tx: Transaction,
	s: TransactionState,
	ownership: ConversationOwnership,
): Promise<ConversationRecord> {
	return s.write(() => stageConversation(tx, s, undefined, ownership));
}

/** Internal final-form bootstrap path for the reserved root identity. */
export function createRootConversation(tx: Transaction, s: TransactionState): Promise<ConversationRecord> {
	return s.write(() => stageConversation(tx, s, undefined, { kind: "ownerless" }, ROOT_CONVERSATION_ID));
}

export function forkConversation(
	tx: Transaction,
	s: TransactionState,
	parentConversationId: ConversationId,
	at: EntryId,
	ownership: ConversationOwnership,
): Promise<ConversationRecord> {
	return s.write(() => stageConversation(tx, s, { conversationId: parentConversationId, at }, ownership));
}

async function stageConversation(
	tx: Transaction,
	s: TransactionState,
	parent: NonNullable<ConversationRecord["parent"]> | undefined,
	ownership: ConversationOwnership,
	reservedId?: ConversationId,
): Promise<ConversationRecord> {
	const ownerTaskId = ownership.kind === "task" ? ownership.taskId : undefined;
	const id = reservedId ?? (await s.host.storage.mintId<ConversationId>());
	s.assertOpen();
	let owner: ConversationRecord["owner"];
	if (ownerTaskId !== undefined) {
		const task = await s.currentTask(ownerTaskId);
		s.assertOpen();
		if (task === undefined) throw new Error(`Conversation owner task ${ownerTaskId} does not exist`);
		owner = { conversationId: task.conversationId, taskId: ownerTaskId };
	}
	const record: ConversationRecord = {
		id,
		...(parent === undefined ? {} : { parent }),
		...(owner === undefined ? {} : { owner }),
	};
	const copies =
		parent === undefined
			? []
			: await prepareForkDocumentCopies(s.host.storage, parent.conversationId, parent.at, id, s.context);
	s.assertOpen();
	for (const copy of copies) {
		s.forkSourceDocumentIds.add(copy.source.id);
		const entry: DocumentEntry = {
			addressId: addressId(copy.record),
			address: copy.record,
			target: { kind: "fork-copy", ...copy },
			retireOnCommit: false,
		};
		s.documents.push(entry);
		s.latestDocumentByAddress.set(entry.addressId, entry);
	}
	if (parent !== undefined) s.forkSourceConversationIds.add(parent.conversationId);
	s.createdConversationIds.add(id);
	s.writes.push({ type: "conversation", value: record });
	await s.host.conversationCreated(tx, record);
	s.assertOpen();
	return record;
}

export function appendEntry(
	s: TransactionState,
	conversationId: ConversationId,
	value: EntryDraft,
): Promise<EntryRecord> {
	return s.write(async () => {
		await s.requireConversation(conversationId);
		s.assertOpen();
		const id = await s.host.storage.mintId<EntryId>();
		s.assertOpen();
		const { head, ...rest } = value;
		// Undefined `head` and `byTaskId` are omitted by the copy.
		const record = copyJson(
			{
				...rest,
				id,
				conversationId,
				head: head === "self" ? id : head,
				byTaskId: s.scope.taskId,
			},
			TABLE_JSON_COPY_OPTIONS,
		) as unknown as EntryRecord;
		s.writes.push({ type: "entry", value: record });
		return record;
	});
}

export function createTask<I, S extends { phase: string }, R, H extends object>(
	s: TransactionState,
	task: Task<I, S, R, H>,
	input: I,
	options: TaskCreationOptions,
): Promise<TaskId<R>> {
	return s.write(async () => {
		if (options.submissionIds !== undefined) {
			let trace: TaskOptions["trace"];
			let links: TelemetryCarrier[] | undefined;
			for (let index = 0; index < options.submissionIds.length; index++) {
				const id = options.submissionIds[index]!;
				const submission = s.submissions.get(id) ?? (await s.host.storage.submission(id, s.context));
				if (index === 0) trace = submission?.trace ?? "root";
				else if (submission?.trace !== undefined) {
					links ??= [];
					links.push(submission.trace);
				}
			}
			options = { ...options, trace, links };
		}
		const ownership = options.ownership;
		let owner: AnyTaskRecord | undefined;
		if (ownership.kind === "task") {
			// Validated again against the owner's final candidate during assembly.
			owner = await s.currentTask(ownership.taskId);
			s.assertOpen();
			if (owner === undefined) throw new Error(`Task owner ${ownership.taskId} does not exist`);
			if (options.background === true) throw new TypeError("A child task cannot be background");
			if (options.conversationId !== undefined && options.conversationId !== owner.conversationId) {
				throw new Error(`A child task lives in its owner's conversation ${owner.conversationId}`);
			}
		}
		const conversationId = owner?.conversationId ?? options.conversationId ?? s.scope.conversationId;
		if (conversationId === undefined) throw new TypeError("Tx.createTask() requires options.conversationId");
		await s.requireConversation(conversationId);
		s.assertOpen();
		const definition = task.definition;
		const checkpoint: unknown = definition.initial(input);
		// A task definition comes from an extension, which may return any value.
		const unusable = nonObjectCheckpoint(checkpoint);
		if (unusable !== undefined) {
			throw new TypeError(
				`Task ${definition.name} initial() returned a checkpoint that is not an object: ${unusable}`,
			);
		}
		const id = await s.host.storage.mintId<TaskId<R>>();
		s.assertOpen();
		const record = copyJson(
			{
				id,
				conversationId,
				kind: definition.name,
				version: definition.version,
				input,
				trace:
					options.trace === "root"
						? undefined
						: (options.trace ?? s.context.telemetry.propagation?.inject(s.context.telemetry)),
				links: options.links,
				...(owner === undefined ? {} : { owner: owner.id }),
				background: options.background ?? false,
				abortRequested: false,
				...(options.abandonOnRestart === true ? { abandonOnRestart: true } : {}),
				state: { status: "pending", checkpoint },
			},
			TABLE_JSON_COPY_OPTIONS,
		) as unknown as AnyTaskRecord;
		s.tasksById.set(id, { write: { kind: "create", record } });
		return id;
	});
}

/** Create a raw submission record with a fresh ID; no admission rules apply. */
export function createSubmission(s: TransactionState, create: SubmissionCreate): Promise<SubmissionRecord> {
	return s.write(async () => {
		if (create.requestId !== undefined) checkIdentity("Request ID", create.requestId);
		await s.requireConversation(create.conversationId);
		s.assertOpen();
		const id = await s.host.storage.mintId<SubmissionId>();
		s.assertOpen();
		const record = copyJson({ ...create, id }, TABLE_JSON_COPY_OPTIONS) as unknown as SubmissionRecord;
		s.submissions.set(id, record);
		return record;
	});
}

/**
 * Settle a submission. Resolved during assembly against the transaction's latest candidate record, falling back to
 * committed state, so it is not a caller table read and works after the first table write.
 */
export function settleSubmission(s: TransactionState, id: SubmissionId, settlement: SubmissionSettlement): void {
	s.assertOpen();
	s.hasTableWrite = true;
	s.submissionChanges.push({ id, change: copyJson(settlement) as SubmissionSettlement });
}

/** Place a queued submission at `entry`; resolved during assembly like `settleSubmission()`. */
export function placeSubmission(s: TransactionState, id: SubmissionId, entry: EntryId): void {
	s.assertOpen();
	s.hasTableWrite = true;
	s.submissionChanges.push({ id, change: { status: "placed", entry } });
}

/** Deliver a signal to a task (spec suspendable §3.2): a read of the task, then a write of it when the key changes. */
export function signal<T>(
	s: TransactionState,
	taskId: TaskId,
	token: SignalToken<T>,
	key: string,
	value: T,
): Promise<SignalResult> {
	return s.read("signal", async () => {
		const committed = await s.committedTask(taskId);
		// Read after the await: a delivery started alongside, in `Promise.all()`, may have staged the key since.
		const record = s.tasksById.get(taskId)?.write?.record ?? committed;
		const delivered = deliverSignal(record, token, key, value, s.host.now());
		if (delivered.record !== undefined) setTask(s, delivered.record);
		return delivered.result;
	});
}

/**
 * Replace one task record. Tasks change their own state through their runtime. A live replacement keeps the memos an
 * earlier write of this transaction staged, so no write erases another.
 */
export function setTask(s: TransactionState, value: AnyTaskRecord): void {
	s.assertOpen();
	s.hasTableWrite = true;
	stageTask(s, value);
}

/** Stage a task record over the transaction's candidate, also during assembly. */
export function stageTask(s: TransactionState, value: AnyTaskRecord): void {
	const task = s.taskEntry(value.id);
	const candidate = task.write?.record;
	if (candidate?.state.status === "terminal") {
		throw new Error(`Task ${value.id} already has a terminal candidate`);
	}
	if (candidate !== undefined && candidate.conversationId !== value.conversationId) {
		throw new Error(`Task ${value.id} cannot change conversations`);
	}
	// A live replacement keeps the memos an earlier write staged, such as a signal delivered to a task whose own commit
	// then changes its state: no write erases another.
	const status = value.state.status;
	const keeps = candidate?.memos !== undefined && status !== "terminal" && status !== "completing";
	const composed = keeps ? ({ ...value, memos: { ...candidate.memos, ...value.memos } } as AnyTaskRecord) : value;
	task.write = {
		kind: task.write?.kind === "create" ? "create" : "replace",
		record: copyJson(stampTimes(s, composed, candidate), TABLE_JSON_COPY_OPTIONS) as unknown as AnyTaskRecord,
	};
}

/**
 * Lifecycle times: `startedAt` on the first change to `running`, `endedAt` on the change to `terminal`. Once set,
 * they carry over from the replaced record; records written before they existed lack them.
 */
function stampTimes(s: TransactionState, value: AnyTaskRecord, candidate: AnyTaskRecord | undefined): AnyTaskRecord {
	const status = value.state.status;
	const now = (stamps: boolean) => (stamps ? s.host.now() : undefined);
	const startedAt = candidate?.startedAt ?? value.startedAt ?? now(status === "running");
	const endedAt = candidate?.endedAt ?? value.endedAt ?? now(status === "terminal");
	if (startedAt === value.startedAt && endedAt === value.endedAt) return value;
	return {
		...value,
		...(startedAt === undefined ? {} : { startedAt }),
		...(endedAt === undefined ? {} : { endedAt }),
	};
}
