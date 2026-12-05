// Prunes old tool results from model context without an LLM call: read-supersede (audit finding 8)
// and shake, which spills large old results to disk at the compaction threshold (audit finding 10).

import type { AgentMessage } from "@nycode/agent-core";
import type { ToolResultMessage } from "@nycode/ai";
import type { ReadRange } from "../../tools/read/read.ts";
import { estimateTokens } from "../estimation/message-tokens.ts";

/** What a superseded read shows the model instead of the stale file text. */
export const SUPERSEDED_NOTICE = "[Superseded: a later read of this file in this conversation covers these lines.]";

/** Idle time after which the provider's 5-minute message cache has expired, so pruning costs no cache write. */
export const READ_SUPERSEDE_IDLE_MS = 5 * 60 * 1000;

/** True when read-supersede is switched on (`NYCODE_READ_SUPERSEDE=1`, off by default until eval). */
export function readSupersedeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.NYCODE_READ_SUPERSEDE === "1";
}

/**
 * Older read results fully covered by a later, error-free read of the same file. Walks from the
 * newest message back, so the most recent copy of every line always stays.
 */
export function findSupersededReads(messages: readonly AgentMessage[]): ToolResultMessage[] {
	const laterRanges = new Map<string, ReadRange[]>();
	const superseded: ToolResultMessage[] = [];
	for (const message of messages.toReversed()) {
		if (message.role !== "toolResult" || message.toolName !== "read" || message.isError) continue;
		const range = (message.details as { range?: ReadRange } | undefined)?.range;
		if (!range || isNotice(message)) continue;
		const later = laterRanges.get(range.absolutePath) ?? [];
		if (later.some((r) => r.startLine <= range.startLine && r.endLine >= range.endLine)) {
			superseded.push(message);
			continue;
		}
		later.push(range);
		laterRanges.set(range.absolutePath, later);
	}
	return superseded;
}

/**
 * Whether pruning now pays off: either the message cache has expired (idle), or the tokens removed
 * from every later request outweigh rewriting the suffix after the earliest pruned result once.
 */
export function shouldPruneReads(
	messages: readonly AgentMessage[],
	superseded: readonly ToolResultMessage[],
	now: number,
): boolean {
	if (superseded.length === 0) return false;
	const lastAssistant = messages.findLast((m) => m.role === "assistant");
	if (!lastAssistant || now - lastAssistant.timestamp >= READ_SUPERSEDE_IDLE_MS) return true;
	const targets = new Set<AgentMessage>(superseded);
	const earliest = messages.findIndex((m) => targets.has(m));
	if (earliest === -1) return false;
	const savedTokens = superseded.reduce((sum, m) => sum + estimateTokens(m), 0);
	const suffixTokens = messages.slice(earliest + 1).reduce((sum, m) => sum + estimateTokens(m), 0);
	return savedTokens >= suffixTokens;
}

/** Smallest old tool result (estimated tokens) that shake spills to disk. */
export const SHAKE_MIN_TOKENS = 1500;

/** True when shake runs before LLM compaction (`NYCODE_SHAKE=1`, off by default until eval). */
export function shakeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.NYCODE_SHAKE === "1";
}

/**
 * Text-only tool results of at least {@link SHAKE_MIN_TOKENS} that lie before the newest
 * `keepRecentTokens` of the conversation: the ones compaction would summarize away anyway.
 */
export function findShakeTargets(messages: readonly AgentMessage[], keepRecentTokens: number): ToolResultMessage[] {
	let recent = 0;
	let boundary = messages.length;
	while (boundary > 0 && recent < keepRecentTokens) {
		boundary--;
		const message = messages[boundary];
		if (message) recent += estimateTokens(message);
	}
	const targets: ToolResultMessage[] = [];
	for (const message of messages.slice(0, boundary)) {
		if (message.role !== "toolResult" || isNotice(message) || isShakeNotice(message)) continue;
		if (!message.content.every((block) => block.type === "text")) continue;
		if (estimateTokens(message) >= SHAKE_MIN_TOKENS) targets.push(message);
	}
	return targets;
}

/** The text of a tool result, as spilled to disk. */
export function toolResultText(message: ToolResultMessage): string {
	return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

const SHAKE_NOTICE_PREFIX = "[Old tool output moved out of context";

/** What a shaken result shows the model: its size and where the full text is. */
export function shakeNotice(tokens: number, path: string): string {
	return `${SHAKE_NOTICE_PREFIX} (~${tokens} tokens). Full text: ${path} — read it if you need it again.]`;
}

function isShakeNotice(message: ToolResultMessage): boolean {
	const first = message.content[0];
	return message.content.length === 1 && first?.type === "text" && first.text.startsWith(SHAKE_NOTICE_PREFIX);
}

function isNotice(message: ToolResultMessage): boolean {
	const first = message.content[0];
	return message.content.length === 1 && first?.type === "text" && first.text === SUPERSEDED_NOTICE;
}
