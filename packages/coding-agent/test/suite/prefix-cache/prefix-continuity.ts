/**
 * Offline prompt-cache prefix continuity verifier (Achado 02).
 *
 * Inspects consecutive `TranscriptContext` snapshots sent to the provider stream function
 * across a multi-turn session and verifies that outside authorized reset boundaries
 * (`compaction`, `/model`, explicit `context_edit`), every message in `req[i].messages`
 * remains byte-identical at the same index in `req[i + 1].messages` (allowing only
 * append-only trailing content on the final `user` message when applicable).
 */

import type { Message, TranscriptContext } from "@nycode/ai";

export interface PrefixContinuityOptions {
	/** Request indices `j` (comparing `j - 1 -> j`) where a prefix reset is authorized (e.g. compaction). */
	allowedResetIndices?: ReadonlySet<number>;
}

export interface PrefixContinuityViolation {
	fromRequestIndex: number;
	toRequestIndex: number;
	reason: string;
}

function normalizeMessageForPrefixCheck(message: Message): unknown {
	if (message.role === "system") {
		return {
			role: "system",
			content: message.content,
			sections: message.sections,
			toolsAdded: message.toolsAdded,
			toolsRemoved: message.toolsRemoved,
		};
	}
	if (message.role === "user") {
		return {
			role: "user",
			content: message.content,
		};
	}
	if (message.role === "assistant") {
		return {
			role: "assistant",
			content: message.content,
		};
	}
	return {
		role: "toolResult",
		toolCallId: message.toolCallId,
		toolName: message.toolName,
		content: message.content,
		isError: message.isError,
	};
}

function isTrailingUserAppend(prev: Message, next: Message): boolean {
	if (prev.role !== "user" || next.role !== "user") return false;
	if (typeof prev.content === "string" && typeof next.content === "string") {
		return next.content.startsWith(prev.content);
	}
	if (Array.isArray(prev.content) && Array.isArray(next.content)) {
		if (next.content.length < prev.content.length) return false;
		return prev.content.every((part, idx) => JSON.stringify(part) === JSON.stringify(next.content[idx]));
	}
	return false;
}

export function isPromptPrefixAppendOnly(
	previous: TranscriptContext,
	next: TranscriptContext,
): PrefixContinuityViolation["reason"] | null {
	const prevTools = JSON.stringify((previous as { tools?: unknown }).tools ?? []);
	const nextTools = JSON.stringify((next as { tools?: unknown }).tools ?? []);
	if (prevTools !== nextTools) {
		return "top-level tools[] mutated between consecutive requests";
	}
	if (
		((previous as { systemPrompt?: string }).systemPrompt ?? "") !==
		((next as { systemPrompt?: string }).systemPrompt ?? "")
	) {
		return "top-level systemPrompt mutated between consecutive requests";
	}
	if (next.messages.length < previous.messages.length) {
		return `message count shrank from ${previous.messages.length} to ${next.messages.length} outside authorized compaction`;
	}

	for (let i = 0; i < previous.messages.length; i++) {
		const prevMsg = previous.messages[i]!;
		const nextMsg = next.messages[i]!;
		const prevJson = JSON.stringify(normalizeMessageForPrefixCheck(prevMsg));
		const nextJson = JSON.stringify(normalizeMessageForPrefixCheck(nextMsg));
		if (prevJson === nextJson) continue;
		if (i === previous.messages.length - 1 && isTrailingUserAppend(prevMsg, nextMsg)) continue;
		return `message[${i}] (role=${prevMsg.role} -> ${nextMsg.role}) mutated between consecutive requests`;
	}
	return null;
}

export function checkPromptTrajectoryContinuity(
	requests: readonly TranscriptContext[],
	options: PrefixContinuityOptions = {},
): PrefixContinuityViolation[] {
	const violations: PrefixContinuityViolation[] = [];
	const allowed = options.allowedResetIndices ?? new Set<number>();

	for (let j = 1; j < requests.length; j++) {
		if (allowed.has(j)) continue;
		const reason = isPromptPrefixAppendOnly(requests[j - 1]!, requests[j]!);
		if (reason !== null) {
			violations.push({
				fromRequestIndex: j - 1,
				toRequestIndex: j,
				reason,
			});
		}
	}
	return violations;
}

export function assertPromptPrefixAppendOnly(
	requests: readonly TranscriptContext[],
	options: PrefixContinuityOptions = {},
): void {
	const violations = checkPromptTrajectoryContinuity(requests, options);
	if (violations.length > 0) {
		const formatted = violations
			.map((v) => `req[${v.fromRequestIndex}] -> req[${v.toRequestIndex}]: ${v.reason}`)
			.join("\n");
		throw new Error(`Prompt cache prefix continuity violated:\n${formatted}`);
	}
}
