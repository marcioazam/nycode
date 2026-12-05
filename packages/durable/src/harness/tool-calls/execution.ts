// The three ways a tool's code runs: `run` (execute and settle or park), `park` (validate and commit a park) and `cancel`.

import { type Context, withAbortSignal, withoutAbortSignal } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { errorMessage } from "../../errors.ts";
import type { JsonObject } from "../../types.ts";
import { clearOutput, LiveDoc, toolSlot } from "../documents/live.ts";
import { assignJson } from "../model-requests/assign-json.ts";
import type { ToolHookCall } from "../model-requests/hooks.ts";
import { closeSignal } from "../scheduling/runtime/task-runtime.ts";
import type { ToolExecutionResult, ToolPark, ToolRegistration } from "../types.ts";
import { type Attempt, type AttemptStart, startAttempt } from "./attempt.ts";
import { isPark, parkError } from "./parks.ts";
import { COMPLETED, harnessError, toolDiagnostic } from "./results.ts";
import { finalResult, reportToolError, settle } from "./settlement.ts";
import type { Runtime, ToolTaskInput } from "./task-types.ts";

/** Execute with the resolved implementation, then settle its result or park the call. */
export async function run(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	args: JsonObject,
	resumed: AttemptStart,
	context: Context,
): Promise<void> {
	const attempt = await startAttempt(runtime, input, call, tool, resumed, context);
	let returned: ToolExecutionResult | ToolPark;
	let ending = COMPLETED;
	// Execution time of this attempt, for a record without `startedAt` (`settle()`).
	let measured: number | undefined;
	try {
		attempt.env = await runtime.env(context);
		const startedAt = performance.now();
		try {
			returned = await tool.execute(args, attempt.api, context);
		} finally {
			measured = Math.round(performance.now() - startedAt);
		}
	} catch (error) {
		if (runtime.signal.aborted) {
			attempt.ended = true;
			for (const waiter of await attempt.progress.stop()) waiter.reject(error);
			throw error;
		}
		returned = { isError: true, diagnostics: [toolDiagnostic("tool_error", errorMessage(error))] };
		// A throw, from `execute()` or from building the environment, ends the task `failed`, which cancels what the call
		// owned; it no longer supervises it. The error text is already in the result.
		ending = { status: "failed", message: `Tool ${call.name} threw` };
	}
	// Details still waiting for a progress commit settle with the next commit, the park's or the result's.
	const pending = await attempt.end();
	try {
		if (isPark(returned)) {
			const invalid = await park(runtime, input, call, tool, args, returned, attempt, context);
			if (invalid === undefined) {
				for (const waiter of pending) waiter.resolve();
				return;
			}
			returned = harnessError("invalid_park", `Tool ${call.name} returned an invalid park: ${invalid}`);
			ending = { status: "failed", message: `Tool ${call.name} returned an invalid park` };
		}
		const settled = await finalResult(runtime, input, call, tool, returned, attempt.reported, context);
		await settle(runtime, input, call, ending, settled, context, measured);
	} catch (error) {
		for (const waiter of pending) waiter.reject(error);
		throw error;
	}
	for (const waiter of pending) waiter.resolve();
}

/**
 * Park the call (spec suspendable §4.2). One commit persists the details and diagnostics the attempt reported, shows the
 * slot `sleeping` or `waiting` without output, and stores the `parked` checkpoint with the park's sleep or wait; the
 * call's live nested calls keep running. Returns why the park is invalid instead, when it is. When the commit is refused
 * because the call was abort-marked meanwhile, `cancel` cleans up what the run started before the error ends the run.
 */
async function park(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	args: JsonObject,
	returned: ToolPark,
	attempt: Attempt,
	context: Context,
): Promise<string | undefined> {
	const { api, reported } = attempt;
	const shape = parkError(tool, returned, api);
	if (shape !== undefined) return shape;
	if (returned.kind === "wait") {
		for (const id of returned.on) {
			if ((await runtime.getTask(id, context))?.owner !== runtime.taskId)
				return `task ${id} is not owned by the call`;
		}
	}
	const { checkpoint } = returned;
	const parked = {
		phase: "parked",
		arguments: args,
		replay: tool.replay ?? "unsafe",
		...(checkpoint === undefined ? {} : { checkpoint }),
	} as const;
	const streams = input.kind === "model" || input.progress !== false;
	try {
		await runtime.commit(async (tx) => {
			const slot = toolSlot(await tx.doc(LiveDoc, runtime.conversationId), runtime.taskId);
			if (slot !== undefined) {
				if (streams && reported.details !== undefined) assignJson(slot, "details", reported.details);
				if (streams && reported.diagnostics.length > 0) assignJson(slot, "diagnostics", reported.diagnostics);
				clearOutput(slot);
				slot.status = returned.kind === "sleep" ? "sleeping" : "waiting";
			}
			if (returned.kind === "sleep") {
				const { until, signals } = returned;
				return {
					status: "sleeping",
					checkpoint: parked,
					...(until === undefined ? {} : { until }),
					...(signals === undefined ? {} : { signals }),
				};
			}
			return { status: "waiting", checkpoint: parked, on: returned.on, policy: returned.policy };
		}, context);
	} catch (error) {
		// The sleep or wait broke a rule the commit checks: a deadline, a used key, a missing task, a wait cycle. A close
		// seals the Session before it signals the run.
		if (!runtime.signal.aborted && !closeSignal(runtime).aborted) return errorMessage(error);
		// Abort-marked meanwhile, unlike a close, which leaves the run to recovery: the park is not stored, so clean up
		// with its checkpoint now, in a context only the Harness's close cancels.
		const cleanup = withAbortSignal(closeSignal(runtime), withoutAbortSignal(context));
		if ((await runtime.getTask(runtime.taskId, cleanup))?.abortRequested === true) {
			await cancel(runtime, input, call, tool, args, checkpoint, cleanup);
		}
		throw error;
	}
	return undefined;
}

/**
 * Run the tool's `cancel`, if it has one, to clean up the external work of a call that parked (spec suspendable §4.2):
 * `api.checkpoint` is the last park's, `api.wake` undefined, and the api starts no nested calls or tasks. A throw is
 * reported; the call ends either way.
 */
export async function cancel(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	args: JsonObject,
	checkpoint: JsonValue | undefined,
	context: Context,
): Promise<void> {
	if (tool.cancel === undefined) return;
	const refused = (): never => {
		throw new Error(`Tool ${call.name} cannot start nested calls or tasks in cancel`);
	};
	const attempt = await startAttempt(runtime, input, call, tool, { checkpoint, startNested: refused }, context);
	try {
		attempt.env = await runtime.env(context);
		// Spread once the environment is built: the copy reads the getters once.
		await tool.cancel(args, { ...attempt.api, executeTool: refused, createTask: refused }, context);
	} catch (error) {
		// Only the Harness's close cancels a cleanup.
		if (context.abortSignal?.aborted === true) throw error;
		await reportToolError(runtime, tool, error, context);
	}
	for (const waiter of await attempt.end()) waiter.resolve();
}
