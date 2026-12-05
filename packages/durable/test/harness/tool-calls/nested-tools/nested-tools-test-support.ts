// Harness setup (removed after each test) and nested tool helpers shared by the nested tool call tests of this directory.

import { rm } from "node:fs/promises";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type ToolResultMessage,
} from "@nycode/ai";
import {
	defineTool,
	type EntryRecord,
	type Harness,
	MemoryStorage,
	type NestedToolExecutionResult,
	type ToolRegistration,
	ToolResultEntry,
	ToolTask,
} from "@nycode/durable";
import { obj, opt, str } from "@nycode/schema";
import { afterEach } from "vitest";
import { allEntries, type ChatSetup, openChat } from "../../../support/chat-support.ts";
import { context } from "../../../support/session-support.ts";

const Parameters = obj({ text: opt(str()) });
type Tool = ToolRegistration<typeof Parameters>;

export function tool(name: string, execute: Tool["execute"], extra: Partial<Tool> = {}): Tool {
	return defineTool({ name, description: name, parameters: Parameters, execute, ...extra });
}

/** Returns `echo <text>` and counts its runs. */
export function echoTool(extra: Partial<Tool> = {}) {
	const state = { runs: 0 };
	const registration = tool(
		"echo",
		async (args) => {
			state.runs++;
			return { output: [{ type: "text", text: `echo ${args.text ?? ""}` }] };
		},
		extra,
	);
	return { registration, state };
}

export function call(name: string, args: Record<string, string> = {}, id = "c1"): AssistantMessage {
	return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
}

export const DONE = fauxAssistantMessage([fauxText("done")]);

export function results(entries: readonly EntryRecord[]): ToolResultMessage[] {
	return entries.filter((entry) => ToolResultEntry.is(entry)).map((entry) => entry.model![0] as ToolResultMessage);
}

/** The text of a result message. */
export function text(result: ToolResultMessage | undefined): string {
	if (result === undefined) return "";
	return result.content.map((item) => (item.type === "text" ? item.text : "")).join("|");
}

/** The value a schema-less nested call gives programs, when it is text. */
export function nestedText(result: NestedToolExecutionResult | undefined): string {
	return typeof result?.structuredOutput === "string" ? result.structuredOutput : "";
}

export async function toolTasks(harness: Harness) {
	return (await harness.commit((tx) => tx.scanTasks({ kind: ToolTask.definition.name }, 100), context)).items;
}

export async function runOnce(setup: ChatSetup, responses: AssistantMessage[]) {
	setup.faux.setResponses(responses);
	const { harness, root } = await openChat(new MemoryStorage(), setup);
	const settled = await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
	return { harness, root, status: settled.status, entries: await allEntries(root) };
}

export const directories = new Set<string>();

afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});
