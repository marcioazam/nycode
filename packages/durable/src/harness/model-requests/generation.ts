import type { Message, SimpleStreamOptions } from "@nycode/ai";
import { SystemEntry } from "../../definitions/entries.ts";
import { defineTask } from "../../definitions/tasks.ts";
import type { ExecutionEnv } from "../../env/index.ts";
import type { TaskOutcome } from "../../types.ts";
import { sectionExtension } from "../documents/agent.ts";
import { prepareBoundary } from "../documents/inbox.ts";
import { cutOffTooOften, endRun, LiveDoc, PROGRESS_COMMIT } from "../documents/live.ts";
import { ensureProviderSessionId } from "../documents/provider.ts";
import type { PromptInput } from "../extensions/types.ts";
import type { CompactionPolicy, CompactionResult } from "../settings.ts";
import { appendToolResult, harnessError } from "../tool-calls/results.ts";
import type { ContextView } from "../types.ts";
import { optionalExtension } from "../util.ts";
import { convertPartial } from "./assistant-entries.ts";
import { compactionPolicy, createCompaction, estimateContext, selectCut } from "./compaction.ts";
import { classify, concludeAnswer, endAnsweredCutOff, endAnsweredRun } from "./generation/answer.ts";
import {
	cancelDeferred,
	deferredOf,
	endCutOff,
	failModelError,
	failNoModel,
	failNothingToAnswer,
	interrupted,
} from "./generation/failures.ts";
import {
	afterToolsDecision,
	asksAfterRun,
	createHookTasks,
	type PreparedTask,
	prepareHookTasks,
	yieldContinuation,
} from "./generation/hooks.ts";
import { providerPayload, streamResponse } from "./generation/stream.ts";
import { createToolTask, endToolRound, finishToolRound, readCalls } from "./generation/tool-round.ts";
import {
	GENERATION_TASK_NAME,
	type GenerationCheckpoint,
	type GenerationInput,
	type GenerationResult,
	type Next,
} from "./generation/types.ts";
import type { GenerationHooks } from "./hooks.ts";
import { planSystemEntries, renderSections, replaySections } from "./prompt.ts";

/**
 * Built-in generation task: prepares the positional system prompt and tool loadout, requests or polls the model,
 * retries, and classifies the response. The run's inputs live in `nycode.live.run`.
 */
export const GenerationTask = defineTask<GenerationInput, GenerationCheckpoint, GenerationResult, GenerationHooks>({
	name: GENERATION_TASK_NAME,
	version: 3,
	initial: () => ({ phase: "prepare", attempt: 1 }),
	// Version 2 leaves calls to tools not offered in a sequential round's `pending`, flagged `unoffered` in their slots.
	// A version 1 Harness would start their tool tasks unflagged, resolving the name, so it leaves version 2 blocked
	// instead. Version 3 adds the `afterTools` and `yield` phases. Older checkpoints are kept as they are.
	migrate: (input, checkpoint) => ({
		input: input as GenerationInput,
		checkpoint: checkpoint as GenerationCheckpoint,
	}),
	phases: {
		/**
		 * Render the system prompt and tool loadout and append the positional `nycode.system` entries they need, then move to
		 * `request`. The agent and settings resolved here are fixed for this request. Only the Harness writes model
		 * context to a busy conversation, so the context read here is still current at the commit; display-only entries
		 * may land meanwhile.
		 */
		prepare: async (task, runtime, context) => {
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			const { conversationId } = runtime;
			const agent = await runtime.agent(context);
			const settings = runtime.settings;
			const { model, thinkingLevel } = agent;
			const resolved = model === undefined ? undefined : runtime.models.getModel(model.provider, model.modelId);
			if (model === undefined || resolved === undefined) return failNoModel(runtime, model, context);
			const { attempt, compacted, overflow, threshold: blocked } = task.state.checkpoint;
			if (compacted !== undefined && overflow !== undefined) {
				const [outcome] = await runtime.outcomes([compacted], context);
				if (outcome?.status !== "completed" || outcome.result.entryId === undefined) {
					return failModelError(runtime, overflow, context);
				}
			}
			// A threshold compaction that found nothing to compact or was declined leaves a request that may still fit. One
			// that failed left a context it judged too large: sending it would at best leave no room for the answer.
			if (compacted !== undefined && blocked === true) {
				const [outcome] = await runtime.outcomes([compacted], context);
				if (outcome !== undefined && outcome.status !== "completed") {
					return failModelError(runtime, compactionFailure(outcome), context);
				}
			}
			const view = await runtime.context(conversationId, context);
			// The model owes an answer only to a context ending in a user message or tool results; system messages say
			// nothing it answers. Otherwise, as for a continue after an answer or in an empty conversation, end the run
			// before any request.
			const last = view.messages.findLast((message) => message.role !== "system");
			if (last?.role !== "user" && last?.role !== "toolResult") return failNothingToAnswer(runtime, context);
			const shown = replaySections(view.messages);
			let env: ExecutionEnv | undefined;
			try {
				env = await runtime.env(context);
			} catch (error) {
				if (context.abortSignal?.aborted) throw error;
				runtime.report(error, { kind: "host", callback: "env" });
			}
			const input: PromptInput = { conversationId, agent, env, shown: Object.fromEntries(shown), read: runtime };
			const desired = await renderSections(
				agent.sections,
				input,
				shown,
				(error, section) =>
					runtime.report(error, {
						kind: "extension",
						...optionalExtension(sectionExtension(agent, section.key)),
					}),
				context,
			);
			const entries = planSystemEntries(view, desired, agent.tools, runtime.now());
			const threshold =
				compacted === undefined
					? thresholdCompaction(
							view,
							entries,
							resolved.contextWindow,
							compactionPolicy(settings, model, agent.compaction),
						)
					: undefined;
			if (threshold === "blocking") {
				// Compact first and prepare again; the transcript is unchanged until the compaction appends.
				await runtime.commit(async (tx): Promise<Next> => {
					const child = await createCompaction(tx, conversationId, { reason: "threshold" }, runtime.taskId);
					const checkpoint = { phase: "prepare", attempt, compacted: child, threshold: true } as const;
					return { status: "waiting", checkpoint, on: [child], policy: "allSettled" };
				}, context);
				return;
			}
			await runtime.commit(async (tx) => {
				// The context ends in a message the model answers, so the conversation has an entry.
				let cutoff = (await tx.latestEntryId(conversationId))!;
				for (const entry of entries) cutoff = (await tx.appendEntry(SystemEntry, conversationId, entry)).id;
				// Checked in this commit, so a compaction admitted during preparation counts.
				if (threshold === "background" && (await tx.doc(LiveDoc, conversationId)).compactions === undefined) {
					await createCompaction(tx, conversationId, { reason: "threshold" });
				}
				const request = {
					attempt,
					...(compacted === undefined ? {} : { compacted }),
					model,
					thinkingLevel,
					streamOptions: settings.stream,
					cutoff,
				};
				return { status: "running", checkpoint: { phase: "request", ...request } };
			}, context);
		},
		request: async (task, runtime, context) => {
			// Charging the attempt may itself be what keeps failing, such as converting a huge partial: the limit ends it.
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			// The host stopped while this request was in flight: a failed attempt, not a resend (spec §8.3).
			if (task.restarts !== undefined) return interrupted(runtime, task.state.checkpoint, context);
			const { attempt, compacted, model: ref, thinkingLevel, streamOptions, cutoff } = task.state.checkpoint;
			const conversationId = runtime.conversationId;
			// The attempt shown is presentation, stored like progress (`PROGRESS_COMMIT`); converting a partial left by an
			// interrupted attempt appends an entry, which makes the commit immediate.
			await runtime.commit(
				async (tx) => {
					const live = await tx.doc(LiveDoc, conversationId);
					await convertPartial(tx, live, conversationId);
					live.generation = { attempt };
					return undefined;
				},
				context,
				PROGRESS_COMMIT,
			);
			const model = runtime.models.getModel(ref.provider, ref.modelId);
			if (model === undefined) return failNoModel(runtime, ref, context);
			const view = await runtime.context(conversationId, context, { at: cutoff });
			let messages = view.messages;
			await runtime.hooks.each("beforeRequest", async (hook) => {
				const replaced = await hook({ messages }, runtime, context);
				if (replaced !== undefined) messages = replaced.messages;
			});
			const options: SimpleStreamOptions = {
				...streamOptions,
				signal: runtime.signal,
				telemetry: context.telemetry,
				sessionId: await ensureProviderSessionId(runtime, context),
				...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }),
				onPayload: (payload) => providerPayload(runtime, model, payload, context),
			};
			const message = await streamResponse(runtime, model, messages, options, attempt, context);
			const request = { attempt, compacted, model: ref, thinkingLevel, cutoff, messages: view.messages };
			await classify(runtime, request, message, context);
		},
		/** After the backoff's sleep; a run before `until` (an early wake, or a record of an earlier version) sleeps again. */
		retry: async (task, runtime, context) => {
			const { attempt, compacted, until, poll } = task.state.checkpoint;
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			if (until > runtime.now()) return runtime.sleepUntil(until, task.state.checkpoint, context);
			await runtime.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, runtime.conversationId);
				const kept = compacted === undefined ? {} : { compacted };
				// A poll the host died during polls its response again, as the next attempt.
				if (poll !== undefined) {
					const pollAt = runtime.now();
					live.generation = { attempt: attempt + 1, deferred: { pollAt } };
					return {
						status: "running",
						checkpoint: { phase: "poll", attempt: attempt + 1, ...kept, ...poll, pollAt },
					};
				}
				live.generation = { attempt: attempt + 1 };
				return { status: "running", checkpoint: { phase: "prepare", attempt: attempt + 1, ...kept } };
			}, context);
		},
		/** After the sleep until `pollAt`; a run before it (an early wake, or a record of an earlier version) sleeps again. */
		poll: async (task, runtime, context) => {
			const { attempt, compacted, model: ref, thinkingLevel, cutoff, handle, pollAt } = task.state.checkpoint;
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			// The host stopped while the poll's fetch was in flight: a failed attempt, as for a request. Checked before the
			// time, which may have moved backwards on a replacement host; a sleeping poll is never cut off.
			if (task.restarts !== undefined) return interrupted(runtime, task.state.checkpoint, context);
			if (pollAt > runtime.now()) return runtime.sleepUntil(pollAt, task.state.checkpoint, context);
			const model = runtime.models.getModel(ref.provider, ref.modelId);
			if (model === undefined) return failNoModel(runtime, ref, context);
			const message = await runtime.models.fetchDeferred(model, handle, {
				signal: runtime.signal,
				telemetry: context.telemetry,
			});
			const request = { attempt, compacted, model: ref, thinkingLevel, cutoff, pollAt };
			await classify(runtime, request, message, context);
		},
		tools: async (task, runtime, context) => {
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			const { assistant, tools, pending } = task.state.checkpoint;
			const [next, ...rest] = pending;
			if (next === undefined) return finishToolRound(runtime, assistant, tools, context);
			// Sequential round: start the next call and wait for it.
			await runtime.commit(async (tx): Promise<Next> => {
				const live = await tx.doc(LiveDoc, runtime.conversationId);
				const slot = live.tools?.find((slot) => slot.callId === next && slot.taskId === undefined);
				const taskId = await createToolTask(tx, runtime, assistant, next, slot?.unoffered);
				if (slot !== undefined) slot.taskId = taskId;
				const checkpoint: GenerationCheckpoint = {
					phase: "tools",
					assistant,
					tools: [...tools, taskId],
					pending: rest,
				};
				return { status: "waiting", checkpoint, on: [taskId], policy: "allSettled" };
			}, context);
		},
		/**
		 * Ask the `afterRun` hooks for tasks and create them, as the generation's children, in the commit that moves to
		 * `drain`; without any, end the run now.
		 */
		finish: async (task, runtime, context) => {
			const { run } = task.state.checkpoint;
			if (cutOffTooOften(task, runtime)) return endAnsweredCutOff(runtime, task, run.answer, context);
			const prepared: PreparedTask[] = [];
			await runtime.hooks.each("afterRun", async (hook) => {
				const asked = await hook(run, runtime, context);
				if (asked !== undefined) prepareHookTasks(runtime, asked.tasks, prepared);
			});
			if (prepared.length === 0) return endAnsweredRun(runtime, run.answer, context);
			await runtime.commit(async (tx): Promise<Next> => {
				const tasks = await createHookTasks(tx, runtime, prepared);
				const live = await tx.doc(LiveDoc, runtime.conversationId);
				if (live.run?.taskId === runtime.taskId && live.run.afterRun !== undefined) live.run.afterRun.tasks = tasks;
				const checkpoint = { phase: "drain", answer: run.answer, tasks } as const;
				return { status: "waiting", checkpoint, on: tasks, policy: "allSettled" };
			}, context);
		},
		/** The after-run tasks are terminal, whatever their outcomes: end the run. */
		drain: async (task, runtime, context) => {
			const { answer } = task.state.checkpoint;
			if (cutOffTooOften(task, runtime)) return endAnsweredCutOff(runtime, task, answer, context);
			return endAnsweredRun(runtime, answer, context);
		},
		/** The `afterTools` tasks are terminal: end the round, the run too when one asked to terminate. */
		afterTools: async (task, runtime, context) => {
			if (cutOffTooOften(task, runtime)) return endCutOff(runtime, task, context);
			const { assistant, tools, tasks } = task.state.checkpoint;
			let terminate = false;
			const outcomes = await runtime.outcomes(tasks, context);
			for (const [index, taskId] of tasks.entries()) {
				const outcome = outcomes[index];
				if (outcome?.status !== "completed") continue;
				const decision = afterToolsDecision(outcome.result);
				if (decision?.terminate === true) terminate = true;
				if (decision !== undefined) continue;
				// Reported against the extension that installed the task, as a rule the one whose hook asked for it.
				const kind = (await runtime.getTask(taskId, context))?.kind;
				const extension = runtime.registry
					.installed()
					.findLast((installed) => installed.tasks?.some((each) => each.definition.name === kind) === true)?.name;
				const error = new Error(`afterTools task ${taskId} (${kind}) completed with no AfterToolsDecision`);
				runtime.report(error, { kind: "extension", ...optionalExtension(extension) });
			}
			return endToolRound(runtime, assistant, tools, terminate, context);
		},
		/**
		 * The `onYield` tasks are terminal: the first in creation order that completed with a continuation continues the
		 * run, as a hook's `continue` does; otherwise the answer stands and the run ends with it.
		 */
		yield: async (task, runtime, context) => {
			const { answer, tasks } = task.state.checkpoint;
			// The run answered: the limit ends it with the answer.
			if (cutOffTooOften(task, runtime)) return endAnsweredCutOff(runtime, task, answer, context);
			const outcomes = await runtime.outcomes(tasks, context);
			const continuation = outcomes.map(yieldContinuation).find((input) => input !== undefined);
			const afterRun = await asksAfterRun(runtime, context);
			await runtime.commit(async (tx): Promise<Next> => {
				const boundary = await prepareBoundary(tx, runtime.conversationId, runtime.settings);
				const live = await tx.doc(LiveDoc, runtime.conversationId);
				if (live.run?.taskId === runtime.taskId) delete live.run.yield;
				return concludeAnswer(tx, runtime, live, boundary, answer, continuation, afterRun);
			}, context);
		},
	},
	abort: async (task, runtime, context) => {
		const checkpoint = task.state.checkpoint;
		const polled = deferredOf(checkpoint);
		if (polled !== undefined) await cancelDeferred(runtime, polled, context);
		const conversationId = runtime.conversationId;
		// Runs after the round's tool tasks are terminal; calls never started get `aborted` results (spec §8.5), unoffered
		// ones `tool_unavailable`.
		const unstarted =
			checkpoint.phase === "tools"
				? await readCalls(runtime, checkpoint.assistant, checkpoint.pending, context)
				: [];
		await runtime.commit(async (tx) => {
			const live = await tx.doc(LiveDoc, conversationId);
			await convertPartial(tx, live, conversationId);
			for (const call of unstarted) {
				// A call its request did not offer could not have run either way.
				const unoffered = live.tools?.find((slot) => slot.callId === call.id)?.unoffered === true;
				const result = unoffered
					? harnessError("tool_unavailable", `Tool ${call.name} is not available`)
					: harnessError("aborted", `Tool ${call.name} was aborted`);
				await appendToolResult(tx, conversationId, call, result, { timestamp: runtime.now() });
			}
			// In `finish` and `drain` the run answered already: it ends without a failure, its inputs stay `done`. In
			// `yield` it answered too, and its inputs settle `done` with that answer.
			endRun(
				tx,
				live,
				runtime.taskId,
				checkpoint.phase === "yield"
					? { status: "done", answer: checkpoint.answer }
					: { status: "unanswered", reason: "aborted" },
			);
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context);
	},
});

/**
 * Which threshold compaction preparation starts before its request (spec §8.3): `blocking` above
 * `contextWindow - reserveTokens`, `background` above the background threshold, and only when range selection finds a
 * cut. The caller starts a background one only while no compaction is listed.
 */
function thresholdCompaction(
	view: ContextView,
	planned: readonly { readonly model?: readonly Message[] }[],
	contextWindow: number,
	policy: CompactionPolicy,
): "blocking" | "background" | undefined {
	if (!policy.enabled || contextWindow <= 0) return undefined;
	const tokens = estimateContext(
		view,
		planned.flatMap((entry) => entry.model ?? []),
	);
	const blocking = contextWindow - policy.reserveTokens;
	const background = blocking - policy.backgroundTokens;
	const over =
		tokens > blocking ? "blocking" : policy.backgroundTokens > 0 && tokens > background ? "background" : undefined;
	if (over === undefined || selectCut(view, policy.keepRecentTokens) === undefined) return undefined;
	return over;
}

/** Error text for a generation whose blocking compaction ended without completing. */
function compactionFailure(outcome: Exclude<TaskOutcome<CompactionResult>, { status: "completed" }>): string {
	switch (outcome.status) {
		case "failed":
		case "faulted":
			return `Compaction failed: ${outcome.error.message}`;
		case "orphaned":
			return `Compaction failed: ${outcome.reason}`;
		case "aborted":
			return "Compaction was aborted";
	}
}
