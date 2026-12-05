// How a generation ends a run that failed: no model, nothing to answer, a model error, an interruption.

import type { DeferredHandle } from "@nycode/ai";
import { retryDelayMs } from "@nycode/ai/utils/retry";
import type { Context } from "@nycode/chord/context";
import type { Draft } from "@nycode/chord/delta";
import type { Tx } from "../../../session-types.ts";
import { applyBoundary, type Boundary, prepareBoundary, withdrawQueuedInputs } from "../../documents/inbox.ts";
import { cutOffCount, endRun, LiveDoc, type LiveState, type RunEnd, salvageable } from "../../documents/live.ts";
import type { AfterFailedRun } from "../../settings.ts";
import type { ModelRef } from "../../types.ts";
import { convertPartial } from "../assistant-entries.ts";
import { installedGenerationTask, startRun } from "./run.ts";
import type { GenerationCheckpoint, Next, Runtime } from "./types.ts";

/** Settle the run's inputs `unanswered` with `model_error` and fail with `text`. */
export async function failModelError(runtime: Runtime, text: string, context: Context): Promise<void> {
	await runtime.commit(async (tx) => {
		const failure = await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		await endFailedRun(tx, runtime, live, failure, { status: "unanswered", reason: "model_error", detail: text });
		return {
			status: "terminal",
			outcome: { status: "failed", error: { message: text, detail: { reason: "model_error" } } },
		};
	}, context);
}

/**
 * The host stopped while this attempt's request or poll was in flight (`TaskRecord.restarts`): a failed attempt under
 * `settings.retry` (spec §8.3). The committed partial becomes an aborted entry; the next attempt follows the backoff, a
 * poll's by polling its deferred response again, or, with no retry left, the run ends `interrupted`.
 */
export async function interrupted(
	runtime: Runtime,
	checkpoint: Extract<GenerationCheckpoint, { phase: "request" | "poll" }>,
	context: Context,
): Promise<void> {
	const { attempt, compacted } = checkpoint;
	const policy = runtime.settings.retry;
	const retry = policy.enabled && attempt <= policy.maxRetries;
	const until = retry ? runtime.now() + retryDelayMs(policy, attempt) : 0;
	const polled = checkpoint.phase === "poll" ? checkpoint : undefined;
	const text =
		polled === undefined
			? `The host stopped while the model was answering, on attempt ${attempt}`
			: `The host stopped while the deferred answer was fetched, on attempt ${attempt}`;
	// A run that ends does not leave the provider's job running.
	if (!retry && polled !== undefined) await cancelDeferred(runtime, polled, context);
	await runtime.commit(async (tx): Promise<Next> => {
		// Read before the first table write; only a failure uses it.
		const failure = retry ? undefined : await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		await convertPartial(tx, live, runtime.conversationId);
		if (failure === undefined) {
			live.generation = { attempt, retry: { at: until, error: text } };
			const poll =
				polled === undefined
					? {}
					: {
							poll: {
								model: polled.model,
								...(polled.thinkingLevel === undefined ? {} : { thinkingLevel: polled.thinkingLevel }),
								cutoff: polled.cutoff,
								handle: polled.handle,
							},
						};
			const next = { phase: "retry", attempt, ...(compacted === undefined ? {} : { compacted }), until, ...poll };
			return { status: "sleeping", checkpoint: next as GenerationCheckpoint, until };
		}
		await endFailedRun(tx, runtime, live, failure, { status: "unanswered", reason: "interrupted", detail: text });
		return {
			status: "terminal",
			outcome: { status: "failed", error: { message: text, detail: { reason: "interrupted" } } },
		};
	}, context);
}

/**
 * End a run whose generation was cut off `settings.restartLimit` times in a row (spec §5.4). At the limit it still
 * keeps a committed partial as an aborted entry and cancels a deferred response it polled; past the limit that cleanup
 * may be what cut it off, so it ends without it.
 */
export async function endCutOff(
	runtime: Runtime,
	task: { readonly restarts?: number; readonly state: { readonly checkpoint: GenerationCheckpoint } },
	context: Context,
): Promise<void> {
	const checkpoint = task.state.checkpoint;
	const text = `The generation was interrupted ${cutOffCount(task)} in its ${checkpoint.phase} phase`;
	const salvage = salvageable(task, runtime);
	const polled = deferredOf(checkpoint);
	if (salvage && polled !== undefined) await cancelDeferred(runtime, polled, context);
	await runtime.commit(async (tx): Promise<Next> => {
		const failure = await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		if (salvage) await convertPartial(tx, live, runtime.conversationId);
		await endFailedRun(tx, runtime, live, failure, { status: "unanswered", reason: "restart_limit", detail: text });
		return {
			status: "terminal",
			outcome: { status: "failed", error: { message: text, detail: { reason: "restart_limit" } } },
		};
	}, context);
}

/** The deferred response a checkpoint polls, or will poll again after a retry's backoff. */
export function deferredOf(
	checkpoint: GenerationCheckpoint,
): { readonly model: ModelRef; readonly handle: DeferredHandle } | undefined {
	if (checkpoint.phase === "poll") return checkpoint;
	return checkpoint.phase === "retry" ? checkpoint.poll : undefined;
}

/** Cancel a deferred response no attempt will poll again; a failure is reported, never thrown. */
export async function cancelDeferred(
	runtime: Runtime,
	checkpoint: { readonly model: ModelRef; readonly handle: DeferredHandle },
	context: Context,
): Promise<void> {
	const model = runtime.models.getModel(checkpoint.model.provider, checkpoint.model.modelId);
	if (model === undefined) return;
	try {
		await runtime.models.cancelDeferred(model, checkpoint.handle, {
			signal: runtime.signal,
			telemetry: context.telemetry,
		});
	} catch (error) {
		runtime.report(error, { kind: "host", callback: "models" });
	}
}

/** Settle the run's inputs `unanswered` with `no_model` and fail. */
export async function failNoModel(runtime: Runtime, ref: ModelRef | undefined, context: Context): Promise<void> {
	const message =
		ref === undefined ? "No model is configured" : `Model ${ref.provider}/${ref.modelId} is not available`;
	await runtime.commit(async (tx) => {
		const failure = await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		await endFailedRun(tx, runtime, live, failure, {
			status: "unanswered",
			reason: "no_model",
			detail: message,
			settlement: { status: "unanswered", reason: "no_model" },
		});
		return { status: "terminal", outcome: { status: "failed", error: { message, detail: { reason: "no_model" } } } };
	}, context);
}

/** End the run without a request: its context has nothing the model would answer. */
export async function failNothingToAnswer(runtime: Runtime, context: Context): Promise<void> {
	const message = "The conversation has nothing to answer";
	await runtime.commit(async (tx) => {
		const failure = await prepareFailure(tx, runtime);
		const live = await tx.doc(LiveDoc, runtime.conversationId);
		await endFailedRun(tx, runtime, live, failure, { status: "unanswered", reason: "nothing_to_answer" });
		const error = { message, detail: { reason: "nothing_to_answer" } };
		return { status: "terminal", outcome: { status: "failed", error } };
	}, context);
}

/** What a failed run's end needs from the table, read before the commit's first table write. */
type Failure = { readonly policy: AfterFailedRun; readonly boundary?: Boundary };

export async function prepareFailure(tx: Tx, runtime: Runtime): Promise<Failure> {
	const settings = runtime.settings;
	const policy = settings.afterFailedRun;
	if (policy !== "continue") return { policy };
	return { policy, boundary: await prepareBoundary(tx, runtime.conversationId, settings) };
}

/**
 * End a failed run, settling its inputs with `settlement`, and do with the inputs queued behind it what
 * `settings.afterFailedRun` says (spec §6): keep them, start the next run with them, or withdraw them.
 */
export async function endFailedRun(
	tx: Tx,
	runtime: Runtime,
	live: Draft<LiveState>,
	failure: Failure,
	end: Extract<RunEnd, { status: "unanswered" }>,
): Promise<void> {
	const conversationId = runtime.conversationId;
	endRun(tx, live, runtime.taskId, end);
	if (failure.policy === "withdraw") await withdrawQueuedInputs(tx, conversationId, "run_failed");
	if (failure.boundary === undefined) return;
	const { users, first } = await applyBoundary(tx, failure.boundary, "final", runtime.now());
	if (users.length > 0) {
		await startRun(
			tx,
			conversationId,
			live,
			installedGenerationTask(runtime.registry),
			{ inputs: users, first },
			{ keepFailure: true },
		);
	}
}
