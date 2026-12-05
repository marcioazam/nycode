import type { Message, Models } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { TelemetryCarrier } from "@nycode/telemetry";
import type { SignalKey, SignalState, SignalToken } from "./definitions/signals.ts";
import type { ExecutionEnv } from "./env/index.ts";
import type { RegistrySnapshot } from "./harness/extensions/types.ts";
import type { Agent, Settings } from "./harness/settings.ts";
import type { ContextView, ConversationHandle, SettledTask } from "./harness/types.ts";
import type { CommitOptions, DocumentObserver, DocumentReader, Tx } from "./session-types.ts";
import type { Cursor, EntryQuery, Page } from "./storage/types.ts";

/** JSON object used as the root of every durable document. */
export type JsonObject = { [key: string]: JsonValue };

declare const idBrand: unique symbol;

/** Erased nominal number identifying one durable record kind. */
export type Id<Kind extends string, Type = unknown> = number & {
	readonly [idBrand]: {
		readonly kind: Kind;
		readonly type: Type;
	};
};

export type ConversationId = Id<"conversation">;
export type EntryId = Id<"entry">;
export type TaskId<Result = unknown> = Id<"task", Result>;
export type SubmissionId = Id<"submission">;
export type DocumentId = Id<"document">;

declare const seqBrand: unique symbol;

/** Strictly increasing sequence assigned to one atomic storage commit; gaps are permitted. */
export type Seq = number & { readonly [seqBrand]: "sequence" };

/** The root conversation always uses this reserved ID. */
export const ROOT_CONVERSATION_ID = 1 as ConversationId;

/** The task a report is about. */
export type ReportTask = {
	readonly id: TaskId;
	/** The task's registered name. */
	readonly kind: string;
	readonly conversationId: ConversationId;
};

/**
 * A host callback, by its `HarnessOptions` name; `env` is the environment builder, `models` a provider call, and
 * `telemetry` a telemetry adapter call made while a commit is published, which must not fail it.
 */
export type HostCallback = "now" | "settings" | "registry" | "env" | "models" | "setTimer" | "onWake" | "telemetry";

/**
 * What a report to `HarnessOptions.onReport` is about, by `kind` (`Report` adds the error). `extension`, where present,
 * names the extension whose code failed, when known; for a task's own code, the one that installed the definition the
 * task ran.
 * - `storage_failed`: the error failed the Session, which closes: a Storage error, often a platform reset.
 * - `task_faulted`: the task ended `faulted`: its phase threw (`reason: "threw"`), or its abort handler was cut off
 *   `settings.restartLimit` times (`reason: "restart_limit"`), as was a phase of a task of an extension's kind.
 * - `task_interrupted`: crashes ended the task: it ended itself after being cut off `settings.restartLimit` times in a
 *   row (`reason: "restart_limit"`; a tool call, a compaction, a generation), or a generation's run ended because the
 *   host kept stopping while the model answered (`reason: "interrupted"`). `restarts` is the task's count when it ended.
 * - `migration_failed`: the task's stored state could not be migrated; it is blocked until the registry changes.
 * - `task_outdated`: a running task keeps running under its old definition, which was uninstalled (`missing_task`)
 *   or replaced by one that cannot take over its state: older than the task (`task_too_old`), or newer without a
 *   `migrate` (`migration_failed`).
 * - `task_error`: the task's own `runtime.report()`, or a failure in running it.
 * - `extension_error`: a hook, a section, a wrapper, or a tool's invalid structured output; with the task that ran it,
 *   or, outside a task, the conversation whose agent was resolved.
 * - `host_error`: a host callback threw; with the task that called it, if one did.
 * - `listener_error`: a commit, close, watch, view, or document listener threw.
 */
export type ReportInfo =
	| { readonly kind: "storage_failed" }
	| {
			readonly kind: "task_faulted";
			readonly task: ReportTask;
			readonly extension?: string;
			readonly reason: "threw" | "restart_limit";
	  }
	| {
			readonly kind: "task_interrupted";
			readonly task: ReportTask;
			readonly extension?: string;
			readonly reason: "restart_limit" | "interrupted";
			readonly restarts: number;
	  }
	| { readonly kind: "migration_failed"; readonly task: ReportTask; readonly extension?: string }
	| {
			readonly kind: "task_outdated";
			readonly task: ReportTask;
			readonly extension?: string;
			readonly reason: "missing_task" | "task_too_old" | "migration_failed";
	  }
	| { readonly kind: "task_error"; readonly task: ReportTask; readonly extension?: string }
	| {
			readonly kind: "extension_error";
			readonly extension?: string;
			readonly task?: ReportTask;
			readonly conversationId?: ConversationId;
	  }
	| { readonly kind: "host_error"; readonly callback: HostCallback; readonly task?: ReportTask }
	| { readonly kind: "listener_error" };

/** One report to `HarnessOptions.onReport`: what it is about (`ReportInfo`, by `kind`) and the `error` reported. */
export type Report = ReportInfo & { readonly error: unknown };

/** Whose code a task's `runtime.report()` is about when not the task's own: an extension's, or a host callback. */
export type ReportFrom =
	| { readonly kind: "extension"; readonly extension?: string }
	| { readonly kind: "host"; readonly callback: HostCallback };

/**
 * A host timer, given as `HarnessOptions.setTimer`: call `callback` once, about `delayMs` from now, and return
 * a function that disarms it. `background` timers only free memory, and a host may decline one by returning
 * `undefined`, for example where a pending timer keeps the process from hibernating; the Harness then frees that memory
 * at later commits. Other timers pace or resume work: one the host throws on or declines is armed with `setTimeout`.
 * A timer should not fire early; callers check their clock again when it fires.
 */
export type SetTimer = (
	callback: () => void,
	delayMs: number,
	options: { readonly background: boolean },
) => (() => void) | undefined;

/** Live task record reserved by one invocation. */
export type RunningTask<I, S, R> = TaskRecord<I, S, R> & {
	readonly state: Extract<TaskState<S, R>, { readonly status: "running" }>;
};

/**
 * Next state a task commits for itself: a replacement checkpoint, a wait on tasks, a sleep, or its outcome. A returned `terminal` state is
 * stored as `completing` while ordinary owned work below the task is live (spec §5.5). A task never writes its own
 * `wake`: a commit of the same checkpoint keeps it, any other state drops it.
 */
export type NextTaskState<S, R> =
	| { readonly status: "running"; readonly checkpoint: S; readonly wake?: never; readonly outcome?: never }
	| Extract<TaskState<S, R>, { readonly status: "waiting" | "sleeping" | "terminal" }>;

/**
 * Runs one checkpoint phase. It must commit a changed checkpoint or a terminal outcome through `runtime.commit()`;
 * returning without durable progress faults the task.
 */
export type PhaseHandler<I, P, S, R, H extends object> = (
	task: RunningTask<I, P, R>,
	runtime: TaskRuntime<I, S, R, H>,
	context: Context,
) => Promise<void>;

/** Dispatches one hook of a task to every matching registered handler, in registry order of the phase snapshot. */
export interface HookRunner<H extends object> {
	/**
	 * Call `invoke` with each matching handler named `name`. An ordinary throw from `invoke` is reported and the next
	 * handler runs; once the invocation is signalled, the error propagates. Composition happens inside `invoke`.
	 */
	each<K extends keyof H>(name: K, invoke: (handler: NonNullable<H[K]>) => void | Promise<void>): Promise<void>;
}

/**
 * Operations of one task invocation. Every operation rejects after the invocation ends; watches acquired through it
 * stop at invocation end.
 */
export interface TaskRuntime<I, S, R, H extends object> extends DocumentObserver, DocumentReader {
	readonly taskId: TaskId<R>;
	readonly conversationId: ConversationId;
	/**
	 * Aborted when the run is signalled by `abortTask()`, the Harness closes, or the invocation ends. Work still using it
	 * after the invocation ended, such as a detached wait, is cancelled; it could not write anything anyway.
	 */
	readonly signal: AbortSignal;
	/** Registry snapshot of the current phase; refreshed at every phase boundary. */
	readonly registry: RegistrySnapshot;
	/** The task's conversation's agent, resolved at most once per phase, at first use, and fixed for the phase. */
	agent(context: Context): Promise<Agent>;
	/** `HarnessOptions.settings`, resolved at each access. */
	readonly settings: Settings;
	/** `HarnessOptions.models`, resolved at each access. */
	readonly models: Models;
	/** Calls `HarnessOptions.env` for the task's conversation; rejects with its error. */
	env(context: Context): Promise<ExecutionEnv | undefined>;
	/** Handlers of this task's name from the extensions its conversation selects, in extension order. */
	readonly hooks: HookRunner<H>;

	/**
	 * Commit on the Session line after rereading the task. Rejects when the task is terminal, the invocation ended, the
	 * Harness is closing, or, in a run invocation, the task carries an abort mark. A returned state replaces the task's
	 * state in the same commit; returning nothing leaves it unchanged. `tx.createTask()` defaults to the task's
	 * conversation. Inside the callback read only through `tx`: `snapshot()`, `watchDoc()`, `getTask()`, and the other Session and runtime reads may queue on the line the callback holds, and then never resolve.
	 * `options.persistence` may defer storing a commit that changes only documents (`CommitPersistence`); one that returns
	 * a state is immediate.
	 */
	commit(
		change: (
			tx: Tx,
			current: RunningTask<I, S, R>,
		) => NextTaskState<S, R> | undefined | Promise<NextTaskState<S, R> | undefined>,
		context: Context,
		options?: CommitOptions,
	): Promise<void>;
	/** Read a durable memo of this task. */
	memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	/** Store `candidate` unless a memo already exists; return the durable winner. */
	memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
	/**
	 * A signal key's committed state, the value migrated to the token's version; undefined while nothing came. Throws when
	 * the stored value cannot be migrated or the migrated value does not match the schema.
	 */
	readSignal<T>(token: SignalToken<T>, key: string, context: Context): Promise<SignalState<T> | undefined>;
	/** Committed task record. */
	getTask<T>(id: TaskId<T>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, T> | undefined>;
	/** Resolve with the task's terminal receipt; rejects when the invocation ends. */
	waitForTask<T>(id: TaskId<T>, context: Context): Promise<SettledTask<T>>;
	/**
	 * Abort a task this task owns, as `Harness.abortTask()` does, and resolve once it is terminal. Rejects for a task
	 * another owns; resolves at once for a terminal one.
	 */
	abortOwned(id: TaskId, context: Context): Promise<void>;
	/**
	 * Live tasks this task owns directly, in ID order: also those an earlier invocation created, before a restart. Tasks
	 * in conversations it owns are not included. Copies of the committed records.
	 */
	ownedTasks(context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue>[]>;
	/** Outcomes of terminal tasks, in order; rejects when one is missing or not terminal. Used after a wait. */
	outcomes<T>(ids: readonly TaskId<T>[], context: Context): Promise<TaskOutcome<T>[]>;
	/**
	 * Invocation-bound handle of an existing conversation, for example one this task owns; `undefined` when absent. Its
	 * operations and the submissions it returns reject after the invocation ends; admitted work stays durable.
	 */
	conversation(id: ConversationId, context: Context): Promise<ConversationHandle | undefined>;
	/** Committed entry visible from the task's conversation. */
	entry(id: EntryId, context: Context): Promise<EntryRecord | undefined>;
	/** Undefined when the entry is absent, not visible, or has another kind. */
	entry<D extends JsonValue>(token: Entry<D>, id: EntryId, context: Context): Promise<TypedEntry<D> | undefined>;
	/**
	 * Committed raw history of the task's conversation, fork-aware, as `Conversation.entries()`: every entry, also those a
	 * compaction summary or reset left behind. Entries never change, so a range bounded by entry IDs reads the same
	 * before and after a compaction, and in a rerun after a crash.
	 */
	entries(
		query: Omit<EntryQuery, "conversationId">,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>>;
	/** Committed raw active transcript and model context, optionally cut off at the visible entry `at`. */
	context(conversationId: ConversationId, context: Context, options?: { readonly at?: EntryId }): Promise<ContextView>;
	/** The Harness clock. */
	now(): number;
	/**
	 * Call `callback` once after about `delayMs` on the Harness's timer (`HarnessOptions.setTimer`), for pacing work
	 * inside a phase, such as throttled progress commits. Not durable: the invocation's end disarms it, and after its end
	 * nothing is armed. Returns a function that disarms it. Wait for time between phases with `sleepUntil()`.
	 */
	setTimer(callback: () => void, delayMs: number): () => void;
	/**
	 * Forward a non-fatal failure to `HarnessOptions.onReport`, with this task in its info: a `task_error` about the
	 * task's own code, or, with `from`, an `extension_error` about extension code it called, such as a section, or a
	 * `host_error` about a host callback, such as the environment builder.
	 */
	report(error: unknown, from?: ReportFrom): void;
	/**
	 * Commit a sleep: the task holds no invocation until the Harness clock reaches `until`, then resumes at `checkpoint`.
	 * Resolves once the sleep is stored, not when the time comes; the phase returns right after. Returning
	 * `{ status: "sleeping", until, checkpoint }` from `commit()` is the same sleep, for one that must commit together
	 * with other writes.
	 */
	sleepUntil(until: number, checkpoint: S, context: Context): Promise<void>;
}

/** Executable durable state machine definition, registered in the registry by `name`. */
export type TaskDefinition<I, S extends { phase: string }, R, H extends object> = {
	/** Registered task kind persisted in `TaskRecord.kind`. */
	readonly name: string;
	/** Definition version persisted with live input and checkpoints. */
	readonly version: number;
	/** First durable checkpoint for a newly created task. */
	initial(input: I): S;
	/** Exhaustive phase map; each handler receives the task narrowed to its phase. */
	readonly phases: {
		readonly [P in S["phase"]]: PhaseHandler<I, Extract<S, { phase: P }>, S, R, H>;
	};
	/** Runs in a fresh invocation after an abort mark and must commit a terminal outcome. */
	abort(task: RunningTask<I, S, R>, runtime: TaskRuntime<I, S, R, H>, context: Context): Promise<void>;
	/** Convert a record stored by any older supported version; runs at reservation. */
	migrate?(
		input: JsonValue,
		checkpoint: JsonValue,
		fromVersion: number,
	): {
		input: I;
		checkpoint: S;
	};
	readonly hooks?: H;
};

/** Typed executable task definition. */
export interface Task<I, S extends { phase: string }, R, H extends object> {
	readonly definition: TaskDefinition<I, S, R, H>;
}

/** Who owns a task: its conversation (a top-level task) or another task of the same conversation (a child task). */
export type TaskOwnership = { readonly kind: "conversation" } | { readonly kind: "task"; readonly taskId: TaskId };

/**
 * How a waiting task treats the tasks it waits on (spec §5.5): `allSettled` resumes once every task in `on` is terminal,
 * `failFast` too but aborts the others once one fails, `any` once at least one is terminal.
 */
export type JoinPolicy = "failFast" | "allSettled" | "any";

/**
 * Why parked work runs again, as the reservation that woke it recorded: `time` (the sleep's `until`, no signals listed),
 * `expired` (`until` came before any listed signal), `signal` (the key whose value woke it; read the value with
 * `readSignal()`), `tasks` (the terminal tasks of the wait's `on` at the reservation). Kept until the task commits another
 * checkpoint, parks, or ends.
 */
export type WakeReason =
	| { readonly reason: "time" }
	| { readonly reason: "expired" }
	| { readonly reason: "signal"; readonly signal: string; readonly key: string }
	| { readonly reason: "tasks"; readonly ended: readonly TaskId[] };

/** Creation options for a durable task. */
export type TaskOptions = {
	/** Omitted: inherit the creator's carrier. "root": start at the adapter root without a stored carrier. */
	readonly trace?: TelemetryCarrier | "root";
	/** Immutable creation-time links, attached to the spans of this task's first invocation. */
	readonly links?: readonly TelemetryCarrier[];
	/** Required: a task always names its owner (spec §5.5). */
	readonly ownership: TaskOwnership;
	/**
	 * Default: the owner task's conversation, or the transaction's bound conversation; required for conversation-owned
	 * tasks created by Session commits that are not bound to a conversation.
	 */
	readonly conversationId?: ConversationId;
	/** Conversation-owned tasks only: excluded from ordinary idle waits, conversation aborts, and cascades. */
	readonly background?: boolean;
	/**
	 * Its creator awaits it only in memory and does not resume after a restart, so it is pointless once the Harness that
	 * created it is gone. When scheduling starts in a later Harness, the task, if still live, is abort-marked with reason
	 * `restart`, and the mark cascades to its ordinary owned work, before any of it runs again.
	 */
	readonly abandonOnRestart?: boolean;
};

/** Ownership selected explicitly whenever a conversation is created. */
export type ConversationOwnership = { readonly kind: "ownerless" } | { readonly kind: "task"; readonly taskId: TaskId };

/** Immutable identity, history ancestry, and task ownership of a transcript scope. */
export type ConversationRecord = {
	readonly id: ConversationId;
	/** Fork source and inclusive parent entry through which history is inherited. */
	readonly parent?: {
		readonly conversationId: ConversationId;
		readonly at: EntryId;
	};
	/** Creator edge used for attribution, subtree abort, and subtree idle waits. */
	readonly owner?: {
		readonly conversationId: ConversationId;
		readonly taskId: TaskId;
	};
};

/** An immutable override of one visible entry's contribution to model context. */
export type ContextEdit = {
	/** Entry whose model messages are omitted or replaced. */
	readonly target: EntryId;
} & (
	| {
			readonly action: "omit";
			readonly messages?: never;
	  }
	| {
			readonly action: "replace";
			/** Messages contributed instead of the target entry's model messages. */
			readonly messages: readonly Message[];
	  }
);

/** Immutable transcript event with separate model-facing and application-facing payloads. */
export type EntryRecord = {
	readonly id: EntryId;
	readonly conversationId: ConversationId;
	/** Application-defined entry discriminator. */
	readonly kind: string;
	/** Messages contributed to model context; absent for display or bookkeeping entries. */
	readonly model?: readonly Message[];
	/** JSON payload consumed by views, extensions, or bookkeeping logic. */
	readonly data?: JsonValue;
	/** First entry in the active context selected by this entry. */
	readonly head?: EntryId;
	/** Context-only overrides of earlier visible entries. */
	readonly edits?: readonly ContextEdit[];
	/** Task that appended this entry, when it was produced by durable work. */
	readonly byTaskId?: TaskId;
};

/** Entry content supplied before the Session assigns identity and task attribution. */
export type EntryDraft = Omit<EntryRecord, "id" | "conversationId" | "byTaskId" | "head"> & {
	/** `"self"` starts active context at the newly assigned entry ID. */
	readonly head?: EntryId | "self";
};

/** Entry whose `data` has type `D`; `never` means the kind carries no data. */
export type TypedEntry<D extends JsonValue> = Omit<EntryRecord, "data"> &
	([D] extends [never] ? { readonly data?: never } : { readonly data: D });

/** Entry content of a typed kind; the token supplies `kind`. */
export type TypedEntryDraft<D extends JsonValue> = Omit<EntryDraft, "kind" | "data"> &
	([D] extends [never] ? { readonly data?: never } : { readonly data: D });

/** Typed entry kind with a narrowing guard. */
export interface Entry<D extends JsonValue = never> {
	readonly kind: string;
	is(entry: EntryRecord | undefined): entry is TypedEntry<D>;
}

/** Identity fields shared by every durable submission state. */
type SubmissionRecordBase = {
	/** Adapter-owned context of the admission span; absent without propagation. */
	readonly trace?: TelemetryCarrier;
	readonly id: SubmissionId;
	readonly conversationId: ConversationId;
	/** Host-provided deduplication key, scoped to the conversation. */
	readonly requestId?: string;
	/** The task to deliver `SubmissionSettled` to under `key` when the submission settles. */
	readonly notify?: SubmissionNotify;
};

/** Where a settling submission delivers `SubmissionSettled`: a task, and the key it sleeps on. */
export type SubmissionNotify = { readonly taskId: TaskId; readonly key: string };

/** Durable lifecycle of one admitted user input, passive entry write, or continue. */
export type SubmissionRecord =
	| (SubmissionRecordBase & {
			readonly type: "input";
	  } & (
				| {
						/** Admitted but not yet represented in the transcript. */
						readonly status: "queued";
						readonly entry?: never;
						readonly answer?: never;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** Added to the transcript and owned by an active run. */
						readonly status: "placed";
						readonly entry: EntryId;
						readonly answer?: never;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** Successfully answered user input. */
						readonly status: "done";
						readonly entry: EntryId;
						readonly answer: EntryId;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** Terminal input that can no longer receive an answer. */
						readonly status: "unanswered";
						readonly entry?: EntryId;
						readonly answer?: never;
						readonly reason: string;
						readonly detail?: JsonValue;
				  }
			))
	| (SubmissionRecordBase & {
			readonly type: "write";
	  } & (
				| {
						/** Admitted but not yet appended to the transcript. */
						readonly status: "queued";
						readonly entry?: never;
						readonly answer?: never;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** Successfully appended passive entry. */
						readonly status: "done";
						readonly entry: EntryId;
						readonly answer?: never;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** Terminal passive write that could not be placed. */
						readonly status: "unanswered";
						readonly entry?: never;
						readonly answer?: never;
						readonly reason: string;
						readonly detail?: JsonValue;
				  }
			))
	| (SubmissionRecordBase & {
			/** A run started without a user message; it places no entry and is never queued. */
			readonly type: "continue";
	  } & (
				| {
						/** Owned by an active run. */
						readonly status: "placed";
						readonly entry?: never;
						readonly answer?: never;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** The run answered. */
						readonly status: "done";
						readonly entry?: never;
						readonly answer: EntryId;
						readonly reason?: never;
						readonly detail?: never;
				  }
				| {
						/** The run ended without an answer. */
						readonly status: "unanswered";
						readonly entry?: never;
						readonly answer?: never;
						readonly reason: string;
						readonly detail?: JsonValue;
				  }
			));

/** Terminal status staged for a submission; identity, type, and entry come from its current record. */
export type SubmissionSettlement =
	| { readonly status: "done"; readonly answer: EntryId }
	| { readonly status: "unanswered"; readonly reason: string; readonly detail?: JsonValue };

/** Submission fields supplied before the Session assigns an ID. */
export type SubmissionCreate = SubmissionRecord extends infer Record
	? Record extends SubmissionRecord
		? Omit<Record, "id">
		: never
	: never;

/** JSON-safe error snapshot persisted instead of a runtime `Error` object. */
export type TaskOutcomeError = {
	readonly message: string;
	/** Optional structured diagnostic data for inspection or recovery. */
	readonly detail?: JsonValue;
};

/** Durable reason and optional result recorded when a task becomes terminal. */
export type TaskOutcome<R> =
	| {
			readonly status: "completed";
			readonly result: R;
			readonly error?: never;
			readonly reason?: never;
	  }
	/** Expected task or domain failure explicitly committed by its implementation. */
	| {
			readonly status: "failed";
			readonly error: TaskOutcomeError;
			readonly result?: R;
			readonly reason?: never;
	  }
	/** Explicit cancellation handled by the task's abort protocol. */
	| {
			readonly status: "aborted";
			readonly reason?: string;
			readonly result?: R;
			readonly error?: never;
	  }
	/** Task that cannot resume because its definition or migration is unavailable. */
	| {
			readonly status: "orphaned";
			readonly reason: string;
			readonly result?: never;
			readonly error?: never;
	  }
	/** Runtime-detected contract failure, such as an uncaught throw or no durable progress. */
	| {
			readonly status: "faulted";
			readonly error: TaskOutcomeError;
			readonly result?: never;
			readonly reason?: never;
	  };

/** Complete durable execution state of a task. */
export type TaskState<S, R> =
	| {
			/** Eligible for scheduling. */
			readonly status: "pending";
			/** Complete durable state from which execution resumes. */
			readonly checkpoint: S;
			/** Why the task woke from its last wait or sleep, kept while it runs at the checkpoint it woke at. */
			readonly wake?: WakeReason;
			readonly outcome?: never;
	  }
	| {
			/** Reserved by one in-memory task invocation. */
			readonly status: "running";
			/** Complete durable state from which execution resumes. */
			readonly checkpoint: S;
			/** Why the task woke from its last wait or sleep, kept while it runs at the checkpoint it woke at. */
			readonly wake?: WakeReason;
			readonly outcome?: never;
	  }
	| {
			/** Parked without an invocation until every task in `on` is terminal; then resumes at `checkpoint`. */
			readonly status: "waiting";
			readonly checkpoint: S;
			readonly on: readonly TaskId[];
			readonly policy: JoinPolicy;
			readonly outcome?: never;
	  }
	| {
			/**
			 * Parked without an invocation until the Harness clock reaches `until`, in milliseconds on the
			 * `HarnessOptions.now` clock, or one of `signals` holds a value no wake used, whichever comes first; then resumes
			 * at `checkpoint`. Needs `until` or a non-empty `signals`. An abort mark does not wait for it.
			 */
			readonly status: "sleeping";
			readonly checkpoint: S;
			readonly until?: number;
			readonly signals?: readonly SignalKey<unknown>[];
			readonly outcome?: never;
	  }
	| {
			/** Outcome decided; becomes terminal once no ordinary owned work below is live. Runs no more code. */
			readonly status: "completing";
			readonly checkpoint?: never;
			readonly outcome: TaskOutcome<R>;
	  }
	| {
			/** Permanently settled durable result receipt. */
			readonly status: "terminal";
			readonly checkpoint?: never;
			readonly outcome: TaskOutcome<R>;
	  };

/** Identity, definition, and scheduling fields shared by every task state. */
type TaskRecordBase<I, R> = {
	/** Adapter-owned context that created this task; phase invocations extract it as their parent. */
	readonly trace?: TelemetryCarrier;
	/** Immutable creation-time links for the task's first invocation. */
	readonly links?: readonly TelemetryCarrier[];
	readonly id: TaskId<R>;
	readonly conversationId: ConversationId;
	/** Registered task definition name. */
	readonly kind: string;
	/** Definition version used to migrate live input and checkpoints. */
	readonly version: number;
	/** Original task input retained while the task is live or terminal. */
	readonly input: I;
	/** Owning task of a child task; absent for a task its conversation owns. Immutable. */
	readonly owner?: TaskId;
	/** Whether this conversation-owned task is excluded from ordinary idle waits, conversation aborts, and cascades. */
	readonly background: boolean;
	/** Durable abort mark checked before run-mode progress is committed. */
	readonly abortRequested: boolean;
	/**
	 * Why the mark was set when not by an abort request: `restart` for a task abandoned after a restart
	 * (`TaskOptions.abandonOnRestart`) or below one. Such a task waits for its definition instead of becoming `orphaned`.
	 * A later abort request clears it.
	 */
	readonly abortReason?: "restart";
	/** Set from `TaskOptions.abandonOnRestart`. Immutable. */
	readonly abandonOnRestart?: true;
	/**
	 * Wall-clock milliseconds of the first change to `running`, stamped by the Session. Kept through waits and recovery,
	 * so the span to `endedAt` includes them. Absent before the task first runs, and on records written by earlier
	 * versions.
	 */
	readonly startedAt?: number;
	/** Wall-clock milliseconds of the change to `terminal`, stamped by the Session; absent while live. */
	readonly endedAt?: number;
	/**
	 * How many times in a row a crash, eviction, or reset cut the task off while it ran, without the task changing its
	 * state since; open counts them, and a close does not. At `HarnessSettings.restartLimit` the task ends (the built-in
	 * tasks end themselves, visibly; the scheduler faults any other kind), and a generation reads it to charge an
	 * interrupted model request as a failed attempt.
	 */
	readonly restarts?: number;
};

/** Complete replacement record for one durable task state machine. */
export type TaskRecord<I, S, R> = TaskRecordBase<I, R> &
	(
		| {
				readonly state: Extract<
					TaskState<S, R>,
					{ readonly status: "pending" | "running" | "waiting" | "sleeping" }
				>;
				/** Small first-writer-wins values retained while the task can run. */
				readonly memos?: Readonly<Record<string, JsonValue>>;
		  }
		| {
				readonly state: Extract<TaskState<S, R>, { readonly status: "completing" | "terminal" }>;
				readonly memos?: never;
		  }
	);

/** Persisted lifecycle record for one create-to-retire document incarnation. */
export type DocumentRecord = {
	/** Unique incarnation ID; never reused when the same logical document is recreated. */
	readonly id: DocumentId;
	/** Stable document definition kind. */
	readonly kind: string;
	/** Family member key; absent for singleton documents. */
	readonly key?: string;
	/** Commit that created the incarnation, stamped by storage. */
	readonly createdAt: Seq;
	/** Commit that retired the incarnation; absent while it is current. */
	readonly retiredAt?: Seq;
} & (
	| {
			readonly scope: { readonly kind: "session" };
			readonly history?: never;
			readonly fork?: never;
	  }
	| ({ readonly scope: { readonly kind: "conversation"; readonly conversationId: ConversationId } } & (
			| {
					/** Retain only current state. */
					readonly history: "latest";
					/** Initialize a fork from current source state or the definition's initial value. */
					readonly fork: "current" | "initial";
			  }
			| {
					/** Retain history needed for as-of reads. */
					readonly history: "rewindable";
					/** Initialize a fork at its cutoff, from current state, or from the initial value. */
					readonly fork: "asOf" | "current" | "initial";
			  }
	  ))
	| {
			readonly scope: { readonly kind: "task"; readonly taskId: TaskId };
			readonly history?: never;
			readonly fork?: never;
	  }
);

/** Fields supplied when storage creates and stamps a new `DocumentRecord`. */
export type DocumentCreate = DocumentRecord extends infer Record
	? Record extends DocumentRecord
		? Omit<Record, "createdAt" | "retiredAt">
		: never
	: never;
