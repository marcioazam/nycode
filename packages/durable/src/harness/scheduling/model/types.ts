/** Types of the task scheduler: records, invocations, ownership nodes, options and decisions. */
import type { Models } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { TelemetryCarrier } from "@nycode/telemetry";
import type { ExecutionEnv } from "../../../env/index.ts";
import type { SessionImpl } from "../../../session/session.ts";
import type { Transaction } from "../../../session/transaction.ts";
import type { DocumentWatch } from "../../../session-types.ts";
import type { Storage, StorageWrite } from "../../../storage/types.ts";
import type { Timers } from "../../../timers.ts";
import type {
	ConversationId,
	JsonObject,
	ReportInfo,
	RunningTask,
	TaskDefinition,
	TaskId,
	TaskOutcome,
	TaskRecord,
	TaskRuntime,
	TaskState,
	WakeReason,
} from "../../../types.ts";
import type { RegistryReader, RegistrySnapshot } from "../../extensions/types.ts";
import type { Agent, Settings } from "../../settings.ts";
import type { AnyTask, ConversationHandle, HarnessOptions, Wake } from "../../types.ts";

export type AnyTaskRecord = TaskRecord<JsonValue, JsonValue, JsonValue>;
/** A record that can still run code: pending, running, waiting, or sleeping. */
export type RunnableTaskRecord = Extract<
	AnyTaskRecord,
	{ readonly state: { readonly status: "pending" | "running" | "waiting" | "sleeping" } }
>;
export type Checkpoint = { readonly phase: string; readonly attempt?: number };
export type ErasedDefinition = TaskDefinition<JsonValue, Checkpoint, JsonValue, object>;
export type ErasedRuntime = TaskRuntime<JsonValue, Checkpoint, JsonValue, object>;
export type ErasedRunningTask = RunningTask<JsonValue, Checkpoint, JsonValue>;

/** What `blockedReason()` reads of a task: the task graph keeps only this of each record. */
export type BlockedSubject = Pick<AnyTaskRecord, "id" | "kind" | "version" | "abortRequested" | "abortReason"> & {
	readonly status: TaskState<JsonValue, JsonValue>["status"];
};

/** Why a task cannot be reserved: no registered definition can take it. Derived from the registry. */
export type BlockedReason = "missing_task" | "task_too_old" | "migration_failed";

export type Resolution =
	| { readonly kind: "ready"; readonly task: AnyTask; readonly record: RunnableTaskRecord }
	| { readonly kind: "blocked"; readonly reason: BlockedReason };

/** A definition that can take a record, or why none can; deciding it runs no task code. */
export type Fit =
	| { readonly kind: "fits"; readonly task: AnyTask; readonly migrates: boolean }
	| { readonly kind: "blocked"; readonly reason: BlockedReason; readonly error?: unknown };

/** One in-memory execution of a task in run or abort mode. */
export type Invocation = {
	readonly taskId: TaskId<JsonValue>;
	readonly kind: string;
	/** The extension that installed the definition this invocation runs, as of its reservation; none for a built-in. */
	readonly extension: string | undefined;
	readonly conversationId: ConversationId;
	readonly mode: "run" | "abort";
	readonly controller: AbortController;
	links?: readonly TelemetryCarrier[] | undefined;
	/** Context passed to handlers; cancelled by `controller`. */
	context: Context;
	/** Keeps the terminal state available after it leaves the live index. Released when the invocation finishes. */
	record?: TaskRecord<JsonValue, Checkpoint, JsonValue> | undefined;
	fault?: Extract<TaskOutcome<JsonValue>, { readonly status: "faulted" }> | undefined;
	/** Watches acquired through the runtime; stopped at invocation end. */
	readonly watches: Set<DocumentWatch<JsonObject>>;
	/** Timers armed through the runtime; disarmed at invocation end. */
	readonly timers: Set<() => void>;
	ended: boolean;
	readonly done: Promise<void>;
	readonly finish: () => void;
};

/** What a runtime reads for the phase handler it serves: the phase's snapshot and task, and its lazily resolved agent. */
export type Phase = {
	readonly snapshot: () => RegistrySnapshot;
	readonly task: () => AnyTask;
	agent: Promise<Agent> | undefined;
};

export type Reservation = {
	readonly invocation: Invocation;
	readonly task: AnyTask;
	readonly snapshot: RegistrySnapshot;
	/** Registry publications seen when `snapshot` was taken (`publications`). */
	readonly publication: number;
};

/** Replacement definition already reported as unable to take over, per invocation. */
export type ReportedTask = { readonly task: AnyTask | undefined } | undefined;

/** Outcome of the phase that just returned, judged by the next step. */
export type PhaseResult = { readonly checkpoint: Checkpoint; readonly failure?: { readonly error: unknown } };

/**
 * Step decision, made in a decision region: continue with the next phase, end the invocation, or end it by writing
 * `faulted`.
 */
export type StepPlan =
	| { readonly kind: "continue" | "progress" | "end" | "cascade" }
	| { readonly kind: "fault"; readonly error: unknown };

/** Terminal outcomes the scheduler writes without running task code. */
export type SchedulerOutcome = Extract<TaskOutcome<JsonValue>, { readonly status: "faulted" | "orphaned" }>;

/** An invocation a conversation handle is bound to: its signal, and a check that throws once it ended. */
export type InvocationBinding = { readonly signal: AbortSignal; check(): void };

/** The immutable ownership fields of a task. */
export type TaskNode = Pick<AnyTaskRecord, "conversationId" | "owner" | "background">;

/** Where a walk up the ownership tree continues: an owner task, or a conversation. */
export type Up =
	| { readonly kind: "task"; readonly task: TaskId }
	| { readonly kind: "conversation"; readonly conversation: ConversationId };

/** One step of a walk up: an owner task with its node, a conversation, or an owner edge that is not loaded yet. */
export type Step =
	| { readonly kind: "task"; readonly task: TaskId; readonly node: TaskNode }
	| { readonly kind: "conversation"; readonly conversation: ConversationId }
	| { readonly kind: "unknown" };

/** Candidate records a commit staged; they override committed records in ownership walks. */
export type Overlay = {
	readonly tasks: ReadonlyMap<TaskId, AnyTaskRecord>;
	readonly edges: ReadonlyMap<ConversationId, TaskId | null>;
	/** Links to the staged tasks `below` does not list, by parent node, for walks down; built at first use. */
	links?: ReadonlyMap<Node, ReadonlySet<Node>>;
};

/** An overlay whose candidate records the finalize pass stages and takes back itself (`overlayOf()` builds a `Map`). */
export type StagedOverlay = Overlay & { readonly tasks: Map<TaskId, AnyTaskRecord> };

/** Tasks a finalize pass has made terminal in its commit so far. */
export type Finalized = { has(id: TaskId): boolean };

/** A node of the downward index: a task, or a conversation as `c<id>`. */
export type Node = TaskId | `c${number}`;

/** Where ordinary ownership traversal starts: one conversation, or every ownerless conversation. */
export type Scope =
	| { readonly kind: "conversation"; readonly conversation: ConversationId }
	| { readonly kind: "roots" };

export type TaskSchedulerOptions = {
	readonly telemetry?: HarnessOptions["telemetry"] | undefined;
	readonly session: SessionImpl;
	readonly storage: Storage;
	readonly registry: RegistryReader;
	/** The host's current model access (`HarnessOptions.models`); read at each access. */
	readonly models: () => Models;
	/** Resolve a conversation's agent against a snapshot; the runtime calls it at most once per phase. */
	readonly agent: (conversationId: ConversationId, snapshot: RegistrySnapshot, context: Context) => Promise<Agent>;
	/** Resolve the settings; read at each access. */
	readonly settings: () => Settings;
	/** Build a conversation's environment with `HarnessOptions.env`. */
	readonly env: (conversationId: ConversationId, context: Context) => Promise<ExecutionEnv | undefined>;
	readonly now: () => number;
	/** `HarnessOptions.onWake`: replaces the timer for sleeping tasks. */
	readonly onWake: ((wake: Wake) => void) | undefined;
	/** The host's timers (`HarnessOptions.setTimer`). */
	readonly timers: Timers;
	/** While closing, on the line after admitted commits settle, write what the callback returns straight to Storage. */
	readonly writeAtClose: (writes: () => readonly StorageWrite[]) => Promise<void>;
	readonly report: (error: unknown, info: ReportInfo, context?: Context) => void;
	/**
	 * Task kinds whose run phases end the task themselves once it was cut off `settings.restartLimit` times (the
	 * built-in tasks, from `TaskRecord.restarts`); the scheduler ends a task of any other kind `faulted` instead.
	 */
	readonly limitsRestarts: (kind: string) => boolean;
	/**
	 * Whether the `abandonOnRestart` children of `owner` are kept after a restart (spec suspendable §2.5): its record
	 * says it was not cut off while running, as a tool call parked or not started yet. Wins over the child's flag.
	 */
	readonly keepsAbandoned: (owner: AnyTaskRecord) => boolean;
	/**
	 * Whether a sleeping task is parked at gates its phase asks again on every wake (spec suspendable §5.2), as a tool
	 * call before its intent: a registry publication, open, and a sleep committed under an outdated snapshot wake it.
	 */
	readonly gated: (record: AnyTaskRecord) => boolean;
	/** Harness cleanup staged in the commit that makes an outcome the scheduler wrote itself terminal. */
	readonly settleOutcome: (tx: Transaction, record: AnyTaskRecord, outcome: SchedulerOutcome) => Promise<void>;
	/** Withdraw a conversation's queued inputs, for conversation abort and abort cascades. */
	readonly withdrawInputs: (tx: Transaction, conversationId: ConversationId) => Promise<void>;
	/** Invocation-bound handle of an existing conversation, for task runtimes and tools. */
	readonly conversation: (
		id: ConversationId,
		binding: InvocationBinding,
		context: Context,
	) => Promise<ConversationHandle | undefined>;
	/** Context for scheduler commits and invocations; carries no caller cancellation. */
	readonly context: Context;
	/**
	 * `HarnessOptions.readOnly`: open loads live tasks as committed, `running` ones included, and the scheduler never
	 * commits, runs anything, or asks for a wakeup.
	 */
	readonly readOnly?: boolean | undefined;
};

/** A reservation pass's decision (`planReservation()`). */
export interface ReservationPlan {
	readonly dropped: readonly TaskId[];
	readonly cascade: boolean;
	readonly ready: readonly { readonly record: RunnableTaskRecord; readonly woke: Woke | undefined }[];
}

/** How a reservation in run mode ends a wait or a sleep: its wake, and the signal memos it marks consumed or expired. */
export type Woke = { readonly wake: WakeReason; readonly memos: Readonly<Record<string, JsonValue>> };
