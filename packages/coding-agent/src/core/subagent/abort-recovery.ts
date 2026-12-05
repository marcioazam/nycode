// Whether a child that stopped on an aborted turn gets one more try. A child has no user to press Esc, so an aborted
// last turn with nothing in it came from the provider stream or a compaction, and one resume usually finishes the
// task. A turn with tool calls still open, one with an answer or a second attempt never resume. The
// parent's cancel and a fleet stop never reach here (shouldRespawn returns first), and the lane budget is claimed
// after this plan, because claiming spends it.

/** What the planner looks at. */
export interface AbortRecoveryInput {
	readonly hasOpenToolCalls: boolean;
	readonly hasAssistantText: boolean;
	readonly recoveryAttempts: number;
}

/** The decision, with the reason shown in the run's history. */
export type AbortRecoveryPlan =
	| { readonly kind: "recover"; readonly reason: string }
	| { readonly kind: "skip"; readonly reason: string };

/** At most one resume per run. */
export const MAX_ABORT_RECOVERIES = 1;

/** One resume for an empty provider or compaction abort; every other case keeps the stop. */
export function planAbortRecovery(input: AbortRecoveryInput): AbortRecoveryPlan {
	// a tool call may have run its side effect: resuming could repeat it
	if (input.hasOpenToolCalls) return { kind: "skip", reason: "tool calls still open" };
	if (input.hasAssistantText) return { kind: "skip", reason: "the turn already has an answer" };
	if (input.recoveryAttempts >= MAX_ABORT_RECOVERIES) return { kind: "skip", reason: "already resumed once" };
	return { kind: "recover", reason: "aborted turn with no output (provider stream or compaction)" };
}

/** A message block as the planner reads it. */
interface Block {
	type?: string;
	text?: string;
}

/** A message as the planner reads it. */
export interface PlannedMessage {
	role?: string;
	content?: unknown;
}

const blocks = (m: PlannedMessage): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : []);

/** The planner's input for an aborted child: `messages` are this attempt's, `last` its last assistant message. */
export function abortRecoveryInput(
	messages: readonly PlannedMessage[],
	last: PlannedMessage,
	attempts: number,
): AbortRecoveryInput {
	const calls = blocks(last).filter((b) => b.type === "toolCall").length;
	const lastIdx = messages.lastIndexOf(last);
	const results = lastIdx < 0 ? 0 : messages.slice(lastIdx + 1).filter((m) => m.role === "toolResult").length;
	return {
		hasOpenToolCalls: calls > results,
		hasAssistantText: blocks(last).some((b) => b.type === "text" && (b.text ?? "").trim() !== ""),
		recoveryAttempts: attempts,
	};
}
