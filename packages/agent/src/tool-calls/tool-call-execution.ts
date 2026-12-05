// One tool call from the model's request to its final outcome: lookup, argument validation, hooks and execution.

import { type AssistantMessage, validateToolArguments } from "@nycode/ai";
import type {
	AgentContext,
	AgentLoopConfig,
	AgentTool,
	AgentToolCall,
	AgentToolCallOutcome,
	AgentToolResult,
} from "../types.ts";
import { formatToolNotFoundMessage, resolveToolAlias } from "./tool-not-found.ts";

/** The `beforeToolCall` and `afterToolCall` hooks and the `toolNameAliases` of {@link AgentLoopConfig}. */
export type ToolCallHooks = Pick<AgentLoopConfig, "beforeToolCall" | "afterToolCall" | "toolNameAliases">;

export type ToolUpdateSink = (partialResult: AgentToolResult<unknown>) => Promise<void> | void;

/** A call that passed lookup, validation and `beforeToolCall`, ready to execute. */
export type PreparedToolCall = {
	kind: "prepared";
	/** The call as the model made it: the transcript, the events and the tool result keep its name and id. */
	toolCall: AgentToolCall;
	/** What the hooks see: the same call under the resolved tool's name (equal to `toolCall` without an alias). */
	hookToolCall: AgentToolCall;
	// `any`: the tool lists of `AgentContext` and `AgentState`, whose tools differ in parameter types.
	tool: AgentTool<any>;
	args: unknown;
	/** Tells the model which name it used when the call resolved through an alias. */
	aliasNote?: string;
};

/** A call that ends without executing: aborted, unknown tool, invalid arguments or blocked by a hook. */
export type ImmediateToolCallOutcome = {
	kind: "immediate";
	result: AgentToolResult<unknown>;
	isError: boolean;
};

type ExecutedToolCallOutcome = {
	result: AgentToolResult<unknown>;
	isError: boolean;
	durationMs: number;
};

export function createErrorToolResult(message: string): AgentToolResult<unknown> {
	return {
		content: [{ type: "text", text: message }],
		details: {},
	};
}

/** The outcome of a call that did not run because the run was aborted. */
export function createAbortedOutcome(): ImmediateToolCallOutcome {
	return { kind: "immediate", result: createErrorToolResult("Operation aborted"), isError: true };
}

function errorMessageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// `any`: the tool lists of `AgentContext` and `AgentState`, whose tools differ in parameter types.
function prepareToolCallArguments(tool: AgentTool<any>, toolCall: AgentToolCall): AgentToolCall {
	if (!tool.prepareArguments) {
		return toolCall;
	}
	const preparedArguments = tool.prepareArguments(toolCall.arguments);
	if (preparedArguments === toolCall.arguments) {
		return toolCall;
	}
	return { ...toolCall, arguments: preparedArguments };
}

export async function prepareToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCall: AgentToolCall,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
	// `any`: the tool lists of `AgentContext` and `AgentState`, whose tools differ in parameter types.
	tools: readonly AgentTool<any>[] = currentContext.tools ?? [],
): Promise<PreparedToolCall | ImmediateToolCallOutcome> {
	// Once aborted, skip preparation and the hooks; callers still record this result, so no call
	// is left without one (#9986).
	if (signal?.aborted) return createAbortedOutcome();

	const toolNames = tools.map((t) => t.name);
	const exact = tools.find((t) => t.name === toolCall.name);
	const aliased = exact ? undefined : resolveToolAlias(toolCall.name, toolNames, config.toolNameAliases);
	const tool = exact ?? tools.find((t) => t.name === aliased);
	if (!tool) {
		return {
			kind: "immediate",
			result: createErrorToolResult(formatToolNotFoundMessage(toolCall.name, toolNames)),
			isError: true,
		};
	}

	try {
		const preparedToolCall = prepareToolCallArguments(tool, toolCall);
		const validatedArgs = validateToolArguments(tool, preparedToolCall);
		const hookToolCall = aliased === undefined ? toolCall : { ...toolCall, name: tool.name };
		if (config.beforeToolCall) {
			const beforeResult = await config.beforeToolCall(
				{
					assistantMessage,
					toolCall: hookToolCall,
					args: validatedArgs,
					context: currentContext,
				},
				signal,
			);
			if (signal?.aborted) return createAbortedOutcome();
			if (beforeResult?.block) {
				const result = createErrorToolResult(beforeResult.reason || "Tool execution was blocked");
				if (beforeResult.terminate === true) {
					result.terminate = true;
				}
				return { kind: "immediate", result, isError: true };
			}
		}
		return {
			kind: "prepared",
			toolCall,
			hookToolCall,
			tool,
			args: validatedArgs,
			...(aliased === undefined
				? {}
				: {
						aliasNote: `[Tool "${toolCall.name}" was run as "${tool.name}". Call it as "${tool.name}" from now on.]`,
					}),
		};
	} catch (error) {
		return { kind: "immediate", result: createErrorToolResult(errorMessageOf(error)), isError: true };
	}
}

/**
 * Run `execute()` and wait for the update events it produced. A thrown error becomes an error result;
 * a failing `onUpdate` rejects, because its error is the caller's, not the tool's.
 */
export async function executePreparedToolCall(
	prepared: PreparedToolCall,
	signal: AbortSignal | undefined,
	onUpdate: ToolUpdateSink,
): Promise<ExecutedToolCallOutcome> {
	const updateEvents: Promise<void>[] = [];
	let acceptingUpdates = true;
	const startedAt = performance.now();

	let outcome: Pick<ExecutedToolCallOutcome, "result" | "isError">;
	try {
		const result = await prepared.tool.execute(prepared.toolCall.id, prepared.args, signal, (partialResult) => {
			// The callback belongs to this `execute()` call: updates after it settles are ignored.
			if (!acceptingUpdates) return;
			updateEvents.push(Promise.resolve(onUpdate(partialResult)));
		});
		outcome = { result, isError: result.isError === true };
	} catch (error) {
		outcome = { result: createErrorToolResult(errorMessageOf(error)), isError: true };
	}
	const durationMs = Math.round(performance.now() - startedAt);
	acceptingUpdates = false;
	await Promise.all(updateEvents);
	return { ...outcome, durationMs };
}

export async function finalizeExecutedToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	prepared: PreparedToolCall,
	executed: ExecutedToolCallOutcome,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
): Promise<AgentToolCallOutcome> {
	let result = executed.result;
	let isError = executed.isError;

	if (config.afterToolCall) {
		try {
			const afterResult = await config.afterToolCall(
				{
					assistantMessage,
					toolCall: prepared.hookToolCall,
					args: prepared.args,
					result,
					isError,
					context: currentContext,
				},
				signal,
			);
			if (afterResult) {
				// Structured content not replaced along with the content may no longer match it.
				const structuredContent =
					afterResult.structuredContent ?? (afterResult.content ? undefined : result.structuredContent);
				result = {
					...result,
					content: afterResult.content ?? result.content,
					details: afterResult.details ?? result.details,
				};
				if (afterResult.usage !== undefined) result.usage = afterResult.usage;
				if (afterResult.terminate !== undefined) result.terminate = afterResult.terminate;
				if (structuredContent === undefined) delete result.structuredContent;
				else result.structuredContent = structuredContent;
				isError = afterResult.isError ?? isError;
			}
		} catch (error) {
			result = createErrorToolResult(errorMessageOf(error));
			isError = true;
		}
	}

	if (prepared.aliasNote !== undefined) {
		// Untyped tools (JS extensions) can return a result without content.
		result = { ...result, content: [...(result.content ?? []), { type: "text", text: prepared.aliasNote }] };
	}

	return {
		toolCall: prepared.toolCall,
		result,
		isError,
		durationMs: executed.durationMs,
	};
}

/** Options for {@link runToolCall}. */
export interface RunToolCallOptions extends ToolCallHooks {
	/** Tools the call resolves against. */
	// `any`: the tool lists of `AgentContext` and `AgentState`, whose tools differ in parameter types.
	tools: readonly AgentTool<any>[];
	/** Passed to the hooks as the message that issued the call. */
	assistantMessage: AssistantMessage;
	/** Passed to the hooks as the current agent context. */
	context: AgentContext;
	signal?: AbortSignal;
	onUpdate?: ToolUpdateSink;
}

/**
 * Run one tool call through the same steps as a model-issued call: argument preparation, schema
 * validation, `beforeToolCall`, execution, and `afterToolCall`. Emits no events and adds no
 * messages. Tools that call other tools use this so the hooks (for example permission checks)
 * apply to those calls too.
 *
 * Never rejects for tool failures: an aborted `signal`, unknown tools, validation errors, blocked
 * calls, and thrown errors come back as `isError: true`. An aborted `signal` is checked first,
 * before the hooks run.
 */
export async function runToolCall(toolCall: AgentToolCall, options: RunToolCallOptions): Promise<AgentToolCallOutcome> {
	const { assistantMessage, context, signal } = options;
	const preparation = await prepareToolCall(context, assistantMessage, toolCall, options, signal, options.tools);
	if (preparation.kind === "immediate") {
		return { toolCall, result: preparation.result, isError: preparation.isError };
	}
	const executed = await executePreparedToolCall(preparation, signal, options.onUpdate ?? (() => {}));
	return finalizeExecutedToolCall(context, assistantMessage, preparation, executed, options, signal);
}
