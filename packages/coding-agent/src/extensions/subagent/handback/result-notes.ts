/**
 * Notes appended to a finished child's output for the agent that launched it: the
 * structured output, a kept worktree, a respawn or kept session, and the partial-output
 * note of a maxTurns-capped run (with its transcript written to a temp JSONL).
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Message } from "@nycode/ai";
import type { SingleResult } from "../core/types.ts";
import type { AgentWorktree } from "../core/worktree.ts";
import { buildCappedRunSummary, tailCappedActions } from "../render/render.ts";

type AssistantMessage = Extract<Message, { role: "assistant" }>;

/** Append a note to the last assistant message that has text, the one getFinalOutput
 * returns, so the note rides the run's output instead of replacing it: a capped run
 * usually ends on a turn that only calls a tool. With no text anywhere, the last
 * assistant message carries it; with no assistant message, stderr. */
export function appendResultNote(result: SingleResult, note: string): void {
	const assistants = result.messages.filter((msg): msg is AssistantMessage => msg.role === "assistant").reverse();
	const target = assistants.find((msg) => msg.content.some((part) => part.type === "text")) ?? assistants[0];
	if (target) {
		target.content.push({ type: "text", text: note });
		return;
	}
	result.stderr = result.stderr ? `${result.stderr}\n${note}` : note;
}

/** Tell the parent where a kept worktree lives. */
export function appendWorktreeNote(result: SingleResult, worktree: AgentWorktree): void {
	appendResultNote(
		result,
		`[isolation: worktree kept at ${worktree.dir} (branch ${worktree.branch}); the agent's changes live there]`,
	);
}

/** The collected messages of a capped run as JSONL (one per line, mode 0o600) for
 * later diagnosis; the parent only gets a bounded summary. Never throws: a run's
 * output matters more than its transcript, so a write failure just drops the path. */
export function writeCappedTranscript(messages: Message[], runId: string): string | undefined {
	const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "run";
	const payload = `${messages.map((msg) => JSON.stringify(msg)).join("\n")}\n`;
	const tmp = os.tmpdir();
	const candidates = [
		path.join(tmp, `nycode-subagent-capped-${safeId}.jsonl`),
		path.join(tmp, `nycode-subagent-capped-${safeId}-${randomUUID().slice(0, 8)}.jsonl`),
	];
	for (const filePath of candidates) {
		try {
			fs.writeFileSync(filePath, payload, { encoding: "utf-8", mode: 0o600, flag: "wx" });
			return filePath;
		} catch (error) {
			if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") continue;
			return undefined;
		}
	}
	return undefined;
}

/** Claude marks a maxTurns-capped run's output as partial; the note rides the
 * final assistant message like the worktree note, so the parent model sees it
 * with the output. A no-op for uncapped runs. The note carries the run's last
 * tool calls: a capped run usually ends on tool-call-only turns, and without them
 * the parent reads a stale text (or nothing) and loses all trace of the work. */
export function appendPartialNote(result: SingleResult, runId: string): void {
	if (!result.partial) return;
	const { actions, lastTextBeforeActions } = tailCappedActions(result.messages);
	const transcriptPath = writeCappedTranscript(result.messages, runId);
	const summary = buildCappedRunSummary(actions, {
		lastTextBeforeActions,
		...(transcriptPath !== undefined ? { transcriptPath } : {}),
	});
	appendResultNote(
		result,
		`[Output is partial: the subagent stopped at its maxTurns limit.${summary ? `\n${summary}` : ""}]`,
	);
}
