// The tool calls of one assistant message: sequential and parallel spans, their events and tool-result
// messages, and the recovery that gives every call a result when something unexpected throws.

import type { AssistantMessage, ToolResultMessage } from "@nycode/ai";
import type {
	AgentContext,
	AgentEventSink,
	AgentLoopConfig,
	AgentToolCall,
	AgentToolCallOutcome,
	ToolConcurrency,
} from "../types.ts";
import {
	createAbortedOutcome,
	createErrorToolResult,
	executePreparedToolCall,
	finalizeExecutedToolCall,
	type PreparedToolCall,
	prepareToolCall,
	type ToolUpdateSink,
} from "./tool-call-execution.ts";

/** Default sliding-window concurrency cap for parallel tool spans. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10;

export type ExecutedToolCallBatch = {
	messages: ToolResultMessage[];
	terminate: boolean;
};

type ExecutedToolCallSpan = ExecutedToolCallBatch & {
	outcomes: AgentToolCallOutcome[];
};

/** What every tool call of one assistant message shares. */
type ToolCallBatchRun = {
	context: AgentContext;
	assistantMessage: AssistantMessage;
	config: AgentLoopConfig;
	signal: AbortSignal | undefined;
	emit: AgentEventSink;
	/** Repeated-call warnings to append to a tool result, by tool call id. */
	loopWarningsById: ReadonlyMap<string, string>;
	/** Outcome of every call that has one, so recovery never replaces a real result. */
	outcomesById: Map<string, AgentToolCallOutcome>;
	/** Tool-result message of every call whose message events were emitted. */
	messagesById: Map<string, ToolResultMessage>;
};

type ParallelToolCallEntry =
	| { kind: "done"; outcome: AgentToolCallOutcome }
	| { kind: "deferred"; run: () => Promise<AgentToolCallOutcome>; concurrency: ToolConcurrency };

/**
 * Fail all tool calls from an assistant message that was truncated by the
 * output token limit. Streamed tool-call arguments are finalized with a
 * best-effort JSON salvage parser, so a truncated message can yield tool calls
 * whose arguments parse and validate but are silently incomplete. None of them
 * are safe to execute; report each as an error so the model can re-issue them.
 */
export async function failToolCallsFromTruncatedMessage(
	toolCalls: AgentToolCall[],
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const messages: ToolResultMessage[] = [];
	for (const toolCall of toolCalls) {
		await emitToolExecutionStart(toolCall, emit);
		const outcome: AgentToolCallOutcome = {
			toolCall,
			result: createErrorToolResult(
				`Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments. Break large payloads into smaller tool calls.`,
			),
			isError: true,
		};
		await emitToolExecutionEnd(outcome, emit);
		const toolResultMessage = createToolResultMessage(outcome);
		await emitToolResultMessage(toolResultMessage, emit);
		messages.push(toolResultMessage);
	}
	return { messages, terminate: false };
}

/**
 * Execute tool calls from an assistant message.
 *
 * In `"parallel"` mode (the default), contiguous parallel-eligible calls form spans bounded by
 * `maxParallelToolCalls` (default 10), while tools whose `executionMode` is `"sequential"` act as
 * barriers that execute alone between spans. `executionMode` is resolved dynamically as each span
 * begins, so mutations to `currentContext.tools` by an earlier span take effect immediately.
 *
 * If an unexpected error escapes mid-batch (a failing event listener, for example), every call still
 * gets a result, so the transcript never retains orphaned `toolCall` blocks: a call that already has
 * an outcome keeps it, and a call without one gets a synthetic `isError: true` result.
 */
export async function executeToolCalls(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	loopWarningsById: ReadonlyMap<string, string>,
): Promise<ExecutedToolCallBatch> {
	const toolCalls = assistantMessage.content.filter((c) => c.type === "toolCall");
	const startedIds = new Set<string>();
	const endedIds = new Set<string>();
	const run: ToolCallBatchRun = {
		context: currentContext,
		assistantMessage,
		config,
		signal,
		loopWarningsById,
		outcomesById: new Map(),
		messagesById: new Map(),
		emit: async (event) => {
			if (event.type === "tool_execution_start") startedIds.add(event.toolCallId);
			else if (event.type === "tool_execution_end") endedIds.add(event.toolCallId);
			await emit(event);
		},
	};

	try {
		return await runToolCallSpans(run, toolCalls);
	} catch (unexpectedError) {
		const errorText = unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError);
		const outcomes: AgentToolCallOutcome[] = [];
		const messages: ToolResultMessage[] = [];
		for (const toolCall of toolCalls) {
			const settled = run.outcomesById.get(toolCall.id);
			const outcome = settled ?? {
				toolCall,
				result: createErrorToolResult(
					`Tool call "${toolCall.name}" aborted due to unexpected internal error: ${errorText}`,
				),
				isError: true,
			};
			if (!startedIds.has(toolCall.id)) await emitDuringRecovery(() => emitToolExecutionStart(toolCall, run.emit));
			if (!endedIds.has(toolCall.id)) await emitDuringRecovery(() => emitToolExecutionEnd(outcome, run.emit));
			let message = run.messagesById.get(toolCall.id);
			if (!message) {
				// The call kept its real result, so the error is reported next to it rather than in its place.
				const interruption = settled
					? `[This tool call finished, but an internal error interrupted the tool batch afterwards: ${errorText}]`
					: undefined;
				const recovered = createToolResultMessage(outcome, loopWarningsById.get(toolCall.id), interruption);
				await emitDuringRecovery(() => emitToolResultMessage(recovered, run.emit));
				message = recovered;
			}
			outcomes.push(outcome);
			messages.push(message);
		}
		return { messages, terminate: shouldTerminateToolBatch(outcomes) };
	}
}

/** Recovery gives every call its result even when a listener keeps failing, so a listener error is dropped here. */
async function emitDuringRecovery(emission: () => Promise<void>): Promise<void> {
	try {
		await emission();
	} catch {
		// The error that started the recovery is already in the tool results; a second one adds nothing.
	}
}

async function runToolCallSpans(run: ToolCallBatchRun, toolCalls: AgentToolCall[]): Promise<ExecutedToolCallBatch> {
	const isSequentialTool = (toolCall: AgentToolCall): boolean =>
		run.context.tools?.find((t) => t.name === toolCall.name)?.executionMode === "sequential";
	const maxConcurrency = Math.max(1, Math.trunc(run.config.maxParallelToolCalls ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS));

	if (run.config.toolExecution === "sequential") return runSequentialSpan(run, toolCalls);
	if (run.config.mixedBatchGrouping === false) {
		// The rule before spans existed: one sequential tool makes the whole batch sequential.
		return toolCalls.length > 1 && !toolCalls.some(isSequentialTool)
			? runParallelSpan(run, toolCalls, maxConcurrency)
			: runSequentialSpan(run, toolCalls);
	}

	const outcomes: AgentToolCallOutcome[] = [];
	const messages: ToolResultMessage[] = [];
	let remaining = toolCalls;
	while (remaining.length > 0) {
		// Classified as each span begins: an earlier span may have changed a tool's `executionMode`.
		const firstSequential = remaining.findIndex(isSequentialTool);
		const parallelCount = firstSequential === -1 ? remaining.length : firstSequential;
		// A sequential tool, or a lone parallel one, runs as a span of one.
		const span = remaining.slice(0, Math.max(1, parallelCount));
		remaining = remaining.slice(span.length);
		const result =
			span.length > 1 ? await runParallelSpan(run, span, maxConcurrency) : await runSequentialSpan(run, span);
		outcomes.push(...result.outcomes);
		messages.push(...result.messages);
	}
	return { messages, terminate: shouldTerminateToolBatch(outcomes) };
}

async function runSequentialSpan(run: ToolCallBatchRun, toolCalls: AgentToolCall[]): Promise<ExecutedToolCallSpan> {
	const outcomes: AgentToolCallOutcome[] = [];
	const messages: ToolResultMessage[] = [];

	for (const toolCall of toolCalls) {
		await emitToolExecutionStart(toolCall, run.emit);
		const preparation = await prepareToolCall(run.context, run.assistantMessage, toolCall, run.config, run.signal);
		const outcome: AgentToolCallOutcome =
			preparation.kind === "immediate"
				? { toolCall, result: preparation.result, isError: preparation.isError }
				: await finalizeExecutedToolCall(
						run.context,
						run.assistantMessage,
						preparation,
						await executePreparedToolCall(preparation, run.signal, toolExecutionUpdateSink(toolCall, run.emit)),
						run.config,
						run.signal,
					);
		await announceOutcome(run, outcome);
		messages.push(await appendToolResultMessage(run, outcome));
		outcomes.push(outcome);
	}

	return { outcomes, messages, terminate: shouldTerminateToolBatch(outcomes) };
}

async function runParallelSpan(
	run: ToolCallBatchRun,
	toolCalls: AgentToolCall[],
	maxConcurrency: number,
): Promise<ExecutedToolCallSpan> {
	const entries: ParallelToolCallEntry[] = [];

	for (const toolCall of toolCalls) {
		await emitToolExecutionStart(toolCall, run.emit);
		const preparation = await prepareToolCall(run.context, run.assistantMessage, toolCall, run.config, run.signal);
		if (preparation.kind === "prepared") {
			entries.push({
				kind: "deferred",
				run: createParallelToolRun(run, preparation),
				concurrency: preparation.tool.concurrency ?? "shared",
			});
			continue;
		}
		const outcome: AgentToolCallOutcome = { toolCall, result: preparation.result, isError: preparation.isError };
		await announceOutcome(run, outcome);
		entries.push({ kind: "done", outcome });
	}

	const outcomes = await scheduleParallelToolRuns(entries, maxConcurrency);
	const messages: ToolResultMessage[] = [];
	for (const outcome of outcomes) {
		messages.push(await appendToolResultMessage(run, outcome));
	}

	return { outcomes, messages, terminate: shouldTerminateToolBatch(outcomes) };
}

/**
 * Run the deferred calls of a parallel batch, at most `limit` at a time, in batch order. Shared runs overlap;
 * an exclusive run waits for every earlier run and holds back every later one. After the first failure no new
 * run starts, and the error is rethrown only once the in-flight runs settle: the caller recovers the batch and
 * moves on, so no tool may still be running behind it.
 */
async function scheduleParallelToolRuns(
	entries: ParallelToolCallEntry[],
	limit: number,
): Promise<AgentToolCallOutcome[]> {
	const results = new Array<AgentToolCallOutcome>(entries.length);
	const inFlight = new Set<Promise<void>>();
	let failure: { error: unknown } | undefined;
	const start = (index: number, run: () => Promise<AgentToolCallOutcome>): void => {
		const task: Promise<void> = run()
			.then(
				(outcome) => {
					results[index] = outcome;
				},
				(error: unknown) => {
					failure ??= { error };
				},
			)
			.finally(() => inFlight.delete(task));
		inFlight.add(task);
	};

	for (const [index, entry] of entries.entries()) {
		if (failure) break;
		if (entry.kind === "done") {
			results[index] = entry.outcome;
			continue;
		}
		if (entry.concurrency === "exclusive") {
			await Promise.all(inFlight);
			if (failure) break;
			start(index, entry.run);
			await Promise.all(inFlight);
			continue;
		}
		while (inFlight.size >= limit) await Promise.race(inFlight);
		if (failure) break;
		start(index, entry.run);
	}
	await Promise.all(inFlight);
	if (failure) throw failure.error;
	return results;
}

/** The deferred execution of one prepared call of a parallel batch. */
function createParallelToolRun(
	run: ToolCallBatchRun,
	preparation: PreparedToolCall,
): () => Promise<AgentToolCallOutcome> {
	const { toolCall } = preparation;
	return async () => {
		if (run.signal?.aborted) {
			const aborted = createAbortedOutcome();
			const outcome: AgentToolCallOutcome = { toolCall, result: aborted.result, isError: aborted.isError };
			await announceOutcome(run, outcome);
			return outcome;
		}
		// Each parallel call gets its own child AbortController linked one-way from the turn signal: the listeners
		// a tool adds go away with its child signal instead of piling up on the signal of the whole run.
		const childAbort = createChildAbortScope(run.signal);
		try {
			const executed = await executePreparedToolCall(
				preparation,
				childAbort.signal,
				toolExecutionUpdateSink(toolCall, run.emit),
			);
			const outcome = await finalizeExecutedToolCall(
				run.context,
				run.assistantMessage,
				preparation,
				executed,
				run.config,
				childAbort.signal,
			);
			await announceOutcome(run, outcome);
			return outcome;
		} finally {
			childAbort.dispose();
		}
	};
}

function createChildAbortScope(parentSignal: AbortSignal | undefined): {
	signal: AbortSignal;
	dispose: () => void;
} {
	const controller = new AbortController();
	if (!parentSignal) {
		return { signal: controller.signal, dispose: () => {} };
	}
	if (parentSignal.aborted) {
		controller.abort(parentSignal.reason);
		return { signal: controller.signal, dispose: () => {} };
	}
	const onParentAbort = () => {
		controller.abort(parentSignal.reason);
	};
	parentSignal.addEventListener("abort", onParentAbort, { once: true });
	return {
		signal: controller.signal,
		dispose: () => {
			parentSignal.removeEventListener("abort", onParentAbort);
		},
	};
}

function shouldTerminateToolBatch(outcomes: AgentToolCallOutcome[]): boolean {
	return outcomes.length > 0 && outcomes.every((outcome) => outcome.result.terminate === true);
}

/** Record the outcome, then announce it: a listener that throws must not cost the call its real result. */
async function announceOutcome(run: ToolCallBatchRun, outcome: AgentToolCallOutcome): Promise<void> {
	run.outcomesById.set(outcome.toolCall.id, outcome);
	await emitToolExecutionEnd(outcome, run.emit);
}

async function appendToolResultMessage(
	run: ToolCallBatchRun,
	outcome: AgentToolCallOutcome,
): Promise<ToolResultMessage> {
	const message = createToolResultMessage(outcome, run.loopWarningsById.get(outcome.toolCall.id));
	await emitToolResultMessage(message, run.emit);
	run.messagesById.set(outcome.toolCall.id, message);
	return message;
}

async function emitToolExecutionStart(toolCall: AgentToolCall, emit: AgentEventSink): Promise<void> {
	await emit({
		type: "tool_execution_start",
		toolCallId: toolCall.id,
		toolName: toolCall.name,
		args: toolCall.arguments,
	});
}

function toolExecutionUpdateSink(toolCall: AgentToolCall, emit: AgentEventSink): ToolUpdateSink {
	return (partialResult) =>
		emit({
			type: "tool_execution_update",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
			partialResult,
		});
}

async function emitToolExecutionEnd(outcome: AgentToolCallOutcome, emit: AgentEventSink): Promise<void> {
	await emit({
		type: "tool_execution_end",
		toolCallId: outcome.toolCall.id,
		toolName: outcome.toolCall.name,
		result: outcome.result,
		isError: outcome.isError,
		...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
	});
}

/** The transcript message of an outcome; each `note` (a loop warning, a recovery remark) becomes a trailing text block. */
function createToolResultMessage(outcome: AgentToolCallOutcome, ...notes: (string | undefined)[]): ToolResultMessage {
	// Untyped tools (JS extensions) can return results without content; normalize
	// so the null never enters session history or provider payloads.
	const content = [...(outcome.result.content ?? [])];
	for (const note of notes) {
		if (note) content.push({ type: "text", text: note });
	}
	return {
		role: "toolResult",
		toolCallId: outcome.toolCall.id,
		toolName: outcome.toolCall.name,
		content,
		details: outcome.result.details,
		...(outcome.result.usage === undefined ? {} : { usage: outcome.result.usage }),
		isError: outcome.isError,
		...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
		timestamp: Date.now(),
	};
}

async function emitToolResultMessage(toolResultMessage: ToolResultMessage, emit: AgentEventSink): Promise<void> {
	await emit({ type: "message_start", message: toolResultMessage });
	await emit({ type: "message_end", message: toolResultMessage });
}
