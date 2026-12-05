// Settling a tool call: the final result after `afterTool` and bounds, then its commit as an entry or a nested result.

import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import { copyJson, type JsonRepresentation, type JsonValue } from "@nycode/chord/json";
import { compile, type Validator } from "@nycode/schema";
import { formats } from "@nycode/schema/formats";
import { toolExtension } from "../documents/agent.ts";
import { findSlot, finishSlot, LiveDoc, removeNestedSlots } from "../documents/live.ts";
import { recordUsage } from "../documents/usage.ts";
import type { ToolHookCall } from "../model-requests/hooks.ts";
import type {
	NestedToolExecutionResult,
	ToolControl,
	ToolDiagnostic,
	ToolExecutionResult,
	ToolRegistration,
} from "../types.ts";
import { optionalExtension } from "../util.ts";
import type { Reported } from "./attempt.ts";
import {
	appendToolResult,
	boundContent,
	type Content,
	type Ending,
	nestedResult,
	outputLimits,
	outputValue,
	summaryOf,
	toolDiagnostic,
	truncated,
} from "./results.ts";
import {
	MADE_NESTED_CALLS,
	NestedCallDoc,
	type Runtime,
	TOOL_TASK_NAME,
	type ToolTaskInput,
	type ToolTaskResult,
} from "./task-types.ts";

/**
 * The settled result: the tool's result with the retained output and last details as fallbacks, its diagnostics after
 * those reported through the api, `afterTool` applied, explicit text bounded, and `structuredOutput` checked against the
 * tool's schema, with the Harness's diagnostics last. A nested call whose `structuredOutput` breaks the contract gets an
 * error result without it; a model-issued call only loses it, and the break is reported to the host.
 */
export async function finalResult(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	result: ToolExecutionResult,
	reported: Reported,
	context: Context,
): Promise<ToolExecutionResult> {
	const harness: ToolDiagnostic[] = [];
	const retained = result.output === undefined ? reported.output.snapshot() : undefined;
	const output: Content =
		retained === undefined ? result.output! : retained.text === "" ? [] : [{ type: "text", text: retained.text }];
	// `null` is a value of details, so test for undefined rather than for nullish.
	const details = result.details === undefined ? reported.details : result.details;
	let final: ToolExecutionResult = {
		...result,
		output,
		...(details === undefined ? {} : { details }),
		diagnostics: [...reported.diagnostics, ...(result.diagnostics ?? [])],
	};
	await runtime.hooks.each("afterTool", async (hook) => {
		final = (await hook(call, final, runtime, context)) ?? final;
	});
	// The retained output's truncation applies only while afterTool kept that output.
	if (retained !== undefined && retained.droppedBytes > 0 && final.output === output) {
		harness.push(truncated(retained, reported.limits.retain));
	}
	const bounded = boundContent(final.output ?? [], reported.limits);
	if (bounded.droppedBytes > 0) harness.push(truncated(bounded, reported.limits.retain));
	const broken = structuredOutputError(tool, final);
	if (broken !== undefined) {
		const { structuredOutput: _dropped, ...rest } = final;
		if (input.kind === "nested") {
			final = { ...rest, isError: true };
			harness.push(toolDiagnostic("invalid_structured_output", broken));
		} else {
			// The model never sees structured output, so its call stands; the host learns of the broken tool.
			final = rest;
			await reportToolError(runtime, tool, new Error(broken), context);
		}
	}
	// Programs get the tool's own value: without a schema, its output. The model reads only `output`, so model-issued
	// calls skip both.
	if (input.kind === "nested" && tool.structuredOutputSchema === undefined) {
		final = { ...final, structuredOutput: outputValue(bounded.content) as JsonValue };
	}
	// A schema tool's error result without structured output has its text only in the output, which programs never
	// get: it becomes an error diagnostic, as a thrown error's message does, unless one says what went wrong already.
	if (
		input.kind === "nested" &&
		tool.structuredOutputSchema !== undefined &&
		final.isError === true &&
		final.structuredOutput === undefined &&
		![...(final.diagnostics ?? []), ...harness].some((diagnostic) => diagnostic.severity === "error")
	) {
		const text = bounded.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
		if (text !== "") harness.push(toolDiagnostic("tool_error", text));
	}
	return { ...final, output: bounded.content, diagnostics: [...(final.diagnostics ?? []), ...harness] };
}

/** Report a failure of the tool's code as an `extension_error`, naming its extension when the agent resolves. */
export async function reportToolError(
	runtime: Runtime,
	tool: ToolRegistration,
	error: unknown,
	context: Context,
): Promise<void> {
	const extension = await runtime.agent(context).then(
		(agent) => toolExtension(agent, tool.name),
		() => undefined,
	);
	runtime.report(error, { kind: "extension", ...optionalExtension(extension) });
}

/**
 * A result the Harness wrote itself, without executing the tool, after the `afterTool` chain, normalized like an
 * executed call's: the output bounded with the tool's limits (the defaults when it did not resolve), a truncation
 * diagnostic when that dropped something, and the hooks' `structuredOutput` dropped, since the tool never produced
 * one. A nested call that the hooks turned into a success gets the bounded output as its value, as a schema-less
 * tool's success does, unless the tool declares a schema. `usage` is kept and recorded; `control` applies only when
 * the task completes. `truncation` describes what the result's own output lost before (a slot's retained output); it
 * is kept only while the hooks keep that output.
 */
export async function afterHarnessResult(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration | undefined,
	result: ToolExecutionResult,
	truncation: ToolDiagnostic | undefined,
	context: Context,
): Promise<ToolExecutionResult> {
	let final = result;
	await runtime.hooks.each("afterTool", async (hook) => {
		final = (await hook(call, final, runtime, context)) ?? final;
	});
	const harness: ToolDiagnostic[] = [];
	if (truncation !== undefined && final.output === result.output) harness.push(truncation);
	const limits = outputLimits(tool);
	const bounded = boundContent(final.output ?? [], limits);
	if (bounded.droppedBytes > 0) harness.push(truncated(bounded, limits.retain));
	const { structuredOutput: _dropped, ...rest } = final;
	const value =
		input.kind === "nested" && final.isError !== true && tool?.structuredOutputSchema === undefined
			? { structuredOutput: outputValue(bounded.content) as JsonValue }
			: {};
	return { ...rest, ...value, output: bounded.content, diagnostics: [...(rest.diagnostics ?? []), ...harness] };
}

const structuredValidators = new WeakMap<object, Validator>();

/** Why a result's `structuredOutput` breaks the tool's contract, or `undefined` when it keeps it. */
function structuredOutputError(tool: ToolRegistration, result: ToolExecutionResult): string | undefined {
	const schema = tool.structuredOutputSchema;
	const value = result.structuredOutput;
	if (schema === undefined) {
		return value === undefined
			? undefined
			: `Tool ${tool.name} returned structuredOutput but declares no structuredOutputSchema`;
	}
	if (value === undefined) {
		return result.isError === true ? undefined : `Tool ${tool.name} returned no structuredOutput`;
	}
	let validator = structuredValidators.get(schema);
	if (validator === undefined) {
		validator = compile(schema, { formats, unresolvedRefs: "reject" });
		structuredValidators.set(schema, validator);
	}
	if (validator.check(value)) return undefined;
	const [first] = validator.errors(value);
	const path =
		first?.path
			.slice(1)
			.split("/")
			.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
			.join(".") || "root";
	return `Tool ${tool.name} returned structuredOutput that does not match its schema: ${path}: ${first?.message ?? "invalid"}`;
}

/**
 * Commit the tool's terminal state and mark its slot done. A model-issued call appends its result entry and ends with
 * the entry ID; a nested call writes its result to the caller's `NestedCallDoc`, records its usage, and ends with a
 * small receipt. Nested calls this call left running are aborted first, so they report into their slots before the
 * slots below the call leave `nycode.live`. `control` applies only when the task completes.
 */
export async function settle(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	ending: Ending,
	result: ToolExecutionResult,
	context: Context,
	measured?: number,
): Promise<void> {
	// A crash in between leaves the call in `execute`: a safe rerun reattaches to the calls, an interruption ends here.
	// Every live nested call the task owns, also those an earlier attempt made and this one never called again.
	const nestedIds = (await runtime.ownedTasks(context))
		.filter((record) => record.kind === TOOL_TASK_NAME && (record.input as ToolTaskInput).kind === "nested")
		.map((record) => record.id);
	// Read before the settling commit: no admission starts after `ended`, and those underway were awaited.
	const madeNested = (await runtime.memo(MADE_NESTED_CALLS, context)) === true;
	// Mark them all before waiting for any: one may run until a sibling is cancelled.
	await Promise.all(nestedIds.map((id) => runtime.abortOwned(id, context)));
	await runtime.commit(async (tx, current) => {
		const conversationId = runtime.conversationId;
		// The call's whole span, parks, reruns, and downtime included (spec suspendable §4.2); a record from before
		// lifecycle times keeps the last attempt's execution time.
		const durationMs = current.startedAt === undefined ? measured : runtime.now() - current.startedAt;
		const live = await tx.doc(LiveDoc, conversationId);
		const found = findSlot(live, runtime.taskId);
		let settled: ToolTaskResult;
		if (input.kind === "nested") {
			const nested = nestedResult(runtime.taskId, result, durationMs);
			if (nested.usage !== undefined) await recordUsage(tx, conversationId, "tools", call.name, nested.usage);
			// The caller is never terminal before its owned nested calls, so its document is open; another task in it is a
			// bug, not a race.
			const state = await tx.doc(NestedCallDoc, input.parent, input.key, null);
			if (state.taskId !== runtime.taskId) throw new Error(`Nested call ${call.id} is not in its caller's index`);
			state.result = nested as unknown as Draft<JsonRepresentation<NestedToolExecutionResult>>;
			if (found?.kind === "nested") {
				finishSlot(found.slot);
				found.slot.summary = summaryOf(nested, result.output ?? []);
			}
			settled = { kind: "nested" };
		} else {
			const timing = { timestamp: runtime.now(), durationMs };
			const entry = await appendToolResult(tx, conversationId, call, result, timing);
			if (found?.kind === "model") {
				finishSlot(found.slot);
				found.slot.entry = entry.id;
			}
			// Tools build control objects freely; drop keys set to undefined so the task result is strict JSON.
			const control =
				result.control === undefined || ending.status !== "completed"
					? {}
					: { control: copyJson(result.control as JsonValue, { omitUndefinedProperties: true }) as ToolControl };
			settled = { kind: "model", entryId: entry.id, ...control };
		}
		// A call that made no nested calls, in any attempt, has no slots below it; skipping the scan keeps many leaves
		// linear. Committed before the read: no nested call is admitted after `ended`.
		if (madeNested) removeNestedSlots(live, runtime.taskId);
		if (ending.status === "aborted") return { status: "terminal", outcome: { status: "aborted", result: settled } };
		if (ending.status === "failed") {
			const error = {
				message: ending.message,
				...(ending.reason === undefined ? {} : { detail: { reason: ending.reason } }),
			};
			return { status: "terminal", outcome: { status: "failed", error, result: settled } };
		}
		return { status: "terminal", outcome: { status: "completed", result: settled } };
	}, context);
}
