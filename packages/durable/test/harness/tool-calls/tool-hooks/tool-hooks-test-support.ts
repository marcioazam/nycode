// `afterTool` runs on every result a tool task writes, also those the Harness decides without executing the tool
// (#11043).
//
// Harness setup (removed after each test) and tools shared by the tool hook tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type ToolResultMessage,
} from "@nycode/ai";
import type { JsonValue } from "@nycode/chord/json";
import {
	defineTool,
	type EntryRecord,
	type Harness,
	LiveDoc,
	ROOT_CONVERSATION_ID,
	type Storage,
	type TaskId,
	type ToolExecutionResult,
	type ToolHookCall,
	type ToolRegistration,
	ToolResultEntry,
} from "@nycode/durable";
import { obj, opt, str } from "@nycode/schema";
import { afterEach } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { type ChatSetup, openChat, waitFor } from "../../../support/chat-support.ts";
import { context } from "../../../support/session-support.ts";

const directories = new Set<string>();
/** Storages of killed Harnesses, never closed by them: closed after each test. */
const killed = new Set<Storage>();

afterEach(async () => {
	for (const storage of killed) await storage.close(context).catch(() => {});
	killed.clear();
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

export async function sqlitePath(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-tool-hooks-"));
	directories.add(directory);
	return join(directory, "session.sqlite");
}

/** Open a chat over the SQLite file at `path`; `kill()` simulates a crash: every later storage call hangs. */
export async function open(path: string, setup: ChatSetup) {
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
	opened.harness.resume();
	const kill = (): void => {
		dead = true;
		killed.add(inner);
	};
	return { ...opened, kill };
}

/** Let deferred progress commits (`persistWithinMs: 0`) reach Storage before a crash. */
export function stored(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 50));
}

export const Parameters = obj({ text: opt(str()) });

export function tool(
	name: string,
	execute: ToolRegistration<typeof Parameters>["execute"],
	extra: Partial<ToolRegistration<typeof Parameters>> = {},
): ToolRegistration<typeof Parameters> {
	return defineTool({ name, description: name, parameters: Parameters, execute, ...extra });
}

export function calls(...list: readonly (readonly [string, Record<string, JsonValue>, string])[]): AssistantMessage {
	return fauxAssistantMessage(
		list.map(([name, args, id]) => fauxToolCall(name, args, { id })),
		{ stopReason: "toolUse" },
	);
}

export const DONE = fauxAssistantMessage([fauxText("done")]);

export function results(entries: readonly EntryRecord[]): Map<string, ToolResultMessage> {
	const messages = entries
		.filter((entry) => ToolResultEntry.is(entry))
		.map((entry) => entry.model![0] as ToolResultMessage);
	return new Map(messages.map((message) => [message.toolCallId, message]));
}

export function text(message: ToolResultMessage | undefined): string {
	return (message?.content ?? []).map((item) => (item.type === "text" ? item.text : "")).join("|");
}

export function codes(result: {
	readonly diagnostics?: readonly { readonly code?: string }[];
}): (string | undefined)[] {
	return (result.diagnostics ?? []).map((diagnostic) => diagnostic.code);
}

export async function diagnosticsOf(entries: readonly EntryRecord[], callId: string): Promise<(string | undefined)[]> {
	const entry = entries.find(
		(each) => ToolResultEntry.is(each) && (each.model![0] as ToolResultMessage).toolCallId === callId,
	);
	return codes((entry?.data ?? {}) as { diagnostics?: { code?: string }[] });
}

export type Seen = { readonly call: ToolHookCall; readonly result: ToolExecutionResult };

export async function toolTaskId(harness: Harness, index = 0): Promise<TaskId> {
	let id: TaskId | undefined;
	await waitFor(async () => {
		id = (await harness.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))?.tools?.[index]?.taskId;
		return id !== undefined;
	});
	return id!;
}
