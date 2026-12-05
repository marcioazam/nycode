// Harness setup (removed after each test), task definitions and readers shared by the structured concurrency tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import {
	type Conversation,
	createSession,
	defineDoc,
	defineTask,
	defineTool,
	type Harness,
	type JoinPolicy,
	MemoryStorage,
	type NextTaskState,
	type Registry,
	type Storage,
	type TaskId,
	type TaskOptions,
	type TaskRuntime,
	type ToolRegistration,
	type Tx,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { afterEach } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, type Deferred, deferred, openTasks } from "../../../support/task-support.ts";

// ─── A scriptable task ──────────────────────────────────────────────────────

export type NodeInput = { name: string };
type NodeCheckpoint = { phase: "run" } | { phase: "resume"; round: number };
export type NodeRuntime = TaskRuntime<NodeInput, NodeCheckpoint, string, object>;
type Next = NextTaskState<NodeCheckpoint, string>;

/** Per-name behavior of `Node`; unscripted parts use the defaults below. */
type Behavior = {
	run?(runtime: NodeRuntime, ctx: Context): Promise<void>;
	resume?(runtime: NodeRuntime, ctx: Context, round: number): Promise<void>;
	abort?(runtime: NodeRuntime, ctx: Context): Promise<void>;
};

/** How a default run ends once its gate opens: its outcome, or a throw that faults it. */
type Ending = "completed" | "failed" | "throw";

const behaviors = new Map<string, Behavior>();
const gates = new Map<string, Deferred<Ending>>();
/** Handler starts and ends in order, such as `run:a`, `abort:a`. */
export const log: string[] = [];

export function gate(name: string): Deferred<Ending> {
	let found = gates.get(name);
	if (found === undefined) {
		found = deferred<Ending>();
		gates.set(name, found);
	}
	return found;
}

export function open(name: string, ending: Ending = "completed"): void {
	gate(name).resolve(ending);
}

export function script(name: string, behavior: Behavior): void {
	behaviors.set(name, behavior);
}

/** Wait for the gate or the abort signal, then end as the gate says. */
async function defaultRun(runtime: NodeRuntime, ctx: Context, name: string): Promise<void> {
	const ending = await Promise.race([gate(name).promise, aborted(runtime.signal)]);
	if (ending === "throw") throw new Error(`${name} threw`);
	await runtime.commit(() => end(ending, name), ctx);
}

export function end(ending: "completed" | "failed", name: string): Next {
	return ending === "completed"
		? { status: "terminal", outcome: { status: "completed", result: name } }
		: { status: "terminal", outcome: { status: "failed", error: { message: `${name} failed` } } };
}

/** A task that runs its name's behavior. */
export const Node = defineTask<NodeInput, NodeCheckpoint, string>({
	name: "test.node",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		run: async (task, runtime, ctx) => {
			const name = task.input.name;
			log.push(`run:${name}`);
			const behavior = behaviors.get(name)?.run;
			await (behavior === undefined ? defaultRun(runtime, ctx, name) : behavior(runtime, ctx));
		},
		resume: async (task, runtime, ctx) => {
			const name = task.input.name;
			log.push(`resume:${name}`);
			const behavior = behaviors.get(name)?.resume;
			if (behavior !== undefined) return behavior(runtime, ctx, task.state.checkpoint.round);
			await runtime.commit(() => end("completed", name), ctx);
		},
	},
	abort: async (task, runtime, ctx) => {
		const name = task.input.name;
		log.push(`abort:${name}`);
		const behavior = behaviors.get(name)?.abort;
		if (behavior !== undefined) return behavior(runtime, ctx);
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted", result: name } }), ctx);
	},
});

/** Never registered: aborting it can only orphan it. */
export const Unregistered = defineTask<NodeInput, { phase: "run" }, string>({
	name: "test.unregistered",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: { run: async () => {} },
	abort: async () => {},
});

export const TaskNotes = defineDoc<{ text: string }>({
	checkpointWhen: () => false,
	kind: "test.task-notes",
	version: 1,
	scope: "task",
	initial: () => ({ text: "" }),
});

export const OWN_CONVERSATION: TaskOptions = { ownership: { kind: "conversation" } };

export function owned(owner: TaskId): TaskOptions {
	return { ownership: { kind: "task", taskId: owner } };
}

/** A child task named `name`, owned by `owner`. */
export function spawn(tx: Tx, owner: TaskId, name: string): Promise<TaskId<string>> {
	return tx.createTask(Node, { name }, owned(owner));
}

/** Wait on `on`, resuming in round `round`. */
export function waitOn(on: readonly TaskId[], policy: JoinPolicy, round = 1): Next {
	return { status: "waiting", checkpoint: { phase: "resume", round }, on, policy };
}

export async function start(conversation: Conversation, name: string, options: TaskOptions = OWN_CONVERSATION) {
	return conversation.commit((tx) => tx.createTask(Node, { name }, options), context);
}

export type Opened = { harness: Harness; root: Conversation; registry: Registry; reports: unknown[] };

export async function openNodes(storage: Storage = new MemoryStorage()): Promise<Opened> {
	const opened = await openTasks(storage, [Node]);
	const root = await opened.harness.root(context);
	opened.harness.resume();
	return { ...opened, root };
}

export async function state(harness: Harness, id: TaskId) {
	return (await harness.getTask(id, context))!.state;
}

export async function outcomeOf(harness: Harness, id: TaskId): Promise<string> {
	return (await harness.waitForTask(id, context)).state.outcome.status;
}

const directories = new Set<string>();

export async function sqlitePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-structured-"));
	directories.add(directory);
	return join(directory, "session.sqlite");
}

afterEach(async () => {
	behaviors.clear();
	gates.clear();
	log.length = 0;
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

// ─── Waiting ────────────────────────────────────────────────────────────────

/** Script `parent` to spawn `children` in one commit and wait on them with `policy`; it records their outcomes. */
export function parentOf(parent: string, children: readonly string[], policy: JoinPolicy) {
	const found = { ids: [] as TaskId<string>[], outcomes: [] as string[] };
	script(parent, {
		run: (runtime, ctx) =>
			runtime.commit(async (tx) => {
				for (const name of children) found.ids.push(await spawn(tx, runtime.taskId, name));
				return waitOn(found.ids, policy);
			}, ctx),
		resume: async (runtime, ctx) => {
			found.outcomes = (await runtime.outcomes(found.ids, ctx)).map((outcome) => outcome.status);
			await runtime.commit(() => end("completed", parent), ctx);
		},
	});
	return found;
}

// ─── Recovery ───────────────────────────────────────────────────────────────

type Seeded = { parent: TaskId; children: TaskId[] };

/**
 * Write records a crash could leave, without a Harness: `parent` with children named `children`, then `edit` replaces
 * states through the internal task write.
 */
export async function seed(
	path: string,
	children: readonly string[],
	edit: (set: (id: TaskId, patch: object) => Promise<void>, seeded: Seeded) => Promise<void>,
): Promise<Seeded> {
	const session = createSession(await openNodeSqliteStorage(path));
	const seeded = await session.commit(async (tx) => {
		const root = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const parent = await tx.createTask(Node, { name: "parent" }, { ...OWN_CONVERSATION, conversationId: root.id });
		const ids: TaskId[] = [];
		for (const name of children) ids.push(await spawn(tx, parent, name));
		return { parent, children: ids };
	}, context);
	await edit(async (id, patch) => {
		await session.commit(async (tx) => {
			const record = (await tx.task(id))!;
			(tx as unknown as { setTask(value: unknown): void }).setTask({ ...record, ...patch });
		}, context);
	}, seeded);
	await session.close(context);
	return seeded;
}

export const COMPLETED = { status: "terminal", outcome: { status: "completed", result: "done" } };
export const FAILED = { status: "terminal", outcome: { status: "failed", error: { message: "declined" } } };

// ─── Built-in tool rounds ───────────────────────────────────────────────────

export function blockingTool(name: string): { started: Promise<void>; registration: ToolRegistration } {
	const started = deferred();
	return {
		started: started.promise,
		registration: defineTool({
			name,
			description: `The ${name} tool`,
			parameters: obj({}),
			executionMode: "sequential",
			execute: async (_args, api, callContext) => {
				api.output("partial");
				started.resolve();
				return aborted(callContext.abortSignal!);
			},
		}),
	};
}

export function toolCalls(...ids: readonly [string, string][]) {
	return fauxAssistantMessage(
		ids.map(([name, id]) => fauxToolCall(name, {}, { id })),
		{ stopReason: "toolUse" },
	);
}

// ─── Review follow-ups ──────────────────────────────────────────────────────

/** A waiter of its own kind, so its definition can be removed or replaced. */
export function versioned(version: 1 | 2) {
	return defineTask<{ on: TaskId[] }, { phase: "wait" } | { phase: "resume" } | { phase: "migrated" }, string>({
		name: "test.versioned",
		version,
		initial: () => ({ phase: "wait" }),
		phases: {
			wait: (task, runtime, ctx) =>
				runtime.commit(
					() => ({ status: "waiting", checkpoint: { phase: "resume" }, on: task.input.on, policy: "allSettled" }),
					ctx,
				),
			resume: (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "v1" } }), ctx),
			migrated: (_task, runtime, ctx) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "v2" } }), ctx),
		},
		abort: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
		...(version === 2
			? {
					migrate: (input: unknown) => ({
						input: input as { on: TaskId[] },
						checkpoint: { phase: "migrated" as const },
					}),
				}
			: {}),
	});
}

/** Script `name` to spawn `child` and then complete, holding while the child lives. */
export function spawnAndFinish(name: string, child: string): { id?: TaskId } {
	const found: { id?: TaskId } = {};
	script(name, {
		run: async (runtime, ctx) => {
			await runtime.commit(async (tx) => {
				found.id = await spawn(tx, runtime.taskId, child);
				return { status: "running", checkpoint: { phase: "resume", round: 1 } };
			}, ctx);
		},
	});
	return found;
}
