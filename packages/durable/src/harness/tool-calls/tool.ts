import type { ToolCall } from "@nycode/ai";
import { validateToolArguments } from "@nycode/ai/utils/validation";
import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import { AssistantEntry } from "../../definitions/entries.ts";
import { defineTask } from "../../definitions/tasks.ts";
import { errorMessage } from "../../errors.ts";
import type { EntryId, JsonObject, TaskId, TaskRecord } from "../../types.ts";
import {
	clearOutput,
	clearProgress,
	cutOffCount,
	cutOffTooOften,
	findSlot,
	LiveDoc,
	type NestedToolSlot,
	PROGRESS_COMMIT,
	salvageable,
	toolSlot,
} from "../documents/live.ts";
import type { GateSleep, ToolHookCall, ToolHooks } from "../model-requests/hooks.ts";
import { closeSignal } from "../scheduling/runtime/task-runtime.ts";
import type { ToolExecutionResult, ToolRegistration } from "../types.ts";
import { jsonEqual } from "./attempt.ts";
import { cancel, run } from "./execution.ts";
import { COMPLETED, type Ending, fromSlot, harnessError, invalid } from "./results.ts";
import { afterHarnessResult, settle } from "./settlement.ts";
import {
	NestedCallDoc,
	type Runtime,
	TOOL_TASK_NAME,
	type ToolTaskCheckpoint,
	type ToolTaskInput,
	type ToolTaskResult,
} from "./task-types.ts";

/**
 * Built-in tool task: resolves the called tool among its phase agent's tools, validates, runs `beforeTool`, records intent,
 * executes, runs `afterTool`, and settles the result, all in one `call` handler so nothing separates resolution from
 * settlement. A call that parks runs again in `parked`, which resolves the tool, records intent, and executes in one
 * handler too. `execute` is reached only by recovery and applies the replay rule. A model-issued call settles by
 * appending its result entry; a nested call by writing its result to its caller's `NestedCallDoc`.
 */
export const ToolTask = defineTask<ToolTaskInput, ToolTaskCheckpoint, ToolTaskResult, ToolHooks>({
	name: TOOL_TASK_NAME,
	version: 4,
	initial: () => ({ phase: "call" }),
	// Version 1 had only model-issued calls, without `kind`; version 3 added `unoffered`, absent in version 2 inputs;
	// version 4 added `parked` and the optional fields of `execute`, absent in older checkpoints.
	migrate: (input, checkpoint, fromVersion) => ({
		input:
			fromVersion === 1
				? { kind: "model", ...(input as { assistant: EntryId; callId: string }) }
				: (input as ToolTaskInput),
		checkpoint: checkpoint as ToolTaskCheckpoint,
	}),
	phases: {
		call: async (task, runtime, context) => {
			const call = await readCall(runtime, task.input, context);
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, call, context);
			const tool = isUnoffered(task.input) ? undefined : await resolveTool(runtime, task.input, call.name, context);
			if (tool === undefined) {
				const error = harnessError("tool_unavailable", `Tool ${call.name} is not available`);
				return reject(runtime, task.input, call, undefined, error, context);
			}
			const prepared = prepare(tool, call.arguments as JsonObject);
			const checked = prepared.kind === "invalid" ? prepared : validate(tool, call, prepared.args);
			if (checked.kind === "invalid")
				return reject(runtime, task.input, call, tool, invalid(checked.error), context);
			let args = checked.args;
			let block: string | undefined;
			let sleep: GateSleep | undefined;
			await runtime.hooks.each("beforeTool", async (hook) => {
				if (block !== undefined || sleep !== undefined) return;
				try {
					const decision = await hook({ ...call, arguments: args }, runtime, context);
					if (decision?.block !== undefined) block = decision.block;
					else if (decision?.sleep !== undefined) sleep = decision.sleep;
					else if (decision?.arguments !== undefined) args = decision.arguments;
				} catch (error) {
					if (runtime.signal.aborted) throw error;
					block = errorMessage(error);
				}
			});
			if (block !== undefined) {
				const blocked = harnessError("blocked", `Tool call blocked: ${block}`);
				return reject(runtime, task.input, call, tool, blocked, context);
			}
			if (sleep !== undefined) return parkAtGate(runtime, task.input, call, tool, sleep, context);
			const validated = validate(tool, call, args);
			if (validated.kind === "invalid")
				return reject(runtime, task.input, call, tool, invalid(validated.error), context);
			// Strict JSON: repair may set optional properties to undefined, which the slot and checkpoint cannot hold.
			const final = copyJson(validated.args, { omitUndefinedProperties: true }) as JsonObject;
			await commitIntent(runtime, { phase: "execute", arguments: final, replay: tool.replay ?? "unsafe" }, context);
			await run(runtime, task.input, call, tool, final, { startNested: startNestedCall }, context);
		},
		/**
		 * Woken from a park: resolve the tool again, record intent with the wake, and run `execute()` again. A tool that
		 * no longer resolves cannot run or clean up; the call ends `failed`, so what it owns is aborted.
		 */
		parked: async (task, runtime, context) => {
			const { arguments: args, checkpoint } = task.state.checkpoint;
			const wake = task.state.wake;
			const call = await readCall(runtime, task.input, context);
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, call, context);
			const tool = await resolveTool(runtime, task.input, call.name, context);
			if (tool === undefined) {
				const message = `Tool ${call.name} is not available`;
				runtime.report(new Error(`${message}: its parked call ${call.id} cannot run again`));
				const ending = { status: "failed", message } as const;
				return settleFromSlot(runtime, task.input, call, { tool }, ending, "tool_unavailable", message, context);
			}
			const intent = {
				phase: "execute",
				arguments: args,
				replay: tool.replay ?? "unsafe",
				...(wake === undefined ? {} : { wake }),
				...(checkpoint === undefined ? {} : { checkpoint }),
			} as const;
			await commitIntent(runtime, intent, context);
			await run(runtime, task.input, call, tool, args, { wake, checkpoint, startNested: startNestedCall }, context);
		},
		/** Recovery after intent: rerun only when the stored and the current policy both say `safe`. */
		execute: async (task, runtime, context) => {
			const { arguments: args, replay, wake, checkpoint } = task.state.checkpoint;
			const call = await readCall(runtime, task.input, context);
			// Also before an interruption result: its `afterTool` hooks may be what cut the task off.
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, call, context);
			const tool = await resolveTool(runtime, task.input, call.name, context);
			if (replay === "safe" && tool?.replay === "safe") {
				// The rerun reports from scratch: clear what the interrupted attempt published, and show the slot running with
				// the arguments it runs with again, as the deferred commit that showed them may have been lost with the crash.
				// A woken run keeps the details and diagnostics earlier runs left, as a park does.
				await runtime.commit(async (tx) => {
					const found = findSlot(await tx.doc(LiveDoc, runtime.conversationId), runtime.taskId);
					if (found !== undefined) {
						if (wake === undefined) clearProgress(found.slot);
						else clearOutput(found.slot);
						found.slot.status = "running";
						if (found.kind === "nested") found.slot.arguments = args;
					}
					return undefined;
				}, context);
				return run(
					runtime,
					task.input,
					call,
					tool,
					args,
					{ wake, checkpoint, startNested: startNestedCall },
					context,
				);
			}
			// A woken run may have restarted external work that nothing will collect now.
			if (wake !== undefined && tool !== undefined)
				await cancel(runtime, task.input, call, tool, args, checkpoint, context);
			const message = `Tool ${call.name} was interrupted and may have partially run`;
			// `failed` records cancellation intent, so the call's owned conversations, left unsupervised, are aborted.
			const ending = { status: "failed", message } as const;
			// Not cut off too often (checked above), so the hooks run.
			await settleFromSlot(runtime, task.input, call, { tool }, ending, "interrupted", message, context);
		},
	},
	abort: async (task, runtime, context) => {
		const call = await readCall(runtime, task.input, context);
		const checkpoint = task.state.checkpoint;
		// Abandoned after a restart (`TaskOptions.abandonOnRestart`): say whether the call may have run. An unoffered call
		// could not run in any case, and its result says so.
		const [code, message] = isUnoffered(task.input)
			? ["tool_unavailable", `Tool ${call.name} is not available`]
			: task.abortReason !== "restart"
				? ["aborted", `Tool ${call.name} was aborted`]
				: checkpoint.phase === "execute"
					? ["interrupted", `Tool ${call.name} was interrupted by a restart and may have partially run`]
					: checkpoint.phase === "parked"
						? ["abandoned", `Tool ${call.name} was parked: its caller ended with a restart`]
						: ["abandoned", `Tool ${call.name} was not started: its caller ended with a restart`];
		const tool = await toolForLimits(runtime, task.input, call.name, context);
		// External work may be live while no code of the tool runs: parked, or woken and cut off before it parked again.
		// The scheduler ends an abort handler cut off `restartLimit` times itself, so `cancel` cannot keep it from ending.
		if (checkpoint.phase === "parked" || (checkpoint.phase === "execute" && checkpoint.wake !== undefined)) {
			if (tool !== undefined) {
				await cancel(runtime, task.input, call, tool, checkpoint.arguments, checkpoint.checkpoint, context);
			} else {
				runtime.report(
					new Error(`Tool ${call.name} is not available: its parked call ${call.id} was not cancelled`),
				);
			}
		}
		// The scheduler faults the task without a result when its last abort attempt is cut off. That attempt skips the
		// hooks, which may be what cuts it off.
		const hooks = (task.restarts ?? 0) < runtime.settings.restartLimit - 1 ? { tool } : undefined;
		await settleFromSlot(runtime, task.input, call, hooks, { status: "aborted" }, code, message, context);
	},
});

/**
 * Park the call at its gates, before it runs (spec suspendable §5.1): the task sleeps at `call`, its slot `sleeping`,
 * and every wake runs the whole phase again. A sleep the commit refuses (no `until` or signals, a used key, a bad
 * deadline) ends the call `invalid_park`, through `afterTool`.
 */
async function parkAtGate(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	{ until, signals }: GateSleep,
	context: Context,
): Promise<void> {
	try {
		await runtime.commit(async (tx) => {
			const slot = toolSlot(await tx.doc(LiveDoc, runtime.conversationId), runtime.taskId);
			if (slot !== undefined) slot.status = "sleeping";
			return {
				status: "sleeping",
				checkpoint: { phase: "call" },
				...(until === undefined ? {} : { until }),
				...(signals === undefined ? {} : { signals }),
			};
		}, context);
	} catch (error) {
		// A close seals the Session before it signals the run.
		if (runtime.signal.aborted || closeSignal(runtime).aborted) throw error;
		const invalid = harnessError(
			"invalid_park",
			`Tool call ${call.id} cannot wait at its gates: ${errorMessage(error)}`,
		);
		await reject(runtime, input, call, tool, invalid, context);
	}
}

/**
 * Whether a sleeping task is a tool call parked at its gates, before its intent (spec suspendable §5.2): the registry,
 * and every open, wake it, so the gates installed then decide.
 */
export function gatedCall(record: TaskRecord<JsonValue, JsonValue, JsonValue>): boolean {
	return (
		record.kind === TOOL_TASK_NAME &&
		record.state.status === "sleeping" &&
		(record.state.checkpoint as ToolTaskCheckpoint).phase === "call"
	);
}

/**
 * Whether a task's `abandonOnRestart` children survive a restart (spec suspendable §2.5): it is a tool call that was
 * not cut off while running, parked or not started yet, whatever its status.
 */
export function keepsChildren(record: TaskRecord<JsonValue, JsonValue, JsonValue>): boolean {
	if (record.kind !== TOOL_TASK_NAME) return false;
	// A tool task's checkpoint; absent once it holds or has its outcome.
	const phase = (record.state.checkpoint as ToolTaskCheckpoint | undefined)?.phase;
	return phase === "call" || phase === "parked";
}

/**
 * Record intent: the slot shows the call `running` (and a nested call the arguments it runs with), stored like progress
 * (`PROGRESS_COMMIT`), so parallel calls of one round share no immediate write to `nycode.live`; then the `execute`
 * checkpoint, durable before the tool runs.
 */
async function commitIntent(
	runtime: Runtime,
	intent: Extract<ToolTaskCheckpoint, { phase: "execute" }>,
	context: Context,
): Promise<void> {
	await runtime.commit(
		async (tx) => {
			const found = findSlot(await tx.doc(LiveDoc, runtime.conversationId), runtime.taskId);
			if (found !== undefined) found.slot.status = "running";
			// Assigned whole: an equal value records no change, and a rerun corrects what an earlier attempt showed.
			if (found?.kind === "nested") found.slot.arguments = intent.arguments;
			return undefined;
		},
		context,
		PROGRESS_COMMIT,
	);
	await runtime.commit(() => ({ status: "running", checkpoint: intent }), context);
}

/**
 * End a call cut off `settings.restartLimit` times in a row (spec §5.4) with an error result, built from the slot like
 * an interrupted call's, instead of running it again. `failed`, like an interruption, so its owned work is aborted.
 */
async function endCutOff(
	runtime: Runtime,
	task: { readonly restarts?: number; readonly input: ToolTaskInput },
	call: ToolHookCall,
	context: Context,
): Promise<void> {
	const message = `Tool ${call.name} was interrupted ${cutOffCount(task)}; it is not run again`;
	const ending = { status: "failed", message, reason: "restart_limit" } as const;
	// Past the limit the hooks may be what keeps cutting the task off (`salvageable`).
	const hooks = salvageable(task, runtime)
		? { tool: await toolForLimits(runtime, task.input, call.name, context) }
		: undefined;
	await settleFromSlot(runtime, task.input, call, hooks, ending, "restart_limit", message, context);
}

/**
 * Settle a result the Harness decided in the `call` phase, without running the tool: the tool did not resolve, the
 * arguments are invalid, or `beforeTool` blocked the call. `afterTool` applies as to an executed call's result.
 */
async function reject(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration | undefined,
	result: ToolExecutionResult,
	context: Context,
): Promise<void> {
	const settled = await afterHarnessResult(runtime, input, call, tool, result, undefined, context);
	await settle(runtime, input, call, COMPLETED, settled, context);
}

/**
 * Settle an error result built from the call's slot (`fromSlot`): an interruption, the restart limit, or an abort.
 * The tool is not running, so the slot read before the commit is still current when it commits. With `hooks`, the
 * result passes `afterTool` and is bounded with the limits of `hooks.tool` (the defaults when it is `undefined`);
 * without, it is settled as built, when the hooks may be what cuts the task off.
 */
async function settleFromSlot(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	hooks: { readonly tool: ToolRegistration | undefined } | undefined,
	ending: Ending,
	code: string,
	message: string,
	context: Context,
): Promise<void> {
	const live = await runtime.snapshot(LiveDoc, runtime.conversationId, context);
	const { result, truncation } = fromSlot(
		live === undefined ? undefined : toolSlot(live, runtime.taskId),
		code,
		message,
	);
	const settled =
		hooks !== undefined
			? await afterHarnessResult(runtime, input, call, hooks.tool, result, truncation, context)
			: truncation === undefined
				? result
				: { ...result, diagnostics: [...(result.diagnostics ?? []), truncation] };
	await settle(runtime, input, call, ending, settled, context);
}

/**
 * The tool whose output limits bound a hooks' result: the called tool, or none when it, or the agent, fails to resolve,
 * and for an unoffered call, which never resolves its name.
 */
async function toolForLimits(
	runtime: Runtime,
	input: ToolTaskInput,
	name: string,
	context: Context,
): Promise<ToolRegistration | undefined> {
	if (isUnoffered(input)) return undefined;
	return resolveTool(runtime, input, name, context).catch(() => undefined);
}

/** A model-issued call to a tool its request did not offer (spec §8.3). */
function isUnoffered(input: ToolTaskInput): boolean {
	return input.kind === "model" && input.unoffered === true;
}

/** The called tool: among the tools the model is offered for a model-issued call, else among those tools may call. */
async function resolveTool(
	runtime: Runtime,
	input: ToolTaskInput,
	name: string,
	context: Context,
): Promise<ToolRegistration | undefined> {
	const agent = await runtime.agent(context);
	return (input.kind === "model" ? agent.tools : agent.callable).find((tool) => tool.name === name);
}

/** The call: from the input for a nested call, which hooks see with its parent, else from the assistant entry. */
async function readCall(runtime: Runtime, input: ToolTaskInput, context: Context): Promise<ToolHookCall> {
	if (input.kind === "nested") {
		context.telemetry.setAttributes({
			"tool.name": input.call.name,
			"tool.call_id": input.call.id,
		});
		return { ...input.call, parent: { taskId: input.parent, callId: input.parentCallId } };
	}
	const entry = await runtime.entry(AssistantEntry, input.assistant, context);
	const message = entry?.model?.[0];
	const call =
		message?.role === "assistant"
			? message.content.find(
					(content): content is ToolCall => content.type === "toolCall" && content.id === input.callId,
				)
			: undefined;
	if (call === undefined) throw new Error(`Entry ${input.assistant} has no tool call ${input.callId}`);
	context.telemetry.setAttributes({
		"tool.name": call.name,
		"tool.call_id": call.id,
	});
	return call;
}

/** Arguments, or why they are invalid. */
type Checked =
	| { readonly kind: "valid"; readonly args: JsonObject }
	| { readonly kind: "invalid"; readonly error: string };

/** The call's arguments as repaired by the tool; a throwing repair makes them invalid. */
function prepare(tool: ToolRegistration, args: JsonObject): Checked {
	if (tool.prepareArguments === undefined) return { kind: "valid", args };
	try {
		return { kind: "valid", args: tool.prepareArguments(args) as JsonObject };
	} catch (error) {
		return { kind: "invalid", error: errorMessage(error) };
	}
}

/** Arguments validated and coerced against the implementation's schema. */
function validate(tool: ToolRegistration, call: ToolCall, args: JsonObject): Checked {
	try {
		return { kind: "valid", args: validateToolArguments(tool, { ...call, arguments: args }) as JsonObject };
	} catch (error) {
		return { kind: "invalid", error: errorMessage(error) };
	}
}

/**
 * Create nested call `key` of the call `parentCallId` in one commit: its tool task, owned by the calling task, its slot,
 * and its `NestedCallDoc`. A key already made returns that call's task when it names the same tool and arguments.
 */
async function startNestedCall(
	runtime: Runtime,
	parentCallId: string,
	name: string,
	args: JsonObject,
	options: { readonly key: string; readonly progress: boolean | undefined; readonly abandonOnRestart: boolean },
	context: Context,
): Promise<TaskId<ToolTaskResult>> {
	const key = options.key;
	const call: ToolCall = {
		type: "toolCall",
		id: `${parentCallId}/${key}`,
		name,
		arguments: copyJson(args, { omitUndefinedProperties: true }) as JsonObject,
	};
	let id: TaskId<ToolTaskResult> | undefined;
	let replayed = false;
	await runtime.commit(async (tx) => {
		// Opened, or created empty for a key not made yet.
		const state = await tx.doc(NestedCallDoc, runtime.taskId, key, null);
		const existing = state.taskId;
		if (existing !== undefined) {
			const input =
				state.kind === "task" ? undefined : ((await tx.task(existing))?.input as ToolTaskInput | undefined);
			const same =
				input?.kind === "nested" &&
				input.call.name === name &&
				jsonEqual(input.call.arguments as JsonValue, call.arguments as JsonValue);
			if (!same) throw new Error(`Nested call ${call.id} was already made with another tool or other arguments`);
			id = existing as TaskId<ToolTaskResult>;
			replayed = state.result !== undefined;
			return undefined;
		}
		const input: ToolTaskInput = {
			kind: "nested",
			parent: runtime.taskId,
			parentCallId,
			key,
			call,
			...(options.progress === false ? { progress: false } : {}),
		};
		const created = await tx.createTask(ToolTask, input, {
			ownership: { kind: "task", taskId: runtime.taskId },
			abandonOnRestart: options.abandonOnRestart,
		});
		state.kind = "nested";
		state.taskId = created;
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		live.nestedTools ??= [];
		const slot: NestedToolSlot = {
			callId: call.id,
			parentCallId,
			parentTaskId: runtime.taskId,
			name,
			taskId: created,
			arguments: call.arguments as JsonObject,
			status: "pending",
		};
		live.nestedTools.push(slot as Draft<NestedToolSlot>);
		id = created;
		return undefined;
	}, context);
	if (replayed) {
		context.telemetry.addEvent("nycode.durable.replay", { "tool.name": name });
	}
	return id!;
}
