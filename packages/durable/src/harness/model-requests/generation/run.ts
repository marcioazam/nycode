// Starting a run and handing it between generations.

import type { Draft } from "@nycode/chord/delta";
import type { TaskCreationOptions } from "../../../session/transaction.ts";
import type { Tx } from "../../../session-types.ts";
import type { ConversationId, EntryId, SubmissionId, Task, TaskId } from "../../../types.ts";
import type { LiveState } from "../../documents/live.ts";
import type { RegistrySnapshot } from "../../extensions/types.ts";
import type { GenerationHooks } from "../hooks.ts";
import {
	GENERATION_TASK_NAME,
	type GenerationCheckpoint,
	type GenerationInput,
	type GenerationResult,
} from "./types.ts";

/** The executable generation definition `startRun()` creates successors with. */
export type GenerationTaskToken = Task<GenerationInput, GenerationCheckpoint, GenerationResult, GenerationHooks>;

/** The installed built-in generation task; the registry erases types, and built-ins cannot be replaced. */
export function installedGenerationTask(registry: RegistrySnapshot): GenerationTaskToken {
	const task = registry.task(GENERATION_TASK_NAME);
	if (task === undefined) throw new Error(`Task ${GENERATION_TASK_NAME} is not installed`);
	return task as GenerationTaskToken;
}

/**
 * Start a run for `inputs`, placed input submissions, whose first entry is `first` (`LiveRun.first`): a new generation
 * takes `nycode.live.run`. Removes `runFailure`, unless `keepFailure`: a run started in the commit that ended the failed one
 * keeps its failure.
 */
export async function startRun(
	tx: Tx,
	conversationId: ConversationId,
	live: Draft<LiveState>,
	generation: GenerationTaskToken,
	run: { readonly inputs: SubmissionId[]; readonly first: EntryId | undefined },
	options?: { readonly keepFailure?: boolean },
): Promise<void> {
	const { inputs, first } = run;
	const taskId = await createGeneration(tx, conversationId, generation, { submissionIds: inputs });
	live.run = { taskId, inputs, turns: 0, ...(first === undefined ? {} : { first }) };
	if (options?.keepFailure !== true) delete live.runFailure;
}

/** A generation owned by its conversation. */
export function createGeneration(
	tx: Tx,
	conversationId: ConversationId,
	generation: GenerationTaskToken,
	telemetry: Pick<TaskCreationOptions, "submissionIds"> = {},
): Promise<TaskId<GenerationResult>> {
	return tx.createTask(generation, {}, { ownership: { kind: "conversation" }, conversationId, ...telemetry });
}

/** Hand run control from `from` to `to`; the run's inputs move with it. */
export function handOver(live: Draft<LiveState>, from: TaskId, to: TaskId): void {
	if (live.run?.taskId === from) live.run.taskId = to;
}
