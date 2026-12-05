// The hooks of the built-in generation task and what they return: run summaries, hook tasks, yield and after-tools
// decisions, and the calls tool hooks see.

import type { Api, AssistantMessage, Message, Model, ToolCall } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { SignalKey } from "../../definitions/signals.ts";
import type { EntryId, EntryRecord, JsonObject, TaskId } from "../../types.ts";
import type { CompactionReason } from "../settings.ts";
import type { AnyTask, HookApi, ToolExecutionResult, UserInput } from "../types.ts";

export type HookResult<T> = T | undefined | Promise<T | undefined>;

/** Hooks of the built-in generation task. */
export interface GenerationHooks {
	/** Before every request attempt, including recovery; the result is used for that request only. */
	beforeRequest(
		request: { readonly messages: readonly Message[] },
		api: HookApi,
		context: Context,
	): HookResult<{ readonly messages: readonly Message[] }>;
	/**
	 * After nycode-ai builds the provider request body, before it is sent; the result replaces the body for that request only.
	 * Runs again whenever nycode-ai rebuilds the body, such as a retry within one attempt. The body is in the provider API's
	 * own format (`request.model.api`), so a hook checks the API before changing it.
	 */
	beforeProviderRequest(
		request: { readonly model: Model<Api>; readonly payload: unknown },
		api: HookApi,
		context: Context,
	): HookResult<{ readonly payload: unknown }>;
	/** Every terminal provider message, before classification. */
	afterResponse(message: AssistantMessage, api: HookApi, context: Context): void | Promise<void>;
	/**
	 * A final answer; the first result wins. Kind `continue` appends a user message and continues the run. `tasks` decide
	 * whether the answer stands (spec suspendable §6): the answer is appended, the run's inputs stay open
	 * (`LiveRun.yield`), the tasks run as the generation's children, and the first in creation order that completes with
	 * a `YieldDecision` holding `continue` provides the continuation; without one the run ends with the answer.
	 */
	onYield(
		answer: AssistantMessage,
		api: HookApi,
		context: Context,
	): HookResult<
		| { readonly kind: "continue"; readonly continue: UserInput }
		| { readonly kind: "tasks"; readonly tasks: readonly HookTask[] }
	>;
	/**
	 * After every tool of the round is terminal; `results` are the round's result entries in call order. Requested tasks
	 * of every hook, concatenated in extension order, run as the generation's children before the round ends; one that
	 * completes with `{ terminate: true }` (`AfterToolsDecision`) ends the run as a round whose calls all asked to
	 * terminate. A task answers the run otherwise by submitting a steer in its terminal commit.
	 */
	afterTools(
		assistant: EntryId,
		results: readonly EntryId[],
		api: HookApi,
		context: Context,
	): HookResult<{ readonly tasks: readonly HookTask[] }>;
	/**
	 * After a run answered, its answer committed and its inputs settled `done`: a final answer, or a `terminate` round;
	 * not when an `onYield` continuation is taken, and never after a failure or an abort. The requested tasks of every
	 * hook are created together as children of the generation, which keeps the run, and the conversation busy, until
	 * they are terminal; then queued items are placed and the run ends (spec §8.3). A crash before they are created asks
	 * again; once created, never again for this run.
	 */
	afterRun(run: RunSummary, api: HookApi, context: Context): HookResult<{ readonly tasks: readonly HookTask[] }>;
}

/** How a run ended, for `afterRun` hooks. Read the run's history with `api.entries({ minEntryId: first, maxEntryId: last })`. */
export type RunSummary = {
	/** A final answer, or a tool round whose every call asked to `terminate`. */
	readonly reason: "answer" | "terminate";
	/**
	 * The run's first entry (`LiveRun.first`): the first one the boundary that started it placed, for a continue the failed
	 * run's it continues, otherwise its first tool-calling answer; the answer itself for a run that has none of these.
	 */
	readonly first: EntryId;
	/** The answer, or the terminating round's tool-calling answer, whose results follow it. */
	readonly answer: EntryId;
	/** The run's last entry: the answer; for a `terminate` round its newest result, or the reset of its handoff. */
	readonly last: EntryId;
};

/** A task a hook (`afterTools`, `onYield`, `afterRun`) asks for, built by `hookTask()`. */
export type HookTask = { readonly task: AnyTask; readonly input: JsonValue };

/** What an `onYield` task completes with to continue the run instead of letting its answer stand. */
export type YieldDecision = { readonly continue?: UserInput };

/** What an `afterTools` task completes with to end the run after this round. */
export type AfterToolsDecision = { readonly terminate?: true };

/** A call as tool hooks see it; `parent` is set for a nested call, one a running tool made through `executeTool()`. */
export type ToolHookCall = ToolCall & {
	readonly parent?: { readonly taskId: TaskId; readonly callId: string };
};

/** What a `beforeTool` hook sleeps for: a deadline, signals, or both. */
export type GateSleep = { readonly until?: number; readonly signals?: readonly SignalKey<unknown>[] };

/** Hooks of the built-in tool task, for model-issued and nested calls. */
export interface ToolHooks {
	/**
	 * Before intent; `arguments` replace the call's arguments, and the first `block` or `sleep` stops the chain. A throw
	 * blocks. A `sleep` parks the call before it runs (spec suspendable §5): every wake, and every registry change, runs
	 * the whole `call` phase again, so a gate reads the key it waited on with `api.readSignal()` and passes, blocks, or
	 * sleeps on a new key. A sleep that breaks a rule ends the call `invalid_park`.
	 */
	beforeTool(
		call: ToolHookCall,
		api: HookApi,
		context: Context,
	): HookResult<{
		readonly arguments?: JsonObject;
		readonly block?: string;
		readonly sleep?: GateSleep;
	}>;
	/**
	 * Before the result is committed; replaces the result. Runs on every result the tool task writes: an executed
	 * call's, and the error results the Harness writes itself, told apart by their diagnostic code: a tool that does not
	 * resolve (`tool_unavailable`), invalid arguments (`invalid_arguments`, with `call.arguments` as the model sent
	 * them), a block (`blocked`), and, rebuilt from the call's partial output, an interruption (`interrupted`), the
	 * restart limit (`restart_limit`), and an abort (`aborted`, `abandoned`). Once the task was cut off more than
	 * `settings.restartLimit` times the hooks no longer run, since they may be what cuts it off, nor in the last attempt
	 * the scheduler gives an abort handler (restarts at the limit minus one). A result's `structuredOutput` is dropped
	 * when the Harness wrote it (a nested call a hook turns into a success gets the bounded output as a schema-less tool's
	 * does), and its `control` applies only to a call that completes (not to an interrupted, cut-off, or aborted one).
	 * An abort's hooks run inside the abort handler, which cannot be aborted: a slow hook delays `Conversation.abort()`.
	 */
	afterTool(
		call: ToolHookCall,
		result: ToolExecutionResult,
		api: HookApi,
		context: Context,
	): HookResult<ToolExecutionResult>;
}

/** Hooks of the built-in compaction task. */
export interface CompactionHooks {
	/**
	 * After range selection, before summarizing; the first decision wins. `entries` are the active entries the summary
	 * replaces, the head marker first, and `messages` their model context, the summarizer's source; `firstKept` is the
	 * first entry kept verbatim.
	 */
	beforeCompact(
		compaction: {
			readonly reason: CompactionReason;
			readonly entries: readonly EntryRecord[];
			readonly messages: readonly Message[];
			readonly firstKept: EntryId;
			readonly instructions?: string;
		},
		api: HookApi,
		context: Context,
	): HookResult<{ readonly kind: "decline" } | { readonly kind: "summary"; readonly summary: string }>;
}
