// Types and names of the tool task: its input, checkpoint, result, and the nested-call document.

import type { ToolCall } from "@nycode/ai";
import type { JsonRepresentation, JsonValue } from "@nycode/chord/json";
import { defineDocFamily } from "../../definitions/documents.ts";
import type { EntryId, JsonObject, TaskId, TaskRuntime, WakeReason } from "../../types.ts";
import type { ToolHooks } from "../model-requests/hooks.ts";
import type { NestedToolExecutionResult, ToolControl } from "../types.ts";

/**
 * A model-issued call, read from its assistant entry, or a nested call a running tool made through `executeTool()`,
 * whose call the input carries because no entry holds it.
 */
export type ToolTaskInput =
	| {
			kind: "model";
			assistant: EntryId;
			callId: string;
			/** A call to a tool its request did not offer: settles `tool_unavailable` without resolving the name. */
			unoffered?: true;
	  }
	| {
			kind: "nested";
			parent: TaskId;
			parentCallId: string;
			key: string;
			call: ToolCall;
			/** `false`: commit no running output, details, or diagnostics to the slot; the result still gets them. */
			progress?: false;
	  };

export type ToolTaskCheckpoint =
	| { phase: "call" }
	/**
	 * Durable intent: the final arguments and the replay policy recorded before execution, and for a run after a park,
	 * why it woke and what it parked with. `execute()` runs in the phase that commits it; this phase is reached only by
	 * recovery.
	 */
	| { phase: "execute"; arguments: JsonObject; replay: "safe" | "unsafe"; wake?: WakeReason; checkpoint?: JsonValue }
	/** The call is parked: the `sleeping` or `waiting` state holds this checkpoint (spec suspendable §4.2). */
	| { phase: "parked"; arguments: JsonObject; replay: "safe" | "unsafe"; checkpoint?: JsonValue };

/**
 * A model-issued call's result is its transcript entry; a nested call's result is in its caller's
 * `NestedCallDoc`, so the receipt stays small and the result retires with the caller. A version 1 task that was
 * already holding its outcome as `completing` when the Harness upgraded finishes with a version 1 result,
 * `{ entryId, control? }` without `kind`; treat a result without `kind` as a model-issued call's.
 */
export type ToolTaskResult = { kind: "model"; entryId: EntryId; control?: ToolControl } | { kind: "nested" };

/** The kind of every tool task: `defineTask` names it, and records are told apart by it. */
export const TOOL_TASK_NAME = "nycode.tool";

/**
 * Memo of a tool task that made a nested call, in any attempt, committed before the first admission of each attempt:
 * only then can `nycode.live` hold slots below it, which settling removes. A crash between the two only costs a scan.
 */
export const MADE_NESTED_CALLS = "nycode.tool.madeNestedCalls";

/**
 * One key of a running tool: a nested call, its task and once it ended its result, or a task created under the key
 * (`createTask()` with `key`). A member without `kind`, written before keyed tasks, is a nested call's.
 */
export type NestedCallState = {
	kind?: "nested" | "task";
	/** Absent only inside the commit that creates the member; a creation that fails leaves no member. */
	taskId?: TaskId;
	/** Exactly what `executeTool()` returns; absent while running, and for a call the scheduler faulted or orphaned. */
	result?: JsonRepresentation<NestedToolExecutionResult>;
};

/**
 * The nested calls of a tool call, a task-scoped family of the calling task keyed by the nested call's key: so a rerun
 * finds the calls it already made, and the caller reads each result. Created with the nested task; the nested call's
 * terminal commit adds its result. One document per call, so no commit rewrites the others. Retires with the caller.
 */
export const NestedCallDoc = defineDocFamily<NestedCallState, null>({
	kind: "nycode.tool.nested-call",
	version: 1,
	scope: "task",
	family: true,
	initial: () => ({}),
	// The document retires with its task.
	checkpointWhen: () => false,
});

export type Runtime = TaskRuntime<ToolTaskInput, ToolTaskCheckpoint, ToolTaskResult, ToolHooks>;
