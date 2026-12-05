import type { ClientIdentity, Message, Models, Tool, ToolResultMessage, Usage, UserMessage } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { WatchHandle } from "@nycode/chord/watch";
import type { Static } from "@nycode/schema";
import type { TelemetryContext } from "@nycode/telemetry";
import type { SignalKey, SignalResult, SignalState, SignalToken } from "../definitions/signals.ts";
import type { ExecutionEnv, ShellOutputSkip, ShellOutputWindow } from "../env/index.ts";
import type {
	CommitOptions,
	DocumentObserver,
	DocumentReader,
	Observation,
	Observer,
	Session,
	Tx,
} from "../session-types.ts";
import type { Cursor, EntryQuery, Page } from "../storage/types.ts";
import type {
	ConversationId,
	ConversationRecord,
	Entry,
	EntryDraft,
	EntryId,
	EntryRecord,
	JoinPolicy,
	JsonObject,
	Report,
	SetTimer,
	SubmissionId,
	SubmissionNotify,
	SubmissionRecord,
	Task,
	TaskId,
	TaskOptions,
	TaskRecord,
	TaskState,
	TypedEntry,
	WakeReason,
} from "../types.ts";
import type { ConversationView, ConversationWindow } from "./conversation-view/view.ts";
import type { UsageState } from "./documents/usage.ts";
import type { RegistryReader, RegistrySnapshot } from "./extensions/types.ts";
import type { TaskGraph, TaskGraphWatch } from "./scheduling/task-graph.ts";
import type {
	Agent,
	AgentChange,
	CompactionResult,
	ConversationCreateOptions,
	ConversationInit,
	HarnessSettings,
} from "./settings.ts";

/** Provider and model ID resolved through nycode-ai `Models`. */
export type ModelRef = {
	readonly provider: string;
	readonly modelId: string;
};

export type UserInput = UserMessage["content"];

/**
 * The entry an input is placed as, instead of `nycode.user`: an application kind, and data the transcript shows, such as its
 * author. Its model message is still the input's user message.
 */
export type InputEntry = { readonly kind: string; readonly data?: JsonValue };

/**
 * Host submission: user input that may start a run, a passive entry write, or a continue: a run without a new user
 * message, for an idle conversation whose context the model still owes an answer (it ends in a user message or tool
 * results, for example after a run that ended without an answer).
 */
export type SubmissionDraft = {
	readonly requestId?: string;
	/**
	 * When the submission settles, deliver `SubmissionSettled` (the settled record) to `notify.taskId` under
	 * `notify.key`, in the settling commit; a delivery the task refuses (`closed`, `not_found`) fails nothing. A
	 * submission that settles before the task sleeps on the key wakes the sleep at once.
	 */
	readonly notify?: SubmissionNotify;
} & (
	| {
			readonly type: "input";
			readonly content: UserInput;
			readonly whenBusy?: "steer" | "followUp" | "reject";
			/**
			 * `reject`: an idle conversation (no run) rejects the input with `ConversationIdle` and writes nothing, so the input
			 * never starts a run of its own. With `whenBusy: "steer"` it steers the current run or is refused; a run that
			 * answered and waits for its `afterRun` tasks is still busy, and such an input queues and starts the next run.
			 */
			readonly whenIdle?: "reject";
			/**
			 * What `Conversation.abort()` and abort cascades do with the input while it is queued: `withdraw` (default)
			 * settles it `unanswered` with reason `aborted`; `keep` leaves it queued, as a failed run leaves its queue under
			 * `afterFailedRun: "keep"`, so the next input places it and that run answers it. For input its sender cannot
			 * take back, such as another agent's message. `Submission.abort()` withdraws it either way.
			 */
			readonly onAbort?: "withdraw" | "keep";
			/** Place the input as this entry; default `nycode.user` without data. The kind must not start with `nycode.`. */
			readonly entry?: InputEntry;
	  }
	| {
			readonly type: "write";
			readonly entry: EntryDraft;
			readonly content?: never;
			readonly whenBusy?: never;
			readonly whenIdle?: never;
	  }
	| {
			/**
			 * Start a run on the context as it is, without a user message. Only when idle: a busy conversation rejects it with
			 * `ConversationBusy`, and it never queues. Items kept in `nycode.inbox` are placed first and join the run. A context
			 * with nothing to answer (empty, or ending in an answer, also a text answer cut off at its output limit) ends the
			 * run without a request, `unanswered` with `nothing_to_answer`. A cut-off answer with tool calls is continued:
			 * its calls never ran, and the context ends in their error results (`missing_result`).
			 */
			readonly type: "continue";
			readonly content?: never;
			readonly entry?: never;
			readonly whenBusy?: never;
			readonly whenIdle?: never;
	  }
);

export type InputSubmissionDraft = Extract<SubmissionDraft, { readonly type: "input" }>;

export type SettledSubmissionRecord = SubmissionRecord & {
	readonly status: "done" | "unanswered";
};

/** Awaitable host object for one durably admitted submission. */
export interface Submission {
	readonly id: SubmissionId;
	status(context: Context): Promise<SubmissionRecord>;
	wait(context: Context): Promise<SettledSubmissionRecord>;
	abort(context: Context): Promise<"aborted" | "already_placed" | "settled">;
}

export type SettledTask<R> = TaskRecord<JsonValue, JsonValue, R> & {
	readonly state: Extract<TaskState<JsonValue, R>, { readonly status: "terminal" }>;
};

/** Erased executable task definition stored in the registry. */
export type AnyTask = {
	readonly definition: {
		readonly name: string;
		readonly version: number;
		readonly initial: unknown;
		readonly phases: Readonly<Record<string, unknown>>;
		readonly abort: unknown;
		readonly migrate?: unknown;
		readonly hooks?: object;
	};
};

/** Options of `Conversation.abort()`. */
export type ConversationAbortOptions = {
	/**
	 * Cross background boundaries: mark every live task reached ignoring the background flag when the abort is admitted,
	 * withdraw the queued inputs of every conversation reached, and wait until those tasks are terminal and the
	 * conversation is ordinarily idle. Background work created afterwards is neither marked nor awaited.
	 */
	readonly background?: boolean;
};

/** Hook handler map declared by a task definition. */
export type HooksOf<K> = K extends Task<infer _I, infer _S, infer _R, infer H> ? H : never;

/**
 * Invocation-bound conversation operations for tasks and tools. Rejects after the invocation ends. `submit` and `admit`
 * take any submission, as `Conversation.submit()` and `Conversation.admit()`: a subagent's conversation is an ordinary
 * one, so a tool may also continue it, and a task may admit a submission in the same commit as its own writes
 * (`runtime.commit()`); entries the admission appends there carry the task's `byTaskId`. `admit` also rejects once the
 * invocation is aborted.
 */
export interface ConversationHandle {
	readonly id: ConversationId;
	submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
	admit(tx: Tx, submission: SubmissionDraft): Promise<SubmissionId>;
	/** `Conversation.abort()`: withdraw queued inputs, abort the ordinary ownership scope, and wait until it is idle. */
	abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
	/** Resolve when the conversation's ordinary ownership scope has no live non-background task. */
	waitForIdle(context: Context): Promise<void>;
}

/** Post-tools controls requested by a tool result. */
export type ToolControl = {
	readonly addTools?: readonly string[];
	/** End the run without another model request when every result of the round sets it to `true`; `false` is a no-op. */
	readonly terminate?: boolean;
	/**
	 * Start a new context with this text as its user message, as `reset(handoff)` writes, and continue the run there.
	 * The last handoff in call order wins.
	 */
	readonly handoff?: string;
};

/** Remark about a call for the model and the UI, such as truncation or a spill path; never part of the tool's data. */
export type ToolDiagnostic = {
	readonly severity: "info" | "warn" | "error";
	readonly message: string;
	readonly code?: string;
};

/**
 * What a tool returns, on three channels: `output` for the model, `structuredOutput` for programs that call the tool
 * (`executeTool()` callers, code mode scripts), and `details` for UIs.
 */
export type ToolExecutionResult<TDetails extends JsonValue = JsonValue> = {
	/** For the model. Omitted: the retained `output()` text. */
	readonly output?: ToolResultMessage["content"];
	/**
	 * For programs. Required unless `isError` when the tool declares `structuredOutputSchema`, and validated against it;
	 * not allowed without one, where programs get the output itself (`NestedToolExecutionResult.structuredOutput`).
	 */
	readonly structuredOutput?: JsonValue;
	readonly isError?: boolean;
	/** Omitted: the last `details()` value becomes the details. */
	readonly details?: TDetails;
	/** Added after those recorded through `api.diagnostic()`. */
	readonly diagnostics?: readonly ToolDiagnostic[];
	/** Spend of the execution itself, such as a model call; stored on the result and in `nycode.usage.tools`. */
	readonly usage?: Usage;
	readonly control?: ToolControl;
	/** A result is no park (`ToolPark`): only parks have a `kind`. */
	readonly kind?: never;
};

/**
 * Result of a nested call, as `executeTool()` returns it. Programs read `structuredOutput`; the output for the model
 * is not kept, and `control` does not apply.
 */
export type NestedToolExecutionResult = {
	/** The nested call's tool task. */
	readonly taskId: TaskId;
	/**
	 * The tool's value for programs. A tool with `structuredOutputSchema`: its validated `structuredOutput`, also on an
	 * error result that has one; absent otherwise, and an error's text is then in an error diagnostic. A tool without:
	 * its bounded output, success or error, as a string for one text item, an `ImageContent` for one image, `""` for
	 * none, and the content list otherwise. Absent on an error result the Harness wrote itself (unavailable, invalid,
	 * blocked, interrupted, aborted); `diagnostics` say what went wrong.
	 */
	readonly structuredOutput?: JsonValue;
	readonly isError: boolean;
	readonly details?: JsonValue;
	readonly diagnostics: readonly ToolDiagnostic[];
	readonly usage?: Usage;
	/** Execution time of the attempt that produced the result; absent when it never executed. */
	readonly durationMs?: number;
};

/**
 * What `execute()` returns instead of a result to park the call (spec suspendable §4): kind `sleep` until `until`, for
 * `signals`, or both; or kind `wait` for tasks the call's task owns (`on`). The call holds no invocation meanwhile,
 * then runs `execute()` again with the same arguments, `api.wake` saying why, and `api.checkpoint` set to `checkpoint`.
 */
export type ToolPark<C extends JsonValue = JsonValue> = NoResultFields &
	(
		| {
				readonly kind: "sleep";
				readonly checkpoint?: C;
				readonly until?: number;
				readonly signals?: readonly SignalKey<unknown>[];
		  }
		| {
				readonly kind: "wait";
				readonly checkpoint?: C;
				readonly on: readonly TaskId[];
				readonly policy: JoinPolicy;
		  }
	);

/** A park carries no result field, so code reading a result's fields reads none from a park. */
type NoResultFields = { readonly [K in Exclude<keyof ToolExecutionResult, "kind">]?: never };

/** Whether the tools of one round run at once or one after another in call order. */
export type ToolExecutionMode = "parallel" | "sequential";

/** How many queued items of one mode a boundary places: the first, or all of them. */
export type QueueMode = "all" | "one-at-a-time";

/**
 * Operations available to one tool invocation. A plain object, so a wrapper can spread it. Every operation rejects after
 * the invocation ends.
 */
export interface ToolExecutionApi<TDetails extends JsonValue = JsonValue, C extends JsonValue = JsonValue>
	extends DocumentObserver,
		DocumentReader {
	readonly taskId: TaskId;
	readonly conversationId: ConversationId;
	readonly callId: string;
	/** Why this run started after a park; undefined on a fresh call, and in `cancel`. */
	readonly wake: WakeReason | undefined;
	/** What the call last parked with; undefined on a fresh call or after a park without one. */
	readonly checkpoint: C | undefined;
	/** The tool task's phase snapshot. */
	readonly registry: RegistrySnapshot;
	/** The calling conversation's agent, as the tool task's phase resolved it. */
	agent(context: Context): Promise<Agent>;
	/** The current `HarnessOptions.models`, read at each access: the catalog, credentials, and request transforms. */
	readonly models: Models;
	/** Built by `HarnessOptions.env` for this call; `undefined` without an environment. */
	readonly env: ExecutionEnv | undefined;
	/** The Harness clock (`HarnessOptions.now`), for times a rerun after a restart compares against. */
	now(): number;
	/**
	 * Append running output; it becomes the result's `output` when the result omits it. `skipped` counts output
	 * omitted before the chunk, as reported by an environment given `outputWindow` (`ShellOutputInfo.skipped`).
	 */
	output(chunk: string | Uint8Array, skipped?: ShellOutputSkip): void;
	/**
	 * The tail this call's output keeps and the pace of its progress commits, for `ShellExecOptions.window`; `undefined`
	 * when the tool keeps the head of its output, which cannot accept skips. A wrapper that replaces `output` and
	 * transforms text must also replace this with `undefined`, so skipped text cannot bypass its transform.
	 */
	readonly outputWindow: ShellOutputWindow | undefined;
	/**
	 * The output retained so far, as the model will see it when the result omits `output`, and whether earlier output was
	 * dropped; for a tool that also returns that text in its `structuredOutput`.
	 */
	retainedOutput(): { readonly text: string; readonly truncated: boolean };
	/** Record a model-visible remark about this call. */
	diagnostic(diagnostic: ToolDiagnostic): void;
	/** Replace running details; the last value becomes the result details when the result omits `details`. */
	details(value: TDetails, context: Context): Promise<void>;
	/** A commit of this call's task; `options` may defer storing it (`CommitPersistence`). */
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context, options?: CommitOptions): Promise<T>;
	memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
	/** A signal key's committed state in this call's task, as `TaskRuntime.readSignal()`. */
	readSignal<T>(token: SignalToken<T>, key: string, context: Context): Promise<SignalState<T> | undefined>;
	/**
	 * Create a task in one commit. A child task of a tool that is not replay-safe defaults to `abandonOnRestart`: the
	 * tool never resumes after a restart, so nothing awaits the child then. With a `key`, validated like a nested call's,
	 * the task is recorded under it in the same commit, and a later call with the key, in this run, a rerun, or a run
	 * after a wake, returns that task; another task kind, other input, or a key a nested call uses throws. After a wake
	 * (`wake` set) a key is required.
	 */
	createTask<I, S extends { phase: string }, R, H extends object>(
		task: Task<I, S, R, H>,
		input: I,
		options: Omit<TaskOptions, "conversationId"> & { readonly key?: string },
		context: Context,
	): Promise<TaskId<R>>;
	getTask<R>(id: TaskId<R>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
	waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
	/** Invocation-bound handle of an existing conversation, such as one this tool created in `commit()`. */
	conversation(id: ConversationId, context: Context): Promise<ConversationHandle | undefined>;
	/**
	 * Run tool `name` as a nested call of this one and wait for its result. The nested call is its own `nycode.tool` task,
	 * owned by this call: it resolves the tool among the conversation's tools, validates, runs the `ToolTask` hooks (which
	 * see `call.parent`), applies output limits and the tool's replay policy, and reports progress in `nycode.live.nestedTools`.
	 * Its result returns here instead of entering the transcript. A call that is blocked, invalid, throws, is interrupted,
	 * or is aborted returns an `isError` result.
	 *
	 * The nested call's key names it within this call; its call ID is `<callId>/<key>`. By default the key is the call's
	 * position among this invocation's nested calls, `1`, `2`, ... An explicit `key` must be non-empty, without `/`, not
	 * `__proto__`, and not a positive integer, so it never collides with a default one. After a wake (`wake` set) the
	 * same position may mean another call, so a key is required. A rerun of a replay-safe tool
	 * that makes a call with a used key, by calling in the same order or by passing the same `key`, gets that nested call
	 * back, finished or still running, instead of starting another. A nested call a crash interrupted before its result
	 * committed follows its own replay policy, so this is not exactly-once execution. Reusing a key with another tool or
	 * other arguments throws. A tool that is not replay-safe never reruns: after a restart, its unfinished nested calls
	 * are abandoned (`TaskOptions.abandonOnRestart`) before they run again.
	 *
	 * `progress: false` commits no running output, details, or diagnostics to the nested call's slot, only its status;
	 * the result still carries its details and diagnostics, and a schema-less tool's output as `structuredOutput`. An
	 * interrupted or aborted call's result is built from its slot, so it then has none of them. Either way, programs never
	 * get the partial output of an interrupted or aborted call.
	 *
	 * Nested calls run as soon as they are made, whatever their `executionMode`; the caller decides what runs at once by
	 * what it awaits. Cancelling `context` stops only the wait; the nested call runs on. When this call settles, nested
	 * calls it left running are aborted first. A nested result's `usage` is already counted under its tool; a result
	 * that passes it on counts it again. Rejects, instead of returning a result, once `execute()` has returned, when this
	 * call is aborted, or when the Harness closes.
	 *
	 * Awaiting a nested call holds this call's invocation for as long as it takes, also while it is parked; a tool that
	 * starts calls with `wait: false` and parks on their tasks (`{ kind: "wait", on }`) lets the Session go idle instead.
	 */
	executeTool(
		name: string,
		args: JsonObject,
		context: Context,
		options?: { readonly key?: string; readonly progress?: boolean; readonly wait?: true },
	): Promise<NestedToolExecutionResult>;
	/** As above, but returns once the nested call is started or found, with a handle to its result. */
	executeTool(
		name: string,
		args: JsonObject,
		context: Context,
		options: { readonly key?: string; readonly progress?: boolean; readonly wait: false },
	): Promise<NestedToolCall>;
}

/** A nested call started without waiting for it (`executeTool()` with `wait: false`). */
export type NestedToolCall = {
	/** The nested call's tool task, for a park's `wait.on`. */
	readonly taskId: TaskId;
	/** The stored result once the nested call is terminal; otherwise waits for it. */
	result(context: Context): Promise<NestedToolExecutionResult>;
};

/**
 * The arguments type of a tool with parameter schema `TParameters`: nycode-schema's `Static<TParameters>` (the builders'
 * type, TypeBox's for the common TypeBox kinds, else `unknown`), and `any` for `ToolRegistration<any>`.
 */
export type ToolArgs<TParameters> = IsAny<TParameters> extends true ? any : Static<TParameters>;

// `0 extends 1 & T` is resolved too early for a `T` constrained to `object`; this form waits for the argument.
type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false;

/**
 * Executable tool registered in a registry. Only nycode-ai `Tool` fields enter the transcript. `args` are typed by
 * `parameters` (any JSON Schema object; see {@link ToolArgs}), which the Harness validates them against before
 * `execute()`; `defineTool()` infers both generics.
 */
export type ToolRegistration<
	TParameters extends object = object,
	TDetails extends JsonValue = JsonValue,
	C extends JsonValue = JsonValue,
> = Tool<TParameters> & {
	/** Whether an interrupted execution may rerun on recovery. Default `unsafe`. */
	readonly replay?: "safe" | "unsafe";
	/** Default: the settings' `toolExecution`. One sequential call makes its whole round sequential. */
	readonly executionMode?: ToolExecutionMode;
	/**
	 * Repair arguments models commonly get wrong before validation, such as a JSON string where an array belongs. Must be
	 * pure and must not mutate `args`: it runs again when a call is retried before its intent is recorded. Its result is
	 * still validated against `parameters`.
	 */
	prepareArguments?(args: unknown): ToolArgs<TParameters>;
	/**
	 * Schema of `structuredOutput`, which programs that call the tool receive. Omitted: they receive the result's bounded
	 * output, success or error, as `NestedToolExecutionResult.structuredOutput` describes.
	 */
	readonly structuredOutputSchema?: object;
	/**
	 * Who may call the tool: the model, other tools through `executeTool()`, or both (default). A code mode tool is
	 * `["model"]`, so scripts cannot start scripts; tools behind code mode, such as MCP tools, can be `["tools"]`, so the
	 * model is never offered them.
	 */
	readonly callers?: readonly ("model" | "tools")[];
	/**
	 * Not offered to the model until loaded: the model gets the tool only when `modelTools` names it, in its array or its
	 * `add`, which `control.addTools` (from a tool such as `tool_search`) writes. Other tools can call it any time.
	 */
	readonly deferred?: true;
	readonly outputLimits?: {
		readonly maxBytes?: number;
		readonly maxLines?: number;
		readonly retain?: "head" | "tail";
	};
	/** A result, or a park (`ToolPark`): the call runs `execute()` again once woken. */
	execute(
		args: ToolArgs<TParameters>,
		api: ToolExecutionApi<TDetails, C>,
		context: Context,
	): Promise<ToolExecutionResult<TDetails> | ToolPark<C>>;
	/**
	 * Clean up the external work of a call that parked, when it is aborted while no code of the tool runs (spec
	 * suspendable §4.2): `api.checkpoint` is the last park's, `api.wake` undefined, and it starts no nested calls or
	 * tasks. May run more than once, so idempotent. A throw is reported and the call still ends.
	 */
	cancel?(args: ToolArgs<TParameters>, api: ToolExecutionApi<TDetails, C>, context: Context): Promise<void>;
};

/** What `HarnessOptions.env` builds an environment for. */
export type EnvTarget = {
	readonly conversationId: ConversationId;
	/** The conversation's agent `cwd`. */
	readonly cwd?: string;
	readonly read: DocumentReader;
};

export type HarnessOptions<Tool extends ToolRegistration = ToolRegistration> = {
	/** Host-owned adapter for content-free admission/phase telemetry; propagation and metrics are optional. */
	readonly telemetry?: TelemetryContext;
	/**
	 * nycode-ai model access used by generation, compaction, hooks and tools: a `Models`, or a function returning the current
	 * one, called at each use, so a host can replace its model configuration without reopening the Harness.
	 */
	readonly models: Models | (() => Models);
	/**
	 * How model requests identify the app to providers, merged field by field over `DEFAULT_HARNESS_IDENTITY`
	 * (`{ attribution: NYCODE_ATTRIBUTION }`, provider attribution to Nycode). It applies to every request through the Harness's
	 * models, including hooks and tools, and overrides the identity the `Models` was created with; a request's own
	 * `identity` overrides it. Pass `{ attribution: null }` to send no attribution headers.
	 */
	readonly identity?: ClientIdentity;
	readonly registry: RegistryReader<Tool>;
	/** Run settings, or a function returning the current ones; read at each use either way. */
	readonly settings?: HarnessSettings | (() => HarnessSettings | undefined);
	/** Builds a conversation's environment at each use. Never called on the Session line; may be async. */
	readonly env?: (target: EnvTarget, context: Context) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
	/**
	 * Runs in every commit that creates or forks a conversation, raw `tx.createConversation()` included, after the
	 * built-in `nycode.*` documents and before the conveniences apply `agent` and run `init`. A fork already has its copies.
	 * Table reads throw `ReadAfterWrite`, as in `init`; a throw fails the creating commit.
	 */
	readonly conversationCreated?: (tx: Tx, conversation: ConversationRecord) => void | Promise<void>;
	/**
	 * The Harness clock, epoch milliseconds; default `Date.now`. Sleeping tasks store deadlines on it, so every process
	 * that opens the same storage must use the same clock.
	 */
	readonly now?: () => number;
	/**
	 * Arms the timers of the Session, the scheduler, and its tasks: pacing progress commits, freeing idle memory
	 * (`background`), and, without `onWake`, resuming sleeping tasks; and the timers of `TaskRuntime.setTimer()`. The
	 * Node.js environment, file watcher, and image worker keep their own timers. Default `setTimeout`, with background
	 * timers unreferenced, or declined in Cloudflare Workers and where they cannot be unreferenced. Tests can pass fake
	 * timers; a host can keep timers off a process that should hibernate.
	 */
	readonly setTimer?: SetTimer;
	/**
	 * Wakes the process for sleeping tasks instead of a `setTimer` timer. Without it, while scheduling runs, a timer that
	 * keeps the process alive resumes sleeping tasks when they are due. With it, the Harness arms no timer for them: it
	 * calls `onWake` after open and whenever `Harness.wake()` changes, and the host arms its own wakeup, such as a
	 * Durable Object alarm, and calls `resume()` when it fires. Called in a microtask the Session line never waits for,
	 * after the commit that changed the value was adopted, so a host arms a recovery wakeup before calls that can start
	 * work. It may call `wake()` and `resume()`, and must not block. A throw is reported, and the value is offered again
	 * at the next change.
	 */
	readonly onWake?: (wake: Wake) => void;
	/**
	 * Receives failures that do not fail the calling operation, such as a throwing hook or listener, a task that faulted,
	 * and the error that fails the Session, once: one `Report`, the `error` and what happened (`kind` and the fields of
	 * its `ReportInfo`). A host can tell a failed Session (`storage_failed`, often a platform reset) from a faulted task
	 * (`task_faulted`). Its own throw or rejection is dropped.
	 */
	readonly onReport?: (report: Report) => void;
	/**
	 * Open for reading only, as a viewer of a session that another process drives, for example a synced copy on a device
	 * that only shows it. Open recovers nothing: a `running` task stays as committed. Every commit with writes rejects
	 * with `ReadOnlySession` before it reaches Storage, and so does `resume()` and every call that enables scheduling;
	 * the Harness stays usable for reads and watches. `wake()` is always inactive, and `onWake` is never called. Reopen
	 * without it to write.
	 */
	readonly readOnly?: boolean;
};

/**
 * When a Session next needs a running process (`Harness.wake()`). `active`: some task can run now or is running, or a
 * reconcile pass such as open's recovery has not landed yet, so a process that dies must be woken again soon, for
 * example by a recovery alarm. `at`: the earliest sleep not yet due,
 * when there is one. Neither: nothing needs a process until new work is submitted. Tasks blocked on a missing or
 * unmigratable definition, `completing` tasks, and waits on live tasks do not count; the work they wait for does.
 */
export type Wake = { readonly active: boolean; readonly at?: number };

/** Live task and what the scheduler would do with it under the current registry. */
export type TaskInspection = {
	readonly record: TaskRecord<JsonValue, JsonValue, JsonValue>;
	readonly state: /** An invocation is active. */
		| { readonly kind: "running" }
		/** The next scheduling pass reserves it; `migrates` when its definition is newer and has `migrate`. */
		| { readonly kind: "pending"; readonly migrates: boolean }
		/**
		 * Waits for these live tasks: the live part of its `on`, or, when abort-marked, its live ordinary owned work, which
		 * must end before its abort handler starts.
		 */
		| { readonly kind: "waiting"; readonly on: readonly TaskId[] }
		/** Sleeps until the Harness clock reaches `until`, if set, or a signal it sleeps on arrives. */
		| { readonly kind: "sleeping"; readonly until?: number }
		/** Outcome held until its ordinary owned work drains. */
		| { readonly kind: "completing" }
		/** Cannot run here: no registered definition can take it (aborting it settles it as `orphaned`). */
		| {
				readonly kind: "blocked";
				readonly reason: "missing_task" | "task_too_old" | "migration_failed";
				readonly error?: unknown;
		  };
};

/** Point-in-time view of live work: unfinished tasks and submissions, read on the Session line. */
export type HarnessInspection = {
	readonly scheduling: "paused" | "running" | "closing";
	readonly tasks: readonly TaskInspection[];
	/** Queued and placed submissions, in ID order. */
	readonly submissions: readonly SubmissionRecord[];
};

/** Raw active transcript and derived model context. */
export type ContextView = {
	/** Newest applicable head marker, if any. */
	readonly head: EntryRecord | undefined;
	/** Raw active entries: the head marker followed by non-head entries from its head through the tail. */
	readonly entries: readonly EntryRecord[];
	/** Per entry of `entries`, its model messages after edits and excluded stop reasons, before tool result ordering. */
	readonly contributions: readonly (readonly Message[])[];
	/** Model context for the next provider request. */
	readonly messages: readonly Message[];
};

/** Stateless handle for one conversation, bound to the Harness that returned it. Compare handles by `id`. */
export interface Conversation {
	readonly id: ConversationId;

	/** Resolved with the current registry snapshot and settings. */
	agent(context: Context): Promise<Agent>;
	/** `configure()` in its own commit. */
	configure(change: AgentChange, context: Context): Promise<void>;

	/**
	 * Durably admit user input, a passive entry write, or a continue. A busy conversation, or one with queued items,
	 * queues input and writes that affect model context in `nycode.inbox`; `whenBusy: "reject"` rejects input with
	 * `ConversationBusy` instead and writes nothing. An idle conversation rejects `whenIdle: "reject"` input with
	 * `ConversationIdle` and writes nothing. A write of only `kind` and `data` (no `model`, `head`, or `edits`)
	 * is appended at once, even mid-run, as it changes nothing the model sees. A continue starts a run on the context as
	 * it is, after placing queued items; a busy conversation rejects it with `ConversationBusy`, as it never queues.
	 */
	submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
	/**
	 * Admit a submission inside the caller's commit `tx` (`Harness.commit()`, `Conversation.commit()`, a task's
	 * `runtime.commit()`), with the same rules, and return its ID: the admission is stored with that commit, or not at all
	 * when the callback throws later or the commit fails. Call it before the commit's first table write (`appendEntry()`,
	 * `createTask()`, `createSubmission()`, another admission): otherwise it throws `ReadAfterWrite`, on every path.
	 * Documents may be read and written before and after it. A rejection (`ConversationBusy`, `ConversationIdle`) throws
	 * before any write, so the callback may catch it. Do not call `Submission` or other Harness reads inside the callback:
	 * they wait for the commit holding the line. Its `nycode.durable.submit` span covers the admission only, so its `result`
	 * is provisional. Throws for a transaction of another Session.
	 */
	admit(tx: Tx, submission: SubmissionDraft): Promise<SubmissionId>;
	/**
	 * Admit a write of a `nycode.reset` entry that starts a new context, carrying `handoff` as a user message when given.
	 * Resolves after admission; while busy, it is placed at the next boundary.
	 */
	reset(handoff: string | undefined, context: Context): Promise<void>;
	/**
	 * Admit a manual compaction task and return its ID. It summarizes while the conversation keeps working and places its
	 * summary through a write submission: at once when idle, otherwise at the next boundary (spec §8.7).
	 */
	compact(instructions: string | undefined, context: Context): Promise<TaskId<CompactionResult>>;

	/** Session commit whose `tx.createTask()` defaults to this conversation; `options` as for `Session.commit()`. */
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context, options?: CommitOptions): Promise<T>;
	/**
	 * Committed raw active transcript and model context. With `at`, the context as of that visible entry: the same view
	 * `fork(at)` would start with, without creating a conversation.
	 */
	context(context: Context, options?: { readonly at?: EntryId }): Promise<ContextView>;
	/** Fork-aware history of this conversation, newest first unless `query.order` is `ascending`. */
	entries(
		query: Omit<EntryQuery, "conversationId">,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>>;
	fork(at: EntryId, options: ConversationCreateOptions, context: Context): Promise<Conversation>;
	/**
	 * Withdraw queued inputs (queued writes stay), mark every live non-background task of the ordinary ownership scope,
	 * signal them, and resolve once the scope is idle. Background subtrees survive unless `background` is set.
	 */
	abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
	/**
	 * Resolve when the ordinary ownership scope has no live non-background task: this conversation and the conversations
	 * owned, transitively, by its non-background tasks.
	 */
	waitForIdle(context: Context): Promise<void>;
	/**
	 * The structural view (spec §9.3) as a serialized watch; commits made while its listener runs arrive folded. Its
	 * `entries` are a window over the transcript, as `window` says: the newest 50 by default, then appends, dropping the
	 * oldest past 100. Built on the same mount as `Harness.observeConversation()`.
	 */
	watch(context: Context, window?: ConversationWindow): Promise<ConversationWatch>;
}

export type ConversationWatch = WatchHandle<ConversationView>;

/** Durable agent harness over one Session. */
export interface Harness extends Session {
	/**
	 * Enable task scheduling. Idempotent; throws after close, and `ReadOnlySession` on a read-only Harness. Calls that
	 * ask for progress enable it too: `Conversation.submit()`, `Conversation.compact()`, `Conversation.abort()`,
	 * `Submission.wait()`, `waitForTask()`, `Harness.waitForIdle()`, and `Conversation.waitForIdle()`. Read-only viewers
	 * never do.
	 */
	resume(): void;
	/**
	 * When this Session next needs a running process, from the scheduler's memory: `active` while some task can run now
	 * or is running, `at` for the earliest sleep. Answers also while scheduling is paused. A host that wakes the
	 * process itself, such as a Durable Object alarm, arms from it and calls `resume()` when woken; see
	 * `HarnessOptions.onWake`.
	 */
	wake(): Wake;

	/** Return the reserved root conversation, creating it with `agent` and `init` in one commit when absent. */
	root(
		context: Context,
		options?: { readonly agent?: AgentChange; readonly init?: ConversationInit },
	): Promise<Conversation>;
	conversation(id: ConversationId, context: Context): Promise<Conversation | undefined>;
	createConversation(options: ConversationCreateOptions, context: Context): Promise<Conversation>;

	getTask<R>(id: TaskId<R>, context: Context): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
	/** Live tasks and unsettled submissions. Writes nothing and runs no task code. */
	inspect(context: Context): Promise<HarnessInspection>;
	/** Reacquire a submission, for example after reopen. */
	submission(id: SubmissionId, context: Context): Promise<Submission | undefined>;
	/** `not_found` for an unknown submission or one of another conversation than `conversationId`. */
	abortSubmission(
		id: SubmissionId,
		context: Context,
		conversationId?: ConversationId,
	): Promise<"aborted" | "already_placed" | "settled" | "not_found">;
	/**
	 * Commit the abort mark, signal and join an active run invocation, and schedule the abort invocation. A task whose
	 * definition cannot take it settles as `orphaned` instead.
	 */
	abortTask(id: TaskId, context: Context): Promise<"marked" | "terminal">;
	/**
	 * `tx.signal()` in a commit of its own: deliver `value` to task `taskId` under `key`. Enables scheduling, so a host
	 * arms its recovery wakeup first, as before `submit()`. Checks nothing about the caller.
	 */
	signal<T>(taskId: TaskId, token: SignalToken<T>, key: string, value: T, context: Context): Promise<SignalResult>;
	/** Resolve with the terminal receipt; cancelling `context` cancels only this wait. */
	waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
	/** Resolve when the ordinary ownership scope of every ownerless conversation has no live non-background task. */
	waitForIdle(context: Context): Promise<void>;
	/** Session total: every conversation's `nycode.usage` summed. */
	usage(context: Context): Promise<UsageState>;
	/**
	 * Every live task with its owner edge, status, and owned conversations (spec §9.4), as a serialized watch; commits
	 * made while its listener runs arrive folded.
	 */
	watchTaskGraph(context: Context): Promise<TaskGraphWatch>;
	/**
	 * Attach a synchronous `Observer` to a conversation's structural view (spec §9.3), atomically on the Session line,
	 * for adapters: `advance` gets each next revision with its operations as memory adopts the commit, inside Storage's
	 * `adopt` for a stored one and before it is stored for a deferred one, so it only records it. `window` as for
	 * `Conversation.watch()`; each observer has its own. `context` governs only the attachment.
	 */
	observeConversation(
		id: ConversationId,
		observer: Observer<ConversationView>,
		context: Context,
		window?: ConversationWindow,
	): Promise<Observation<ConversationView>>;
	/**
	 * Attach a synchronous `Observer` to the task graph (spec §9.4), as `observeConversation()` does to a view. A
	 * `blocked` reason that changes without a commit (a registry change, a failed migration) advances it on the Session
	 * line outside any commit and `adopt`, with the background context.
	 */
	observeTaskGraph(observer: Observer<TaskGraph>, context: Context): Promise<Observation<TaskGraph>>;
}

/**
 * What a hook may use: committed reads and the asking task's memos, which hooks and the task share. Hooks run off the
 * Session line, so reads see what is committed when they run; a hook rerun after a crash may see more.
 */
export interface HookApi extends DocumentReader {
	readonly taskId: TaskId;
	readonly conversationId: ConversationId;
	/** The current `HarnessOptions.models`, read at each access. */
	readonly models: Models;
	memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
	/** A signal key's committed state in the asking task, as `TaskRuntime.readSignal()`. */
	readSignal<T>(token: SignalToken<T>, key: string, context: Context): Promise<SignalState<T> | undefined>;
	/** The Harness clock. */
	now(): number;
	/** Committed entry visible from the task's conversation, as `TaskRuntime.entry()`. */
	entry(id: EntryId, context: Context): Promise<EntryRecord | undefined>;
	/** Undefined when the entry is absent, not visible, or has another kind. */
	entry<D extends JsonValue>(token: Entry<D>, id: EntryId, context: Context): Promise<TypedEntry<D> | undefined>;
	/** Committed raw history of the task's conversation, as `TaskRuntime.entries()`. */
	entries(
		query: Omit<EntryQuery, "conversationId">,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>>;
}
