// Harness setup (removed after each test) and inbox helpers shared by the inbox tests of this directory.

import { rm } from "node:fs/promises";
import { type AssistantMessage, type FauxResponseStep, fauxAssistantMessage, fauxText, fauxToolCall } from "@nycode/ai";
import {
	type Conversation,
	defineTool,
	type EntryRecord,
	type Harness,
	InboxDoc,
	LiveDoc,
	type Submission,
	type SubmissionRecord,
	type ToolExecutionResult,
} from "@nycode/durable";
import { obj } from "@nycode/schema";
import { afterEach } from "vitest";
import { type ChatSetup, textOf, waitFor } from "../../../support/chat-support.ts";
import { addTool } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { aborted, type Deferred, deferred } from "../../../support/task-support.ts";

export const directories = new Set<string>();

afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

export function answer(text: string): AssistantMessage {
	return fauxAssistantMessage([fauxText(text)]);
}

/** A faux response held until `release` or cancellation; `reached` resolves when the request is sent. */
export function gated(message: AssistantMessage): {
	step: FauxResponseStep;
	reached: Promise<void>;
	release: () => void;
} {
	const reached = deferred();
	const gate = deferred();
	const step: FauxResponseStep = async (_request, options) => {
		reached.resolve();
		await Promise.race([gate.promise, aborted(options!.signal!)]);
		return message;
	};
	return { step, reached: reached.promise, release: () => gate.resolve() };
}

/** Register a `hold` tool whose calls wait for `gate` and then return `result`. */
export function holdTool(setup: ChatSetup, gate: Deferred, result: ToolExecutionResult = { output: [] }): void {
	addTool(
		setup.registry,
		defineTool({
			name: "hold",
			description: "Waits for the test",
			parameters: obj({}),
			execute: async () => {
				await gate.promise;
				return result;
			},
		}),
	);
}

/** A write that affects model context, so it queues while busy; a data-only write would be appended at once. */
export function queuedNote(text: string) {
	return { kind: "note", model: [{ role: "user", content: text, timestamp: 0 }] } as const;
}

/** A faux response that records the request's messages as `role:text` and answers `text`. */
export function recordRequest(requests: string[][], text: string): FauxResponseStep {
	return (request) => {
		requests.push(request.messages.map((message) => `${message.role}:${textOf(message) ?? ""}`));
		return answer(text);
	};
}

export const HOLD = fauxAssistantMessage([fauxToolCall("hold", {}, { id: "c1" })], { stopReason: "toolUse" });

export async function status(submission: Submission): Promise<SubmissionRecord> {
	return submission.status(context);
}

/** Kind and text of each entry, skipping system entries. */
export function transcript(entries: readonly EntryRecord[]): string[] {
	return entries
		.filter((entry) => entry.kind !== "nycode.system")
		.map((entry) => {
			const message = entry.model?.[0];
			const text = message?.role === "toolResult" ? undefined : textOf(message);
			return text === undefined ? entry.kind : `${entry.kind}:${text}`;
		});
}

export async function inbox(harness: Harness, root: Conversation) {
	return (await harness.snapshot(InboxDoc, root.id, context))!.items.map((item) => [item.id, item.mode]);
}

export async function toolRunning(harness: Harness, root: Conversation): Promise<void> {
	await waitFor(async () => (await harness.snapshot(LiveDoc, root.id, context))?.tools?.[0]?.status === "running");
}
