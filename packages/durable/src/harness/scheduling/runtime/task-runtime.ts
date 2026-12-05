/** The `TaskRuntime` an invocation's handlers receive. */
import { awaitWithContext, type Context, withAbortSignal } from "@nycode/chord/context";
import { copyJson, type JsonValue } from "@nycode/chord/json";
import { readSignal, type SignalToken } from "../../../definitions/signals.ts";
import { ownedKey } from "../../../session/keys.ts";
import type {
	Entry,
	EntryId,
	EntryRecord,
	HookRunner,
	TaskId,
	TaskOutcome,
	TaskRecord,
	TypedEntry,
} from "../../../types.ts";
import { rangeEntry, readContextFrom } from "../../context.ts";
import { agentHooks } from "../../documents/agent.ts";
import { providerSessionsByRuntime } from "../../documents/provider.ts";
import type { Agent } from "../../settings.ts";
import type { SettledTask } from "../../types.ts";
import { conversationEntries, optionalExtension } from "../../util.ts";
import { markIdle, scheduleExpiry } from "../contexts/kept-contexts.ts";
import { decisionRegion, readLiveRecord, recordRead } from "../coordination/decision-region.ts";
import { contextRetentionMs } from "../coordination/host-calls.ts";
import { commitTaskState } from "../invocation/commit-state.ts";
import { endedError } from "../invocation/lifecycle.ts";
import type { SchedulerState } from "../model/state.ts";
import {
	aboutTask,
	endedByCrashesStates,
	interruptionOf,
	memoOf,
	reportTask,
	withMemos,
} from "../model/task-records.ts";
import type { AnyTaskRecord, ErasedRuntime, Invocation, Phase } from "../model/types.ts";
import { abortTask } from "../operations/abort.ts";
import { waitForTask } from "../operations/waiting.ts";
import { isInactive } from "../ownership/idle.ts";
import { commitGated, readUnlessEnded, sessionMethod, watchDocument } from "./runtime-access.ts";

/** The signal of the Harness's close, by task runtime (`closeSignal()`). */
const closeSignals = new WeakMap<object, AbortSignal>();

/**
 * Aborted once the Harness running `runtime`'s task closes, or its Session fails, unlike the runtime's own signal, which
 * an abort mark aborts too: for cleanup a run does after its own abort mark, such as a tool's `cancel`.
 */
export function closeSignal(runtime: object): AbortSignal {
	// Every runtime a handler or tool receives comes from `buildRuntime`, which registers its signal.
	return closeSignals.get(runtime)!;
}

export function buildRuntime(s: SchedulerState, invocation: Invocation, phase: Phase): ErasedRuntime {
	// Resolved at most once per phase handler, at first use, with the invocation's context; fixed for the phase.
	const agent = (): Promise<Agent> => {
		if (invocation.ended) return Promise.reject(endedError(invocation));
		if (phase.agent === undefined) {
			phase.agent = s.agent(invocation.conversationId, phase.snapshot(), invocation.context);
			// A caller that stops waiting must not leave the shared resolution's failure unobserved.
			phase.agent.catch(() => {});
		}
		return phase.agent;
	};
	const hooks: HookRunner<Record<string, unknown>> = {
		each: async (name, invoke) => {
			for (const { extension, handlers } of agentHooks(await agent(), phase.task().definition.name)) {
				// Cast: a hook set is an object keyed by hook name, typed `object` where extensions are erased.
				const handler = (handlers as Record<string, unknown>)[name];
				if (typeof handler !== "function") continue;
				try {
					await invoke(handler.bind(handlers));
				} catch (error) {
					if (invocation.controller.signal.aborted) throw error;
					s.report(
						error,
						{ kind: "extension_error", extension, task: reportTask(invocation) },
						invocation.context,
					);
				}
			}
		},
	};
	const settings = s.settings;
	const models = s.models;
	function memo<T extends JsonValue>(name: string, context: Context): Promise<T | undefined>;
	function memo<T extends JsonValue>(name: string, candidate: T, context: Context): Promise<T>;
	function memo(name: string, ...rest: [Context] | [JsonValue, Context]): Promise<JsonValue | undefined> {
		if (rest.length === 1) {
			return readUnlessEnded(invocation, async () => memoOf(s.live.get(invocation.taskId), name));
		}
		const [candidate, context] = rest;
		return commitGated(
			s,
			invocation,
			(tx, current) => {
				const winner = memoOf(current, name);
				if (winner !== undefined) return winner;
				tx.setTask(withMemos(current, { ...current.memos, [name]: candidate }));
				return candidate;
			},
			context,
		);
	}
	function entry(id: EntryId, context: Context): Promise<EntryRecord | undefined>;
	function entry<D extends JsonValue>(
		token: Entry<D>,
		id: EntryId,
		context: Context,
	): Promise<TypedEntry<D> | undefined>;
	function entry(
		...args: [EntryId, Context] | [{ readonly kind: string }, EntryId, Context]
	): Promise<EntryRecord | undefined> {
		const [token, id, context] = args.length === 2 ? ([undefined, args[0], args[1]] as const) : args;
		return readUnlessEnded(invocation, async () => {
			// An entry of the conversation's kept context range is committed and visible: no Storage read.
			const kept = s.kept.contexts.get(invocation.conversationId);
			const found =
				(kept === undefined ? undefined : rangeEntry(kept.range, id)) ??
				(await s.session.readOnLine((storage) => storage.entry(invocation.conversationId, id, context)))?.entry;
			return token === undefined || found?.kind === token.kind ? found : undefined;
		});
	}
	const runtime: ErasedRuntime = {
		taskId: invocation.taskId,
		conversationId: invocation.conversationId,
		signal: invocation.controller.signal,
		get models() {
			return models();
		},
		agent: (context) =>
			invocation.ended ? Promise.reject(endedError(invocation)) : awaitWithContext(agent(), context),
		get settings() {
			return settings();
		},
		env: (context) => readUnlessEnded(invocation, () => s.env(invocation.conversationId, context)),
		// Cast: the erased task has no hook names (`object`); `each` looks its handlers up by name at run time.
		hooks: hooks as ErasedRuntime["hooks"],
		get registry() {
			return phase.snapshot();
		},
		commit: async (change, context, options) => {
			let checkpoint: string | undefined;
			let interrupted:
				| {
						readonly message: string;
						readonly reason: "restart_limit" | "interrupted";
						readonly restarts: number;
				  }
				| undefined;
			await commitGated(
				s,
				invocation,
				async (tx, current) => {
					const next = await change(tx, current);
					if (next !== undefined) await commitTaskState(s, tx, invocation, current, next);
					if (next?.status === "running" && current.state.checkpoint.phase !== next.checkpoint.phase) {
						checkpoint = next.checkpoint.phase;
					}
					// A task that ends for crashes says so (`task_interrupted`), so a host keeps a crash-loop signal.
					if (next?.status === "terminal") {
						const restarts = current.restarts ?? 0;
						const reason = next.outcome.status === "failed" ? interruptionOf(next.outcome.error) : undefined;
						if (reason !== undefined && next.outcome.status === "failed") {
							interrupted = { message: next.outcome.error.message, reason, restarts };
						} else {
							// A task that ended for crashes with another outcome says so itself, as a generation whose run
							// answered ends `completed` without its after-run tasks.
							const message = endedByCrashesStates.get(next);
							if (message !== undefined) interrupted = { message, reason: "restart_limit", restarts };
						}
					}
				},
				context,
				options,
			);
			if (interrupted !== undefined) {
				s.report(
					new Error(interrupted.message),
					{
						kind: "task_interrupted",
						...aboutTask(invocation, invocation.extension),
						reason: interrupted.reason,
						restarts: interrupted.restarts,
					},
					invocation.context,
				);
			}
			if (checkpoint !== undefined) {
				invocation.context.telemetry.addEvent("nycode.durable.checkpoint", {
					phase: checkpoint,
				});
			}
		},
		memo,
		readSignal: <T>(token: SignalToken<T>, key: string, _context: Context) =>
			readUnlessEnded(invocation, async () => readSignal(s.live.get(invocation.taskId)?.memos, token, key)),
		sleepUntil: (until, checkpoint, context) =>
			commitGated(
				s,
				invocation,
				(tx, current) => commitTaskState(s, tx, invocation, current, { status: "sleeping", checkpoint, until }),
				context,
			),
		// Cast, here and for `snapshot` and `snapshotAsOf`: overloaded Session reads, forwarded with their arguments unchanged.
		watchDoc: ((...args: readonly unknown[]) => watchDocument(s, invocation, args)) as ErasedRuntime["watchDoc"],
		snapshot: ((...args: readonly unknown[]) =>
			readUnlessEnded(invocation, () => sessionMethod(s.session, "snapshot")(...args))) as ErasedRuntime["snapshot"],
		snapshotAsOf: ((...args: readonly unknown[]) =>
			readUnlessEnded(invocation, () =>
				sessionMethod(s.session, "snapshotAsOf")(...args),
			)) as ErasedRuntime["snapshotAsOf"],
		// Casts of `getTask`, `waitForTask` and `outcomes`: a `TaskId<T>` carries the result type of its task, which storage
		// does not know (as `Harness.getTask()` and `Harness.waitForTask()`).
		getTask: <T>(id: TaskId<T>, context: Context) =>
			readUnlessEnded(invocation, () => s.session.readOnLine((storage) => storage.task(id, context))) as Promise<
				TaskRecord<JsonValue, JsonValue, T> | undefined
			>,
		waitForTask: <T>(id: TaskId<T>, context: Context) =>
			readUnlessEnded(invocation, () =>
				waitForTask(s, id, withAbortSignal(invocation.controller.signal, context)),
			) as Promise<SettledTask<T>>,
		ownedTasks: (context) =>
			readUnlessEnded(invocation, () =>
				s.session.readOnLine(async () => {
					// The step that ends the invocation may have run on the line before this.
					if (invocation.ended) throw endedError(invocation);
					context.abortSignal?.throwIfAborted();
					// Every live task is listed under its parent node, its owner task when it has one.
					const owned = await decisionRegion(s, () => {
						recordRead(s, ownedKey(invocation.taskId));
						const records: AnyTaskRecord[] = [];
						for (const node of s.tree.below.get(invocation.taskId) ?? []) {
							const record = typeof node === "string" ? undefined : readLiveRecord(s, node);
							if (record?.owner === invocation.taskId) records.push(record);
						}
						return records;
					});
					// Copies, as from storage: the scheduler reads its own. Cast: a stored record is strict JSON, which
					// `copyJson` checks, but its optional properties keep it from being typed as `JsonValue`.
					return owned.sort((a, b) => a.id - b.id).map((record) => copyJson(record) as unknown as AnyTaskRecord);
				}),
			),
		abortOwned: (id, context) =>
			readUnlessEnded(invocation, async () => {
				const bound = withAbortSignal(invocation.controller.signal, context);
				const record = await s.session.readOnLine((storage) => storage.task(id, bound));
				if (record?.owner !== invocation.taskId) {
					throw new Error(`Task ${id} is not owned by task ${invocation.taskId}`);
				}
				if (record.state.status === "terminal") return;
				await abortTask(s, id, bound, true);
				await waitForTask(s, id, bound);
			}),
		outcomes: <T>(ids: readonly TaskId<T>[], context: Context) =>
			readUnlessEnded(invocation, () =>
				s.session.readOnLine(async (storage) => {
					const outcomes: TaskOutcome<JsonValue>[] = [];
					for (const id of ids) {
						const state = (await storage.task(id, context))?.state;
						if (state?.status !== "terminal") throw new Error(`Task ${id} is not terminal`);
						outcomes.push(state.outcome);
					}
					return outcomes;
				}),
			) as Promise<TaskOutcome<T>[]>,
		conversation: (id, context) =>
			readUnlessEnded(invocation, () =>
				s.conversation(
					id,
					{
						signal: invocation.controller.signal,
						check: () => {
							if (invocation.ended) throw endedError(invocation);
						},
					},
					context,
				),
			),
		entry,
		entries: (query, limit, cursor, context) =>
			readUnlessEnded(invocation, () =>
				s.session.readOnLine((storage) =>
					storage.scanEntries(conversationEntries(invocation.conversationId, query), limit, cursor, context),
				),
			),
		context: (conversationId, context, options) =>
			readUnlessEnded(invocation, async () => {
				const read = await readContextFrom(
					s.session,
					s.storage,
					conversationId,
					context,
					options?.at,
					s.kept.contexts.get(conversationId)?.range,
				);
				const { view } = read;
				// Checked again here, synchronously up to the install below: a commit published since the read returned
				// was not seen by `advanceContexts`, so a range that missed it must not be advanced.
				const range =
					read.range?.current === true && s.session.knownLatestEntryId(conversationId) !== read.range.bounds.tail
						? { ...read.range, current: false }
						: read.range;
				// Keep it unless the invocation ended or a concurrent read already kept a newer range.
				const kept = s.kept.contexts.get(conversationId);
				if (
					range !== undefined &&
					!s.closing &&
					!invocation.ended &&
					(kept === undefined || kept.range.bounds.tail <= range.bounds.tail)
				) {
					// A read of another, idle conversation starts or continues its retention period.
					if (!isInactive(s, conversationId)) {
						s.kept.contexts.set(conversationId, { range, idleSince: undefined });
						s.kept.idleOrder.delete(conversationId);
					} else if (contextRetentionMs(s) > 0) {
						// An idle period that already started keeps its expiry and its place; a new one starts now.
						const idleSince = kept?.idleSince ?? s.now();
						const expiresAt =
							kept?.idleSince !== undefined && kept.expiresAt !== undefined
								? kept.expiresAt
								: idleSince + contextRetentionMs(s);
						s.kept.contexts.set(conversationId, { range, idleSince, expiresAt });
						if (kept?.idleSince === undefined) markIdle(s, conversationId, idleSince);
						scheduleExpiry(s);
					}
				}
				return view;
			}),
		now: () => {
			if (invocation.ended) throw endedError(invocation);
			return s.now();
		},
		setTimer: (callback, delayMs) => {
			// An ended invocation's timers never fire.
			if (invocation.ended) return () => {};
			const disarm = s.timers.foreground(() => {
				invocation.timers.delete(disarm);
				if (!invocation.ended) callback();
			}, delayMs);
			invocation.timers.add(disarm);
			return () => {
				invocation.timers.delete(disarm);
				disarm();
			};
		},
		report: (error, from) => {
			if (invocation.ended) throw endedError(invocation);
			// The task's own failure names the task's extension; any other names whose code failed, if anyone's.
			const task = reportTask(invocation);
			s.report(
				error,
				from === undefined
					? { kind: "task_error", ...aboutTask(invocation, invocation.extension) }
					: from.kind === "extension"
						? { kind: "extension_error", task, ...optionalExtension(from.extension) }
						: { kind: "host_error", callback: from.callback, task },
				invocation.context,
			);
		},
	};
	providerSessionsByRuntime.set(runtime, s.providerSessionIds);
	closeSignals.set(runtime, s.closed.signal);
	return runtime;
}
