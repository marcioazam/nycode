// Classifying the model's answer: a final answer, a tool round, a retry, a compaction or a failure.

import type { AssistantMessage, ToolCall } from "@nycode/ai";
import { isContextOverflow } from "@nycode/ai/utils/overflow";
import { isRetryableAssistantError, retryDelayMs } from "@nycode/ai/utils/retry";
import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import { UserEntry } from "../../../definitions/entries.ts";
import type { Tx } from "../../../session-types.ts";
import type { EntryId } from "../../../types.ts";
import { applyBoundary, type Boundary, hasQueuedReset, prepareBoundary } from "../../documents/inbox.ts";
import { cutOffCount, endRun, LiveDoc, type LiveState } from "../../documents/live.ts";
import { endedByCrashes } from "../../scheduling/model/task-records.ts";
import type { UserInput } from "../../types.ts";
import { appendAssistant } from "../assistant-entries.ts";
import { compactionPolicy, createCompaction, selectCut } from "../compaction.ts";
import { endFailedRun, prepareFailure } from "./failures.ts";
import { asksAfterRun, createHookTasks, holdRun, type PreparedTask, prepareHookTasks } from "./hooks.ts";
import { createGeneration, handOver, installedGenerationTask, startRun } from "./run.ts";
import { startToolRound } from "./tool-round.ts";
import type { GenerationCheckpoint, Next, Request, Runtime } from "./types.ts";

const DEFAULT_POLL_AFTER_MS = 5000;

/** Classify a terminal provider message in one commit that also clears the partial. */
export async function classify(
	runtime: Runtime,
	request: Request,
	message: AssistantMessage,
	context: Context,
): Promise<void> {
	// An abort mark or close: the abort invocation or the reopened run handles the committed state.
	runtime.signal.throwIfAborted();
	const conversationId = runtime.conversationId;
	const { attempt, compacted, model: ref, thinkingLevel, cutoff } = request;
	// Record the requested level, as nycode-agent-core's agent loop does.
	if (thinkingLevel !== undefined) message.thinkingLevel = thinkingLevel;
	if (message.stopReason === "deferred" && message.deferred !== undefined) {
		const handle = message.deferred;
		const pollAt = Math.max(
			runtime.now() + (handle.pollAfterMs ?? DEFAULT_POLL_AFTER_MS),
			request.pollAt === undefined ? Number.NEGATIVE_INFINITY : request.pollAt + 1,
		);
		await runtime.commit(async (tx): Promise<Next> => {
			(await tx.doc(LiveDoc, conversationId)).generation = { attempt, deferred: { pollAt } };
			const checkpoint = {
				phase: "poll",
				attempt,
				...(compacted === undefined ? {} : { compacted }),
				model: ref,
				...(thinkingLevel === undefined ? {} : { thinkingLevel }),
				cutoff,
				handle,
				pollAt,
			} as const;
			return { status: "sleeping", checkpoint, until: pollAt };
		}, context);
		return;
	}
	await runtime.hooks.each("afterResponse", (hook) => hook(message, runtime, context));
	const calls = message.content.filter((content): content is ToolCall => content.type === "toolCall");
	if (message.stopReason === "toolUse" && calls.length > 0) {
		return startToolRound(runtime, request, message, calls, context);
	}
	if (message.stopReason === "stop" || message.stopReason === "length" || message.stopReason === "toolUse") {
		return answer(runtime, message, context);
	}
	// The retry and compaction policies govern the next attempt, so they are read now rather than pinned at preparation.
	const settings = runtime.settings;
	const overflow = message.stopReason === "error" && isContextOverflow(message);
	const compaction =
		overflow && compacted === undefined
			? compactionPolicy(settings, ref, (await runtime.agent(context)).compaction)
			: undefined;
	if (compaction?.enabled === true) {
		const view = await runtime.context(conversationId, context, { at: cutoff });
		if (selectCut(view, compaction.keepRecentTokens) !== undefined) {
			const text = message.errorMessage ?? "Context overflow";
			await runtime.commit(async (tx): Promise<Next> => {
				const live = await tx.doc(LiveDoc, conversationId);
				await appendAssistant(tx, conversationId, message);
				delete live.generation;
				const child = await createCompaction(tx, conversationId, { reason: "overflow" }, runtime.taskId);
				const checkpoint = { phase: "prepare", attempt, compacted: child, overflow: text } as const;
				return { status: "waiting", checkpoint, on: [child], policy: "allSettled" };
			}, context);
			return;
		}
	}
	const policy = settings.retry;
	// An overflow is never retried: only a compaction can make the next request fit.
	const retry =
		message.stopReason === "error" &&
		!overflow &&
		isRetryableAssistantError(message) &&
		policy.enabled &&
		attempt <= policy.maxRetries;
	const until = retry ? runtime.now() + retryDelayMs(policy, attempt) : 0;
	await runtime.commit(async (tx): Promise<Next> => {
		// Read before the first table write; only a failure uses it.
		const failure = retry ? undefined : await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, conversationId);
		await appendAssistant(tx, conversationId, message);
		if (failure === undefined) {
			live.generation = { attempt, retry: { at: until, error: message.errorMessage ?? "" } };
			const checkpoint = {
				phase: "retry",
				attempt,
				...(compacted === undefined ? {} : { compacted }),
				until,
			} as const;
			return { status: "sleeping", checkpoint, until };
		}
		const text = message.errorMessage ?? `Model response ended with stop reason ${message.stopReason}`;
		await endFailedRun(tx, runtime, live, failure, { status: "unanswered", reason: "model_error", detail: text });
		return {
			status: "terminal",
			outcome: { status: "failed", error: { message: text, detail: { reason: "model_error" } } },
		};
	}, context);
}

/**
 * A final answer; the final boundary places queued items (spec §6). The first `onYield` result wins: a continuation
 * appends a user message and hands the run to a successor generation, but only when the inbox holds no user item and
 * no reset; tasks decide whether the answer stands, in `yield`. Otherwise the run's inputs settle `done`; with
 * `afterRun` hooks selected the run waits for the tasks they ask for, in `finish` and `drain`, before the final
 * boundary; without, selected user items start the next run now.
 */
async function answer(runtime: Runtime, message: AssistantMessage, context: Context): Promise<void> {
	let decided = false;
	let continuation: UserInput | undefined;
	const prepared: PreparedTask[] = [];
	await runtime.hooks.each("onYield", async (hook) => {
		if (decided) return;
		const decision = await hook(message, runtime, context);
		if (decision === undefined) return;
		decided = true;
		if (decision.kind === "tasks") prepareHookTasks(runtime, decision.tasks, prepared);
		else continuation = decision.continue;
	});
	const conversationId = runtime.conversationId;
	if (prepared.length > 0) {
		// The answer waits for its deciders: appended, no boundary, the inputs still open.
		await runtime.commit(async (tx): Promise<Next> => {
			const live = await tx.doc(LiveDoc, conversationId);
			const entry = await appendAssistant(tx, conversationId, message);
			const tasks = await createHookTasks(tx, runtime, prepared);
			delete live.generation;
			if (live.run?.taskId === runtime.taskId) live.run.yield = { answer: entry.id, tasks };
			const checkpoint = { phase: "yield", answer: entry.id, tasks } as const;
			return { status: "waiting", checkpoint, on: tasks, policy: "allSettled" };
		}, context);
		return;
	}
	const afterRun = await asksAfterRun(runtime, context);
	await runtime.commit(async (tx): Promise<Next> => {
		// Queue modes are read on the Session line, when the boundary is decided.
		const boundary = await prepareBoundary(tx, conversationId, runtime.settings);
		const live = await tx.doc(LiveDoc, conversationId);
		const entry = await appendAssistant(tx, conversationId, message);
		return concludeAnswer(tx, runtime, live, boundary, entry.id, continuation, afterRun);
	}, context);
}

/**
 * Settle an answer that stands, or take its continuation: shared by `answer()` and the `yield` phase. A continuation is
 * taken only when the inbox holds no user item and no reset (`takesContinuation()`).
 */
export async function concludeAnswer(
	tx: Tx,
	runtime: Runtime,
	live: Draft<LiveState>,
	boundary: Boundary,
	answer: EntryId,
	continuation: UserInput | undefined,
	afterRun: boolean,
): Promise<Next> {
	const conversationId = runtime.conversationId;
	const generation = installedGenerationTask(runtime.registry);
	const result: Next = { status: "terminal", outcome: { status: "completed", result: { entryId: answer } } };
	const continues = takesContinuation(continuation, boundary) ? continuation : undefined;
	if (continues === undefined && afterRun) {
		const held = holdRun(tx, live, runtime, { reason: "answer", answer, last: answer });
		if (held !== undefined) return held;
	}
	const { users, first } = await applyBoundary(tx, boundary, "final", runtime.now());
	if (continues !== undefined) {
		const user = { role: "user", content: continues, timestamp: runtime.now() } as const;
		await tx.appendEntry(UserEntry, conversationId, { model: [user] });
		// The continuation starts the run's turn count over: bounding `onYield` loops is the extension's job.
		if (live.run?.taskId === runtime.taskId) live.run.turns = 0;
		handOver(live, runtime.taskId, await createGeneration(tx, conversationId, generation));
		delete live.generation;
		return result;
	}
	endRun(tx, live, runtime.taskId, { status: "done", answer });
	if (users.length > 0) await startRun(tx, conversationId, live, generation, { inputs: users, first });
	return result;
}

/**
 * Commit B of a run that answered (spec §8.3): its after-run tasks are terminal, or there were none. Place what the
 * final boundary selects, end the run, and start the next one for selected user items.
 */
export async function endAnsweredRun(runtime: Runtime, answer: EntryId, context: Context): Promise<void> {
	const conversationId = runtime.conversationId;
	const generation = installedGenerationTask(runtime.registry);
	await runtime.commit(async (tx): Promise<Next> => {
		const boundary = await prepareBoundary(tx, conversationId, runtime.settings);
		const live = await tx.doc(LiveDoc, conversationId);
		const { users, first } = await applyBoundary(tx, boundary, "final", runtime.now());
		endRun(tx, live, runtime.taskId, { status: "done", answer });
		if (users.length > 0) await startRun(tx, conversationId, live, generation, { inputs: users, first });
		return { status: "terminal", outcome: { status: "completed", result: { entryId: answer } } };
	}, context);
}

/**
 * End a run that answered once its `finish` or `drain` phase was cut off `settings.restartLimit` times (spec §5.4):
 * the run answered, so it ends `completed`, without a failure and without the tasks it would still have waited for,
 * marked so the scheduler reports it `task_interrupted`. Queued items stay queued, as after a failed run.
 */
export async function endAnsweredCutOff(
	runtime: Runtime,
	task: { readonly restarts?: number; readonly state: { readonly checkpoint: GenerationCheckpoint } },
	answer: EntryId,
	context: Context,
): Promise<void> {
	const text = `The generation was interrupted ${cutOffCount(task)} in its ${task.state.checkpoint.phase} phase`;
	await runtime.commit(async (tx): Promise<Next> => {
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		endRun(tx, live, runtime.taskId, { status: "done", answer });
		const completed: Next = { status: "terminal", outcome: { status: "completed", result: { entryId: answer } } };
		return endedByCrashes(completed, text);
	}, context);
}

/**
 * Whether an answer's `onYield` continuation is taken (spec §8.3), decided from the inbox before the final boundary
 * places anything: only when it holds no user item, of which the boundary would select one, and no reset, which would
 * otherwise run first. A continuation starts the turn count over.
 */
function takesContinuation(continuation: UserInput | undefined, boundary: Boundary): continuation is UserInput {
	const items = boundary.inbox.items;
	return (
		continuation !== undefined &&
		!items.some((item) => item.mode === "steer" || item.mode === "followUp") &&
		!hasQueuedReset(items)
	);
}
