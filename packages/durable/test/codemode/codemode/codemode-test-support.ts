// Harness setup (removed after each test) and code mode helpers shared by the durable code mode tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, fauxAssistantMessage, fauxText, fauxToolCall } from "@nycode/ai";
import { type CodemodeRun, CodemodeSandbox } from "@nycode/codemode";
import {
	defineTool,
	type Harness,
	type TaskId,
	type ToolRegistration,
	ToolResultEntry,
	ToolTask,
	type ToolTaskInput,
} from "@nycode/durable";
import { num, obj, opt, str } from "@nycode/schema";
import { afterEach, expect } from "vitest";
import { createCodemodeTool } from "../../../src/codemode/codemode.ts";
import type { CodemodeGlobal } from "../../../src/codemode/records.ts";
import { openNodeSqliteStorage } from "../../../src/storage/sqlite/node.ts";
import { allEntries, type ChatSetup, chatSetup, openChat } from "../../support/chat-support.ts";
import { addTool } from "../../support/harness-support.ts";
import { context } from "../../support/session-support.ts";
import { aborted, type Deferred, deferred } from "../../support/task-support.ts";

const Parameters = obj({ text: opt(str()), id: opt(num()) });

export function tool(
	name: string,
	execute: ToolRegistration<typeof Parameters>["execute"],
	replay: "safe" | "unsafe" = "unsafe",
) {
	return defineTool({ name, description: name, parameters: Parameters, execute, replay });
}

export const DONE = fauxAssistantMessage([fauxText("done")]);

export function script(code: string): AssistantMessage {
	return fauxAssistantMessage([fauxToolCall("codemode", { code }, { id: "s1" })], { stopReason: "toolUse" });
}

export const directories = new Set<string>();
afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

export async function sqlitePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-codemode-"));
	directories.add(directory);
	return join(directory, "session.sqlite");
}

/**
 * A chat with the code mode tool and test tools:
 * - `echo` returns `echo <text>` and counts its runs by text;
 * - `hold` (replay-safe) waits for `holds.gate` while `holds.block` is set, then returns `held <id>`;
 * - `slow` returns `slow <id>` once `slows.release(id)` was called.
 */
export function codemodeChat(globals: CodemodeGlobal[] = []) {
	const setup = chatSetup();
	const sandbox = new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 });
	const vm: { starts: number; onStart?: (run: CodemodeRun) => void } = { starts: 0 };
	const start = sandbox.start.bind(sandbox);
	sandbox.start = (code, options) => {
		vm.starts++;
		const run = start(code, options);
		vm.onStart?.(run);
		return run;
	};
	addTool(setup.registry, createCodemodeTool({ sandbox, globals }));
	const echo = new Map<string, number>();
	addTool(
		setup.registry,
		tool("echo", async (args) => {
			echo.set(args.text ?? "", (echo.get(args.text ?? "") ?? 0) + 1);
			return { output: [{ type: "text", text: `echo ${args.text ?? ""}` }] };
		}),
	);
	const holds = { block: true, reached: deferred(), runs: 0 };
	addTool(
		setup.registry,
		tool(
			"hold",
			async (args, _api, callContext) => {
				holds.runs++;
				if (holds.block) {
					holds.reached.resolve();
					await aborted(callContext.abortSignal!);
				}
				return { output: [{ type: "text", text: `held ${args.id ?? ""}` }] };
			},
			"safe",
		),
	);
	const pauses = { block: true, reached: deferred() };
	addTool(
		setup.registry,
		tool(
			"pause",
			async (_args, _api, callContext) => {
				if (pauses.block) {
					pauses.reached.resolve();
					await aborted(callContext.abortSignal!);
				}
				return { output: [{ type: "text", text: "paused" }] };
			},
			"safe",
		),
	);
	const gates = new Map<number, Deferred>();
	const done = new Map<number, Deferred>();
	const finished: number[] = [];
	const once = (map: Map<number, Deferred>, id: number) => {
		const found = map.get(id) ?? deferred();
		map.set(id, found);
		return found;
	};
	const slows = {
		finished,
		gate: (id: number) => once(gates, id),
		release: (id: number) => slows.gate(id).resolve(),
		/** Resolves once call `id` has finished. */
		finishedCall: (id: number) => once(done, id).promise,
	};
	addTool(
		setup.registry,
		tool("slow", async (args) => {
			await slows.gate(args.id ?? 0).promise;
			finished.push(args.id ?? 0);
			once(done, args.id ?? 0).resolve();
			return { output: [{ type: "text", text: `slow ${args.id}` }] };
		}),
	);
	return { setup, sandbox, vm, echo, holds, pauses, slows };
}

export async function scriptTask(harness: Harness): Promise<TaskId> {
	const tasks = (await harness.commit((tx) => tx.scanTasks({ kind: ToolTask.definition.name }, 100), context)).items;
	return tasks.find((task) => (task.input as ToolTaskInput).kind === "model")!.id;
}

export async function nestedCount(harness: Harness): Promise<number> {
	const tasks = (await harness.commit((tx) => tx.scanTasks({ kind: ToolTask.definition.name }, 100), context)).items;
	return tasks.filter((task) => (task.input as ToolTaskInput).kind === "nested").length;
}

/** The code mode call's result text. */
export async function resultText(setup: ChatSetup, root: Awaited<ReturnType<typeof openChat>>["root"]) {
	void setup;
	const entry = (await allEntries(root)).find((candidate) => ToolResultEntry.is(candidate))!;
	const message = entry.model![0]!;
	return {
		// Without the "Script completed" header and its wall time, which tests of it check themselves.
		text:
			message.role === "toolResult"
				? message.content
						.map((item) => (item.type === "text" ? item.text : ""))
						.join("")
						.replace(/^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/, "")
				: "",
		isError: message.role === "toolResult" && message.isError,
	};
}

/**
 * Run `code` until `holds.reached`, close the Harness (a restart), let `between` change the stored state, then reopen
 * with `hold` no longer blocking and wait for the answer.
 */
export async function restart(
	chat: ReturnType<typeof codemodeChat>,
	code: string,
	between: (harness: Harness, task: TaskId) => Promise<void> = async () => {},
	beforeClose: (harness: Harness, task: TaskId) => Promise<void> = async () => {},
) {
	const path = await sqlitePath();
	chat.setup.faux.setResponses([script(code), DONE]);
	let opened = await openChat(await openNodeSqliteStorage(path), chat.setup);
	const id = (await opened.root.submit({ type: "input", content: "go" }, context)).id;
	await chat.holds.reached.promise;
	await beforeClose(opened.harness, await scriptTask(opened.harness));
	await opened.harness.close(context);
	chat.holds.block = false;
	opened = await openChat(await openNodeSqliteStorage(path), chat.setup);
	await between(opened.harness, await scriptTask(opened.harness));
	opened.harness.resume();
	expect((await (await opened.harness.submission(id, context))!.wait(context)).status).toBe("done");
	return { ...opened, result: await resultText(chat.setup, opened.root) };
}
