// Harness setup (removed after each test) and after-run helpers shared by the afterRun tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import {
	type ConversationHandle,
	defineExtension,
	defineTask,
	defineTool,
	type EntryRecord,
	type GenerationHooks,
	GenerationTask,
	hook,
	hookTask,
	type RunSummary,
	type Storage,
	type Tx,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { afterEach } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { type ChatSetup, openChat, textOf } from "../../../support/chat-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, completed, type Deferred } from "../../../support/task-support.ts";

const directories = new Set<string>();
/** Storages of killed Harnesses, never closed by them: closed after each test. */
const killed = new Set<Storage>();

afterEach(async () => {
	for (const storage of killed) await storage.close(context);
	killed.clear();
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

export async function sqlitePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-after-run-"));
	directories.add(directory);
	return join(directory, "session.sqlite");
}

/** Open a chat over SQLite at `path`; `kill()` simulates a crash: every later storage call hangs, so nothing more lands. */
export async function openKillable(path: string, setup: ChatSetup) {
	const inner = await openNodeSqliteStorage(path);
	let dead = false;
	const storage = new Proxy(inner, {
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => (dead ? new Promise(() => {}) : value.apply(target, args));
		},
	});
	const opened = await openChat(storage, setup);
	const kill = (): void => {
		dead = true;
		killed.add(inner);
	};
	return { ...opened, kill };
}

/** What the after-run task and hook of a test did, and how they behave. */
type Probe = {
	/** Labels of the after-run task's runs, in order, reruns included. */
	runs: string[];
	/** Summaries the `afterRun` hook was asked with. */
	asked: RunSummary[];
	aborted: number;
	/** Holds every run of the after-run task until resolved. */
	gate?: Deferred;
	/** Holds the hook until resolved. */
	hookGate?: Deferred;
	/** Admitted in the after-run task's commit, before its own entry. */
	admit?: (handle: ConversationHandle, tx: Tx) => Promise<unknown>;
};

export function probe(): Probe {
	return { runs: [], asked: [], aborted: 0 };
}

/** The after-run task: records its run, waits for the gate, then appends a `test.tests` entry and completes. */
export function testsTask(state: Probe) {
	return defineTask<{ label: string }, { phase: "run" }, string>({
		name: "test.run-tests",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (task, runtime, ctx) => {
				state.runs.push(task.input.label);
				if (state.gate !== undefined) await Promise.race([state.gate.promise, aborted(runtime.signal)]);
				const handle =
					state.admit === undefined ? undefined : await runtime.conversation(runtime.conversationId, ctx);
				await runtime.commit(async (tx) => {
					if (state.admit !== undefined) await state.admit(handle!, tx);
					await tx.appendEntry(runtime.conversationId, { kind: "test.tests", data: task.input.label });
					return completed(task.input.label);
				}, ctx);
			},
		},
		abort: async (_task, runtime, ctx) => {
			state.aborted++;
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }) as const, ctx);
		},
	});
}

/**
 * Install the after-run extension: its task and an `afterRun` hook, by default asking for one task per run. Returns
 * the task.
 */
export function install(setup: ChatSetup, state: Probe, afterRun?: GenerationHooks["afterRun"]) {
	const Tests = testsTask(state);
	const handler: GenerationHooks["afterRun"] =
		afterRun ??
		(async (run) => {
			state.asked.push(run);
			if (state.hookGate !== undefined) await state.hookGate.promise;
			return { tasks: [hookTask(Tests, { label: `run ${state.asked.length}` })] };
		});
	setup.registry.install(
		defineExtension({ name: "after-run", tasks: [Tests], hooks: [hook(GenerationTask, { afterRun: handler })] }),
	);
	return Tests;
}

export const Parameters = obj({});
export const tools = defineExtension({
	name: "tools",
	tools: [
		defineTool({
			name: "edit",
			description: "Edit a file",
			parameters: Parameters,
			execute: async () => ({ output: [{ type: "text", text: "edited" }] }),
		}),
		defineTool({
			name: "finish",
			description: "End the run",
			parameters: Parameters,
			execute: async () => ({ output: [{ type: "text", text: "finished" }], control: { terminate: true } }),
		}),
		defineTool({
			name: "handoff",
			description: "End the run in a new context",
			parameters: Parameters,
			execute: async () => ({
				output: [{ type: "text", text: "handed off" }],
				control: { terminate: true, handoff: "fresh start" },
			}),
		}),
	],
});

export function call(name: string, id: string) {
	return fauxAssistantMessage([fauxToolCall(name, {}, { id })], { stopReason: "toolUse" });
}

export function kindOf(entries: readonly EntryRecord[], kind: string): EntryRecord[] {
	return entries.filter((entry) => entry.kind === kind);
}

/** Texts of the user messages of the conversation's entries, in order. */
export function userTexts(entries: readonly EntryRecord[]): string[] {
	return entries.flatMap((entry) =>
		(entry.model ?? []).flatMap((message) => (message.role === "user" ? [textOf(message) ?? ""] : [])),
	);
}
