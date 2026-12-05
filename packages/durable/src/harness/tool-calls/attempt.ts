// The running attempt of a tool call: its api, progress, output and nested-call bookkeeping, and the start of `execute()`.

import { awaitWithContext, type Context } from "@nycode/chord/context";
import { overlap } from "@nycode/chord/delta";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import {
	OutputBuffer,
	type OutputLimits,
	PROGRESS_BYTES_PER_SECOND,
	Progress,
	type ProgressClock,
} from "@nycode/chord/output";
import type { ExecutionEnv } from "../../env/index.ts";
import { utf8ByteLength } from "../../truncate.ts";
import type { JsonObject, Task, TaskId, TaskOptions, WakeReason } from "../../types.ts";
import { LiveDoc, PROGRESS_COMMIT, toolSlot } from "../documents/live.ts";
import { assignJson } from "../model-requests/assign-json.ts";
import type { ToolHookCall } from "../model-requests/hooks.ts";
import type {
	NestedToolCall,
	NestedToolExecutionResult,
	ToolDiagnostic,
	ToolExecutionApi,
	ToolRegistration,
} from "../types.ts";
import { BASE_PARKS, type ParkCarrier } from "./parks.ts";
import { fallbackResult, outputLimits } from "./results.ts";
import {
	MADE_NESTED_CALLS,
	NestedCallDoc,
	type Runtime,
	type ToolTaskInput,
	type ToolTaskResult,
} from "./task-types.ts";

/** What a running tool reported through its api: output, the last details, and diagnostics. */
export type Reported = {
	readonly output: OutputBuffer;
	readonly limits: OutputLimits;
	readonly diagnostics: ToolDiagnostic[];
	details: JsonValue | undefined;
};

/**
 * Creates the task of a nested call. `ToolTask` is what it creates, and the modules that build a run cannot import
 * `ToolTask` (it imports them), so the task module passes this in.
 */
type StartNestedCall = (
	runtime: Runtime,
	parentCallId: string,
	name: string,
	args: JsonObject,
	options: { readonly key: string; readonly progress: boolean | undefined; readonly abandonOnRestart: boolean },
	context: Context,
) => Promise<TaskId<ToolTaskResult>>;

/**
 * What a run of a tool's code starts from: after a park, why it woke and what the call last parked with (`undefined`
 * and absent mean the same to every reader), and how it starts nested calls.
 */
export type AttemptStart = {
	readonly wake?: WakeReason | undefined;
	readonly checkpoint?: JsonValue | undefined;
	readonly startNested: StartNestedCall;
};

/** One run of a tool's code (`execute()` or `cancel`): its api, what it reported, and its progress commits. */
export type Attempt = {
	readonly api: ToolExecutionApi & ParkCarrier;
	readonly reported: Reported;
	readonly progress: Progress;
	/** Built for this run with `HarnessOptions.env`, so a rerun after recovery gets the conversation's at that time. */
	env: ExecutionEnv | undefined;
	/** Set once the code returned: the api then throws, and no nested call is admitted. */
	ended: boolean;
	/** End the attempt: let admitted nested calls commit, end the output, and stop progress; returns its waiters. */
	end(): Promise<PromiseWithResolvers<void>[]>;
};

/**
 * Start a run of the tool's code. A woken run adds to the details and diagnostics earlier runs left in the slot (spec
 * suspendable §4.2), so it starts from them; a nested call without progress keeps none there.
 */
export async function startAttempt(
	runtime: Runtime,
	input: ToolTaskInput,
	call: ToolHookCall,
	tool: ToolRegistration,
	resumed: AttemptStart,
	context: Context,
): Promise<Attempt> {
	const limits = outputLimits(tool);
	const streams = input.kind === "model" || input.progress !== false;
	const live =
		resumed.wake !== undefined && streams
			? await runtime.snapshot(LiveDoc, runtime.conversationId, context)
			: undefined;
	const kept = live === undefined ? undefined : toolSlot(live, runtime.taskId);
	const reported: Reported = {
		output: new OutputBuffer(limits),
		limits,
		diagnostics: [...(kept?.diagnostics ?? [])],
		details: kept?.details,
	};
	const progress = publishProgress(runtime, reported, streams, context);
	/** Nested call admissions this attempt started; its end waits for them, so settlement sees every nested call. */
	const admissions: Promise<unknown>[] = [];
	// A caller that can rerun reattaches to its nested calls and child tasks after a restart; any other caller never
	// resumes, so they are abandoned (`TaskOptions.abandonOnRestart`).
	const resumes = tool.replay === "safe";
	/** Default keys: the order of this attempt's calls, so a rerun that calls in the same order reattaches. */
	let sequence = 0;
	/** This attempt's commit of the `MADE_NESTED_CALLS` memo. */
	let madeNestedMemo: Promise<unknown> | undefined;
	const assertLive = (): void => {
		if (attempt.ended) throw new Error(`Tool call ${call.id} has settled`);
	};
	/** The next position, for a nested call made without a key; after a wake a position may mean another call. */
	const defaultKey = (): string => {
		if (resumed.wake !== undefined) throw new Error(`Tool call ${call.id} needs explicit keys after a wake`);
		return String(++sequence);
	};
	const api: ToolExecutionApi & ParkCarrier = {
		[BASE_PARKS]: new Set(),
		taskId: runtime.taskId,
		conversationId: runtime.conversationId,
		callId: call.id,
		wake: resumed.wake,
		checkpoint: resumed.checkpoint,
		registry: runtime.registry,
		agent: runtime.agent,
		get models() {
			return runtime.models;
		},
		get env() {
			return attempt.env;
		},
		now: () => runtime.now(),
		output: (chunk, skipped) => {
			assertLive();
			if (reported.output.push(chunk, skipped)) progress.mark();
		},
		outputWindow:
			limits.retain === "tail"
				? {
						maxBytes: limits.maxBytes,
						maxLines: limits.maxLines,
						minIntervalMs: runtime.settings.progress.outputIntervalMs,
						bytesPerSecond: PROGRESS_BYTES_PER_SECOND,
					}
				: undefined,
		retainedOutput: () => {
			assertLive();
			const retained = reported.output.snapshot();
			return { text: retained.text, truncated: retained.droppedBytes > 0 };
		},
		diagnostic: (diagnostic) => {
			assertLive();
			reported.diagnostics.push(copyJson(diagnostic, { omitUndefinedProperties: true }) as ToolDiagnostic);
			progress.mark();
		},
		details: async (value, detailsContext) => {
			assertLive();
			detailsContext.abortSignal?.throwIfAborted();
			reported.details = copyJson(value, { omitUndefinedProperties: true });
			const committed = progress.markAndWait();
			// Cancelling the wait leaves the update in place; the commit's own outcome stays observed.
			committed.catch(() => {});
			return awaitWithContext(committed, detailsContext);
		},
		commit: async (change, commitContext, options) => {
			let result: Awaited<ReturnType<typeof change>> | undefined;
			await runtime.commit(
				async (tx) => {
					result = await change(tx);
					return undefined;
				},
				commitContext,
				options,
			);
			return result as Awaited<ReturnType<typeof change>>;
		},
		memo: runtime.memo,
		readSignal: runtime.readSignal,
		createTask: async <I, S extends { phase: string }, R, H extends object>(
			task: Task<I, S, R, H>,
			taskInput: I,
			{ key, ...options }: Omit<TaskOptions, "conversationId"> & { readonly key?: string },
			taskContext: Context,
		): Promise<TaskId<R>> => {
			if (key !== undefined) checkKey(key);
			else if (resumed.wake !== undefined) throw new Error(`Tool call ${call.id} needs explicit keys after a wake`);
			const child = options.ownership.kind === "task" && !resumes ? { abandonOnRestart: true, ...options } : options;
			let id: TaskId<R> | undefined;
			await runtime.commit(async (tx) => {
				if (key === undefined) {
					id = await tx.createTask(task, taskInput, child);
					return undefined;
				}
				// Opened, or created empty for a key not used yet.
				const member = await tx.doc(NestedCallDoc, runtime.taskId, key, null);
				if (member.taskId !== undefined) {
					const existing = member.kind === "task" ? await tx.task(member.taskId) : undefined;
					const same =
						existing?.kind === task.definition.name &&
						jsonEqual(existing.input, copyJson(taskInput, { omitUndefinedProperties: true }));
					if (!same)
						throw new Error(`Key ${key} of tool call ${call.id} was already used for another call or task`);
					id = member.taskId as TaskId<R>;
					return undefined;
				}
				id = await tx.createTask(task, taskInput, child);
				member.kind = "task";
				member.taskId = id;
				return undefined;
			}, taskContext);
			return id!;
		},
		getTask: runtime.getTask,
		waitForTask: runtime.waitForTask,
		conversation: runtime.conversation,
		snapshot: runtime.snapshot,
		snapshotAsOf: runtime.snapshotAsOf,
		watchDoc: runtime.watchDoc,
		executeTool: (async (
			name: string,
			toolArgs: JsonObject,
			callContext: Context,
			options: { readonly key?: string; readonly progress?: boolean; readonly wait?: boolean } = {},
		) => {
			assertLive();
			const key = options.key ?? defaultKey();
			if (options.key !== undefined) checkKey(options.key);
			// The memo first, once per attempt; a failed one is tried again by the next call.
			madeNestedMemo ??= runtime.memo(MADE_NESTED_CALLS, true, callContext).catch((error: unknown) => {
				madeNestedMemo = undefined;
				throw error;
			});
			// Registered now, so the attempt's end waits for it.
			const admission = madeNestedMemo.then(() =>
				resumed.startNested(
					runtime,
					call.id,
					name,
					toolArgs,
					{ key, progress: options.progress, abandonOnRestart: !resumes },
					callContext,
				),
			);
			admissions.push(admission);
			const id = await admission;
			const nested: NestedToolCall = {
				taskId: id,
				result: async (resultContext) => {
					const settled = await runtime.waitForTask(id, resultContext);
					const stored = (await runtime.snapshot(NestedCallDoc, runtime.taskId, key, resultContext))?.result;
					// A copy the tool may change; a nested call the scheduler faulted or orphaned stored none.
					return stored === undefined
						? fallbackResult(id, name, settled.state.outcome)
						: (copyJson(stored as unknown as JsonValue) as unknown as NestedToolExecutionResult);
				},
			};
			return options.wait === false ? nested : nested.result(callContext);
		}) as ToolExecutionApi["executeTool"],
	};
	const attempt: Attempt = {
		api,
		reported,
		progress,
		env: undefined,
		ended: false,
		end: async () => {
			attempt.ended = true;
			// No admission starts after `ended`; let those underway commit, so settlement aborts and lists their calls.
			await Promise.allSettled(admissions);
			reported.output.end();
			return progress.stop();
		},
	};
	return attempt;
}

/**
 * The Harness clock and timers for progress pacing. After the invocation ends nothing more commits, and the clock
 * answers with the last time it read.
 */
function progressClock(runtime: Runtime): ProgressClock {
	let last = 0;
	return {
		now: () => {
			try {
				last = runtime.now();
			} catch {
				// The invocation ended.
			}
			return last;
		},
		setTimer: (callback, delayMs) => runtime.setTimer(callback, delayMs),
	};
}

/**
 * Throttled commits of what the tool reported into its slot, in `nycode.live.tools` or `nycode.live.nestedTools`, each writing
 * only what changed since the last one, deferred (`PROGRESS_COMMIT`); none when `enabled` is false.
 */
function publishProgress(runtime: Runtime, reported: Reported, enabled: boolean, context: Context): Progress {
	// The slot holds what the attempt started from (`startAttempt()`).
	let written = { text: "", details: reported.details, diagnostics: reported.diagnostics.length };
	return new Progress(
		async () => {
			if (!enabled) return 0;
			// Capture everything synchronously: the tool keeps reporting while the commit is in flight.
			const snapshot = reported.output.snapshot();
			const current = { text: snapshot.text, details: reported.details, diagnostics: reported.diagnostics.length };
			const added = reported.diagnostics.slice(written.diagnostics, current.diagnostics);
			const detailsChanged = current.details !== written.details;
			// What the commit writes, as Chord diffs the string: an append, a trim plus an append of what follows the shared
			// part, or the whole window when its bounded overlap search finds nothing.
			let bytes = 0;
			if (snapshot.text !== written.text) {
				const shared = snapshot.text.startsWith(written.text)
					? written.text.length
					: overlap(written.text, snapshot.text, 65_536);
				bytes += utf8ByteLength(snapshot.text.slice(shared));
			}
			if (detailsChanged) bytes += utf8ByteLength(JSON.stringify(current.details ?? null));
			if (added.length > 0) bytes += utf8ByteLength(JSON.stringify(added));
			await runtime.commit(
				async (tx) => {
					const slot = toolSlot(await tx.doc(LiveDoc, runtime.conversationId), runtime.taskId);
					if (slot === undefined) return undefined;
					// REMINDER: assign `output` as one string field. Chord then diffs it into an append, or a trim plus an
					// append for a sliding tail; replacing the slot object would record the whole window on every commit.
					if ((slot.output ?? "") !== snapshot.text) slot.output = snapshot.text;
					if (snapshot.droppedBytes > 0) slot.droppedBytes = snapshot.droppedBytes;
					if (snapshot.droppedLines > 0) slot.droppedLines = snapshot.droppedLines;
					// Diff details leaf by leaf and append new diagnostics, so each commit writes only what changed.
					if (detailsChanged && current.details !== undefined) {
						assignJson(slot, "details", current.details);
					}
					if (added.length > 0) {
						if (slot.diagnostics === undefined) slot.diagnostics = [];
						for (const diagnostic of added) slot.diagnostics.push(diagnostic);
					}
					return undefined;
				},
				context,
				PROGRESS_COMMIT,
			);
			written = current;
			return bytes;
		},
		(error) => {
			// Rejections after an abort mark or close are expected; the committed state stays consistent.
			if (!runtime.signal.aborted) runtime.report(error);
		},
		runtime.settings.progress.outputIntervalMs,
		progressClock(runtime),
	);
}

/**
 * Explicit nested call keys are path segments of the call ID, so IDs of different nested calls never collide, and are
 * never plain positive integers, which default keys use. `__proto__` stays reserved, as it was when keys indexed a JSON object.
 */
function checkKey(key: string): void {
	if (key === "" || key.includes("/") || key === "__proto__" || /^[1-9][0-9]*$/.test(key)) {
		throw new Error(
			`Nested call key ${JSON.stringify(key)} must be non-empty, without "/", not "__proto__", and not a positive integer`,
		);
	}
}

/** Structural JSON equality; object key order does not matter. */
export function jsonEqual(a: JsonValue, b: JsonValue): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]!))
		);
	}
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key]!, b[key]!))
	);
}
