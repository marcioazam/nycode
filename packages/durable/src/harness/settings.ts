// A conversation's stored agent choices and their patch, the agent they resolve to, request options, retries,
// compaction thresholds and the harness-wide run policy with its resolved settings.

import type { CacheRetention, ModelThinkingLevel, ThinkingBudgets, Transport } from "@nycode/ai";
import type { Tx } from "../session-types.ts";
import type { ConversationId, ConversationOwnership, EntryId, JsonObject, SubmissionId } from "../types.ts";
import type { Extension, PromptSection } from "./extensions/types.ts";
import type { ModelRef, QueueMode, ToolExecutionMode, ToolRegistration } from "./types.ts";

/** Stored choices of one conversation; names, not objects. Unset fields follow the host. */
export type AgentState = {
	model?: ModelRef;
	thinkingLevel?: ModelThinkingLevel;
	/** An array selects exactly these extensions, in order. An object edits the host default selection. */
	extensions?: string[] | { add?: string[]; remove?: string[] };
	/** Filters the selected extensions' tools: the enabled tools. An array enables exactly these, in order. */
	tools?: string[] | { remove: string[] };
	/**
	 * Filters the enabled tools the model may call (`callers` includes `model`): the tools offered to it. Never widens:
	 * other tools can still call the ones it leaves out.
	 * - Unset: every such tool except deferred ones.
	 * - An array: exactly these, in order, deferred ones too.
	 * - An object: every such tool except deferred ones and those in `remove`, in registry order, followed by the
	 *   deferred tools in `add` that are not in `remove`, in `add` order. Names of tools that are not deferred or not
	 *   registered have no effect in `add`.
	 */
	modelTools?: string[] | { remove?: string[]; add?: string[] };
	/** Rendered after every extension section, as the section `instructions`. */
	instructions?: string;
	/** Directory within the environment's file system, passed to `HarnessOptions.env`. */
	cwd?: string;
	/**
	 * Tool rounds one run takes at most (`nycode.live.run.turns`): the round that reaches it runs its tools, then the run ends
	 * `unanswered` with `turn_limit`. An integer, `1` or more; unset, no limit. Task-owned children and forks inherit it.
	 */
	maxTurns?: number;
	/**
	 * This conversation's compaction settings over the harness's, field by field: its `modelOverrides` entry, then the
	 * harness's, then its own fields, then the harness-wide policy. Its `enabled: false` also beats the harness's model
	 * override. Task-owned children and forks inherit it.
	 */
	compaction?: CompactionSettings;
};

/** A change to `nycode.agent`: a given field replaces the stored one, `null` clears it, `undefined` changes nothing. */
export type AgentChange = {
	readonly model?: ModelRef | null;
	readonly thinkingLevel?: ModelThinkingLevel | null;
	readonly extensions?:
		| readonly Extension[]
		| { readonly add?: readonly Extension[]; readonly remove?: readonly Extension[] }
		| null;
	readonly tools?: readonly ToolRegistration[] | { readonly remove: readonly ToolRegistration[] } | null;
	/** Replaces the stored filter as a whole; tools loaded with `control.addTools` are in its `add`. */
	readonly modelTools?:
		| readonly ToolRegistration[]
		| { readonly remove?: readonly ToolRegistration[]; readonly add?: readonly ToolRegistration[] }
		| null;
	readonly instructions?: string | null;
	readonly cwd?: string | null;
	/** `configure()` throws a `RangeError` unless it is an integer `1` or more (or `null`). */
	readonly maxTurns?: number | null;
	/** Replaces the stored settings as a whole; `configure()` throws a `RangeError` unless every token count is an integer `0` or more. */
	readonly compaction?: CompactionSettings | null;
};

/** A conversation's agent resolved against a registry snapshot and the settings. */
export type Agent<Tool extends ToolRegistration = ToolRegistration> = {
	readonly model?: ModelRef;
	readonly thinkingLevel: ModelThinkingLevel;
	readonly extensions: readonly Extension<Tool>[];
	/** The tools a request offers, in order: enabled, callable by the model, and selected by `modelTools`. */
	readonly tools: readonly Tool[];
	/** The tools nested calls (`executeTool()`) resolve among, in order: enabled and callable by tools. */
	readonly callable: readonly Tool[];
	/** Enabled deferred tools the model may call and is not offered yet, in registry order: what `tool_search` loads. */
	readonly deferred: readonly Tool[];
	/** Extension sections, then `instructions` when set. */
	readonly sections: readonly PromptSection<Tool>[];
	readonly instructions?: string;
	readonly cwd?: string;
	/**
	 * Tool rounds one run takes at most (`nycode.live.run.turns`): the round that reaches it runs its tools, then the run ends
	 * `unanswered` with `turn_limit`. An integer, `1` or more; unset, no limit. Task-owned children and forks inherit it.
	 */
	readonly maxTurns?: number;
	/** This conversation's compaction settings over the harness's (`AgentState.compaction`). */
	readonly compaction?: CompactionSettings;
};

/**
 * Runs inside the creating commit, after the creation hook and the `agent` change. The conversation creation is already
 * a table write, so table reads here throw `ReadAfterWrite`; document access remains available.
 */
export type ConversationInit = (tx: Tx, conversationId: ConversationId) => void | Promise<void>;

export type ConversationCreateOptions = {
	readonly ownership: ConversationOwnership;
	/** Applied in the creating commit after the creation hook's copy, before `init`. */
	readonly agent?: AgentChange;
	readonly init?: ConversationInit;
};

/** Curated nycode-ai request options; absent fields use nycode-ai defaults. */
export type ConversationStreamOptions = {
	transport?: Transport;
	timeoutMs?: number;
	/** WebSocket connection/open handshake timeout; stream idleness uses `timeoutMs`. */
	websocketConnectTimeoutMs?: number;
	/** Custom token budgets for thinking levels on token-based providers. */
	thinkingBudgets?: ThinkingBudgets;
	/** Provider/SDK retries inside one request attempt. */
	maxRetries?: number;
	maxRetryDelayMs?: number;
	headers?: Record<string, string>;
	metadata?: JsonObject;
	cacheRetention?: CacheRetention;
	deferred?: boolean | { window?: "15m" | "1h" | "24h" };
};

/** Durable generation attempt retries; the JSON shape of nycode-ai `RetryPolicy`. */
export type ConversationRetryPolicy = {
	enabled: boolean;
	maxRetries: number;
	baseDelayMs: number;
	maxAgentDelayMs?: number;
};

/** Automatic compaction thresholds (spec §8.7); manual compaction ignores `enabled`. */
export type CompactionPolicy = {
	/** Threshold and overflow compaction. */
	enabled: boolean;
	/** Room kept free for the answer: generation blocks to compact above `contextWindow - reserveTokens`. */
	reserveTokens: number;
	/** Approximate size of the recent context a summary keeps verbatim. */
	keepRecentTokens: number;
	/** Background compaction starts `backgroundTokens` below the blocking threshold; `0` disables it. */
	backgroundTokens: number;
};

/**
 * Compaction settings of the harness (`HarnessSettings.compaction`) or of one conversation (`AgentState.compaction`).
 * `modelOverrides` is keyed by exact `"provider/modelId"`; each field it sets replaces the general one for that model,
 * so small- and large-window models can share a harness.
 */
export type CompactionSettings = Partial<CompactionPolicy> & {
	readonly modelOverrides?: Readonly<Record<string, Partial<CompactionPolicy>>>;
};

/**
 * How often running progress is committed, and how long it may wait in memory before it is stored. Progress commits are
 * deferred (`CommitPersistence`): watches see each at once, and Storage gets them together, at the run's next phase
 * boundary or after `persistWithinMs`. A host can commit less often, so live answers and tool output appear in larger steps.
 */
export type ProgressPolicy = {
	/** Minimum pause between commits of the answer being generated. */
	partialIntervalMs: number;
	/** Minimum pause between commits of running tool output; large commits also pause in proportion to their size. */
	outputIntervalMs: number;
	/**
	 * How long these commits, and other deferred commits without their own `withinMs`, may stay in memory before they are
	 * stored (`CommitPersistence`); a crash loses at most about this much of an answer or of tool output. Default 1,000;
	 * `Infinity` stores them only at the next commit that reads or writes their document and at close.
	 */
	persistWithinMs: number;
};

/** Why a compaction runs: `compact()`, a threshold in generation preparation, or a context overflow. */
export type CompactionReason = "manual" | "threshold" | "overflow";

/**
 * `entryId` of a blocking compaction's summary, or the `submissionId` of a conversation-owned compaction's summary
 * write; both absent when nothing was compacted.
 */
export type CompactionResult = { entryId?: EntryId; submissionId?: SubmissionId };

/** Harness-wide run policy. Read at every resolution and never copied; getters are fine. Synchronous: some readers run on the Session line. */
export type HarnessSettings = {
	/** Default extension selection; absent: every installed extension, in install order. */
	readonly extensions?: readonly Extension[];
	readonly stream?: ConversationStreamOptions;
	readonly retry?: Partial<ConversationRetryPolicy>;
	readonly compaction?: CompactionSettings;
	readonly progress?: Partial<ProgressPolicy>;
	readonly toolExecution?: ToolExecutionMode;
	readonly steeringMode?: QueueMode;
	readonly followUpMode?: QueueMode;
	/**
	 * How long an inactive conversation keeps its last context read in memory, so its next run reads only newer entries.
	 * Inactive: idle, or with all its live work parked (sleeping, waiting, or holding an outcome). Active conversations
	 * always keep it; `0` drops it once the conversation is inactive.
	 */
	readonly contextRetentionMs?: number;
	/**
	 * How long a loaded document that no watch observes stays in memory after its last read or write;
	 * the next access loads it from Storage. Observed documents always stay. Default ten minutes; `0` drops one right
	 * after use; `Infinity` keeps them. Anything else that is not a number of milliseconds means the default.
	 */
	readonly documentRetentionMs?: number;
	/**
	 * What a run that fails (`model_error`, `no_model`, `interrupted`, `restart_limit`, `nothing_to_answer`,
	 * `turn_limit`) does with the inputs queued behind it: `keep` leaves them queued until the next input or queued write, `continue` starts the
	 * next run with them, as an answer would, and `withdraw` settles them `unanswered` with reason `run_failed`. Default
	 * `keep`.
	 */
	readonly afterFailedRun?: AfterFailedRun;
	/**
	 * How many times in a row a task may be cut off by a crash, eviction, or reset (a close does not count) without
	 * changing its state before it ends instead of running again: a tool call with an error result, a compaction failed
	 * into `nycode.live.compactionFailure`, a run with `nycode.live.runFailure` reason `restart_limit`, any other task `faulted`
	 * with detail `{ reason: "restart_limit" }`. A generation's request or poll the host died during is a failed attempt
	 * under `retry` first; the limit bounds it only when charging that attempt keeps being cut off. Default 5;
	 * `Infinity` never ends a task for it.
	 */
	readonly restartLimit?: number;
};

/**
 * What a failed run does with the inputs queued behind it (`HarnessSettings.afterFailedRun`): a run that ends with
 * `model_error`, `no_model`, `interrupted`, `restart_limit`, `nothing_to_answer`, or `turn_limit`.
 */
export type AfterFailedRun = "keep" | "continue" | "withdraw";

/** Resolved settings: every field over its built-in default, object fields merged. */
export type Settings = {
	/** Absent: every installed extension, in install order. */
	readonly extensions?: readonly Extension[];
	readonly stream: ConversationStreamOptions;
	readonly retry: ConversationRetryPolicy;
	/** Harness-wide policy over the defaults; per-model overrides apply where the model is known. */
	readonly compaction: CompactionPolicy & Pick<CompactionSettings, "modelOverrides">;
	readonly progress: ProgressPolicy;
	readonly toolExecution: ToolExecutionMode;
	readonly steeringMode: QueueMode;
	readonly followUpMode: QueueMode;
	readonly contextRetentionMs: number;
	readonly documentRetentionMs: number;
	readonly afterFailedRun: AfterFailedRun;
	readonly restartLimit: number;
};
