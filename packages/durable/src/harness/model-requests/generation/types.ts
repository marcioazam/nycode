// Types of the generation task and of its phases' helpers.

import type { DeferredHandle, Message, ModelThinkingLevel } from "@nycode/ai";
import type { EntryId, NextTaskState, TaskId, TaskRuntime } from "../../../types.ts";
import type { CompactionResult, ConversationStreamOptions } from "../../settings.ts";
import type { ToolTaskResult } from "../../tool-calls/task-types.ts";
import type { ModelRef } from "../../types.ts";
import type { GenerationHooks, RunSummary } from "../hooks.ts";

export const GENERATION_TASK_NAME = "nycode.generation";

export type GenerationInput = Record<string, never>;

export type GenerationCheckpoint =
	| {
			phase: "prepare";
			attempt: number;
			/** The blocking compaction this generation waited for; it starts no other compaction (spec §8.3). */
			compacted?: TaskId<CompactionResult>;
			/** Error text of the overflow that started `compacted`; checked once when `prepare` resumes. */
			overflow?: string;
			/** Set when the blocking threshold started `compacted`; its outcome is checked once when `prepare` resumes. */
			threshold?: true;
	  }
	| {
			phase: "request";
			attempt: number;
			compacted?: TaskId<CompactionResult>;
			model: ModelRef;
			thinkingLevel: ModelThinkingLevel;
			/** The settings' request options when preparation committed; a resend after recovery uses them unchanged. */
			streamOptions: ConversationStreamOptions;
			/** Newest entry included in the request. */
			cutoff: EntryId;
	  }
	| {
			phase: "retry";
			attempt: number;
			compacted?: TaskId<CompactionResult>;
			until: number;
			/**
			 * The deferred response a poll was fetching when the host died: the next attempt polls it again instead of
			 * sending another request, so the provider's job is neither lost nor paid twice. Absent otherwise.
			 */
			poll?: { model: ModelRef; thinkingLevel?: ModelThinkingLevel; cutoff: EntryId; handle: DeferredHandle };
	  }
	| {
			phase: "poll";
			attempt: number;
			compacted?: TaskId<CompactionResult>;
			model: ModelRef;
			/** Absent in checkpoints of earlier versions. */
			thinkingLevel?: ModelThinkingLevel;
			cutoff: EntryId;
			handle: DeferredHandle;
			pollAt: number;
	  }
	| {
			/** Waiting on the round's tool tasks, which the generation owns (spec §8.5). */
			phase: "tools";
			/** The tool-calling answer. */
			assistant: EntryId;
			/** Tool tasks created so far, in call order; grows by one per started call of a sequential round. */
			tools: TaskId<ToolTaskResult>[];
			/** Calls of a sequential round not started yet, in call order. */
			pending: string[];
	  }
	| {
			/**
			 * The run answered: its answer is committed and its inputs settled, and it keeps `nycode.live.run` while `afterRun`
			 * hooks are asked for tasks (spec §8.3). A crash here asks them again: nothing was created yet.
			 */
			phase: "finish";
			run: RunSummary;
	  }
	| {
			/** Waiting on the tasks `afterRun` hooks asked for, which the generation owns; then the run ends. */
			phase: "drain";
			answer: EntryId;
			tasks: TaskId[];
	  }
	| {
			/**
			 * The round is complete and waits on the tasks `afterTools` hooks asked for, which the generation owns; then it
			 * ends as the `tools` phase ends it (spec suspendable §6). A crash before they exist asks the hooks again.
			 */
			phase: "afterTools";
			assistant: EntryId;
			tools: TaskId<ToolTaskResult>[];
			tasks: TaskId[];
	  }
	| {
			/**
			 * The answer is appended, and the run's inputs stay open while the tasks an `onYield` hook asked for, which the
			 * generation owns, decide whether it stands (`LiveRun.yield`).
			 */
			phase: "yield";
			answer: EntryId;
			tasks: TaskId[];
	  };

export type GenerationResult = { entryId: EntryId };

export type Runtime = TaskRuntime<GenerationInput, GenerationCheckpoint, GenerationResult, GenerationHooks>;
export type Next = NextTaskState<GenerationCheckpoint, GenerationResult>;

/** What classification needs from the request that produced a message. */
export type Request = {
	readonly attempt: number;
	readonly compacted: TaskId<CompactionResult> | undefined;
	readonly model: ModelRef;
	readonly thinkingLevel: ModelThinkingLevel | undefined;
	readonly cutoff: EntryId;
	/** Committed model context through `cutoff`, when the phase already derived it. */
	readonly messages?: readonly Message[];
	/** Set when the message came from polling, so a still deferred result polls strictly later. */
	readonly pollAt?: number;
};
