// A tool round of a generation: its tool tasks, the `afterTools` hooks, and the round's end.

import type { AssistantMessage, ToolCall } from "@nycode/ai";
import { getCurrentTools } from "@nycode/ai/utils/transcript";
import type { Context } from "@nycode/chord/context";
import { AssistantEntry, ResetEntry } from "../../../definitions/entries.ts";
import type { Tx } from "../../../session-types.ts";
import type { EntryId, TaskId } from "../../../types.ts";
import { addTools } from "../../documents/agent.ts";
import { applyBoundary, prepareBoundary } from "../../documents/inbox.ts";
import { endRun, LiveDoc, type ToolSlot } from "../../documents/live.ts";
import type { ToolTaskResult } from "../../tool-calls/task-types.ts";
import { ToolTask } from "../../tool-calls/tool.ts";
import type { ToolControl } from "../../types.ts";
import { appendAssistant } from "../assistant-entries.ts";
import { endFailedRun } from "./failures.ts";
import { asksAfterRun, createHookTasks, holdRun, type PreparedTask, prepareHookTasks } from "./hooks.ts";
import { createGeneration, handOver, installedGenerationTask, startRun } from "./run.ts";
import type { Next, Request, Runtime } from "./types.ts";

/** The calls `callIds` of the assistant entry, in the given order. */
export async function readCalls(
	runtime: Runtime,
	assistant: EntryId,
	callIds: readonly string[],
	context: Context,
): Promise<ToolCall[]> {
	const message = (await runtime.entry(AssistantEntry, assistant, context))?.model?.[0];
	const calls = message?.role === "assistant" ? message.content.filter((content) => content.type === "toolCall") : [];
	return callIds.flatMap((id) => calls.filter((call) => call.id === id).slice(0, 1));
}

/** A tool task for call `callId`, owned by the generation; `unoffered` for a call to a tool its request did not offer. */
export function createToolTask(
	tx: Tx,
	runtime: Runtime,
	assistant: EntryId,
	callId: string,
	unoffered: true | undefined,
): Promise<TaskId<ToolTaskResult>> {
	return tx.createTask(
		ToolTask,
		{ kind: "model", assistant, callId, ...(unoffered === undefined ? {} : { unoffered }) },
		{ ownership: { kind: "task", taskId: runtime.taskId } },
	);
}

/**
 * Append the tool-calling answer and start its tool round in one commit (spec §8.3). Every call gets a tool task owned by
 * the generation, in call order, only the first one now when the round is sequential; a call to a tool the request did
 * not offer is flagged, and its task settles `tool_unavailable`. The generation then waits for them in its `tools`
 * phase, keeping the run.
 */
export async function startToolRound(
	runtime: Runtime,
	request: Request,
	message: AssistantMessage,
	calls: readonly ToolCall[],
	context: Context,
): Promise<void> {
	const conversationId = runtime.conversationId;
	const messages =
		request.messages ?? (await runtime.context(conversationId, context, { at: request.cutoff })).messages;
	const offered = new Set(getCurrentTools(messages).map((tool) => tool.name));
	// Read as the round starts; a tool is resolved as its tool task resolves it.
	const tools = (await runtime.agent(context)).tools;
	const sequential =
		runtime.settings.toolExecution === "sequential" ||
		calls.some(
			(call) =>
				offered.has(call.name) && tools.find((tool) => tool.name === call.name)?.executionMode === "sequential",
		);
	await runtime.commit(async (tx): Promise<Next> => {
		const live = await tx.doc(LiveDoc, conversationId);
		const entry = await appendAssistant(tx, conversationId, message);
		const slots: ToolSlot[] = [];
		const tools: TaskId<ToolTaskResult>[] = [];
		const pending: string[] = [];
		for (const call of calls) {
			const unoffered = offered.has(call.name) ? {} : ({ unoffered: true } as const);
			if (sequential && tools.length > 0) {
				pending.push(call.id);
				slots.push({ callId: call.id, name: call.name, status: "pending", ...unoffered });
				continue;
			}
			const taskId = await createToolTask(tx, runtime, entry.id, call.id, unoffered.unoffered);
			tools.push(taskId);
			slots.push({ callId: call.id, name: call.name, taskId, status: "pending", ...unoffered });
		}
		delete live.generation;
		live.tools = slots;
		if (live.run?.taskId === runtime.taskId) {
			// A tool round is one turn of the run (`AgentState.maxTurns`).
			live.run.turns += 1;
			// A run its boundary started without placing anything, as a continue after an answer, begins here.
			live.run.first ??= entry.id;
		}
		const checkpoint = { phase: "tools", assistant: entry.id, tools, pending } as const;
		return { status: "waiting", checkpoint, on: tools, policy: "allSettled" };
	}, context);
}

/**
 * The round's tools are terminal: ask the `afterTools` hooks, and wait for the tasks they ask for in `afterTools`, or
 * end the round now.
 */
export async function finishToolRound(
	runtime: Runtime,
	assistant: EntryId,
	tools: TaskId<ToolTaskResult>[],
	context: Context,
): Promise<void> {
	const { results } = await roundSlots(runtime, context);
	const prepared: PreparedTask[] = [];
	await runtime.hooks.each("afterTools", async (hook) => {
		const asked = await hook(assistant, results, runtime, context);
		if (asked !== undefined) prepareHookTasks(runtime, asked.tasks, prepared);
	});
	if (prepared.length === 0) return endToolRound(runtime, assistant, tools, false, context);
	await runtime.commit(async (tx): Promise<Next> => {
		const tasks = await createHookTasks(tx, runtime, prepared);
		const checkpoint = { phase: "afterTools", assistant, tools, tasks } as const;
		return { status: "waiting", checkpoint, on: tasks, policy: "allSettled" };
	}, context);
}

/** The round's slots in call order, and the result entries they hold. */
async function roundSlots(
	runtime: Runtime,
	context: Context,
): Promise<{ readonly slots: readonly ToolSlot[]; readonly results: EntryId[] }> {
	const slots = (await runtime.snapshot(LiveDoc, runtime.conversationId, context))?.tools ?? [];
	return { slots, results: slots.flatMap((slot) => (slot.entry === undefined ? [] : [slot.entry])) };
}

/**
 * End a tool round: apply its controls, append a `handoff`'s reset, and then end the run at the final boundary
 * (`terminate`, asked by every call or by an `afterTools` task), end it like a failure at the conversation's turn limit
 * (`turn_limit`), end it at a queued reset, or hand it to the next generation at the `postTools` boundary, in the
 * handoff's new context when there is one (spec §8.5).
 */
export async function endToolRound(
	runtime: Runtime,
	assistant: EntryId,
	tools: readonly TaskId<ToolTaskResult>[],
	taskTerminates: boolean,
	context: Context,
): Promise<void> {
	const conversationId = runtime.conversationId;
	const controls = new Map<TaskId, ToolControl | undefined>();
	const outcomes = await runtime.outcomes(tools, context);
	for (const [index, id] of tools.entries()) {
		const outcome = outcomes[index];
		// Version 1 results have no kind; every result a generation's round reads is a model-issued call's.
		controls.set(
			id,
			outcome?.status === "completed" && outcome.result.kind !== "nested" ? outcome.result.control : undefined,
		);
	}
	const { slots, results } = await roundSlots(runtime, context);
	// In call order, the slots' order; a slot without a task (faulted or orphaned before it got one) has no control.
	const ordered = slots.map((slot) => (slot.taskId === undefined ? undefined : controls.get(slot.taskId)));
	// Every call of the round must ask to terminate, unless an `afterTools` task asked for it.
	const terminate = taskTerminates || (slots.length > 0 && ordered.every((control) => control?.terminate === true));
	const added = ordered.flatMap((control) => control?.addTools ?? []);
	// The last handoff in call order wins.
	const handoff = ordered.findLast((control) => control?.handoff !== undefined)?.handoff;
	// Read from the phase's agent, as every agent field; a `configure()` during the round applies at its end.
	const maxTurns = (await runtime.agent(context)).maxTurns;
	const afterRun = terminate && (await asksAfterRun(runtime, context));
	const generation = installedGenerationTask(runtime.registry);
	await runtime.commit(async (tx): Promise<Next> => {
		const boundary = await prepareBoundary(tx, conversationId, runtime.settings);
		if (added.length > 0) await addTools(tx, conversationId, added);
		const live = await tx.doc(LiveDoc, conversationId);
		const now = runtime.now();
		// The run's last entry so far: the newest result, or the assistant when no result has an entry.
		let last = results.reduce((newest, id) => (id > newest ? id : newest), assistant);
		if (handoff !== undefined) {
			// The handoff's reset precedes every queued item, so queued writes and selected steers land in its context.
			const message = { role: "user", content: handoff, timestamp: now } as const;
			const entry = await tx.appendEntry(ResetEntry, conversationId, { head: "self", model: [message] });
			boundary.head = entry.id;
			last = entry.id;
		}
		const turns = live.run?.taskId === runtime.taskId ? live.run.turns : 0;
		const held = afterRun ? holdRun(tx, live, runtime, { reason: "terminate", answer: assistant, last }) : undefined;
		if (held !== undefined) return held;
		if (terminate) {
			const { users, first } = await applyBoundary(tx, boundary, "final", now);
			endRun(tx, live, runtime.taskId, { status: "done", answer: assistant });
			if (users.length > 0) await startRun(tx, conversationId, live, generation, { inputs: users, first });
		} else if (maxTurns !== undefined && turns >= maxTurns) {
			// The turn limit ends the run like a failure: `afterFailedRun` decides the queued items, and a continue resumes
			// it on the round's results. The table was read for the boundary already, before any write.
			const policy = runtime.settings.afterFailedRun;
			const failure = { policy, ...(policy === "continue" ? { boundary } : {}) };
			await endFailedRun(tx, runtime, live, failure, {
				status: "unanswered",
				reason: "turn_limit",
				detail: turns === 1 ? "1 turn" : `${turns} turns`,
			});
		} else {
			const { users, first, reset } = await applyBoundary(tx, boundary, "postTools", now);
			if (reset) {
				// The queued reset cut the run's context before an answer.
				endRun(tx, live, runtime.taskId, { status: "unanswered", reason: "reset" });
				if (users.length > 0) {
					await startRun(tx, conversationId, live, generation, { inputs: users, first }, { keepFailure: true });
				}
			} else {
				delete live.tools;
				delete live.nestedTools;
				if (live.run?.taskId === runtime.taskId) live.run.inputs.push(...users);
				handOver(live, runtime.taskId, await createGeneration(tx, conversationId, generation));
			}
		}
		return { status: "terminal", outcome: { status: "completed", result: { entryId: assistant } } };
	}, context);
}
