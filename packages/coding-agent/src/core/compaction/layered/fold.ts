// Tier-1 fold (experimental.layeredCompaction, audit finding 12): before the context reaches the compaction threshold,
// the oldest whole turns are folded into one summary block through context edits (the first message of the range is
// replaced by the block, the rest omitted), with the originals archived. The first user message and the recent turns
// stay as they are, a turn is never split (a tool call and its result fold together), and a fold is planned only when
// it frees enough tokens; at the threshold the global compaction takes over.
import type { AgentMessage } from "@nycode/agent-core";
import type { ProjectedSessionEntry } from "../../session/session-manager.ts";

export const FOLD_TRIGGER_RATIO = 0.6;
export const FOLD_MIN_TOKENS = 8_000;
export const FOLD_KEEP_RECENT_TOKENS = 20_000;
export const FOLD_MARKER = "[Folded block";

export type FoldDecision =
	| { kind: "skip"; reason: "below_growth_threshold" | "protected_window" }
	| { kind: "fold"; entryIds: string[]; messages: AgentMessage[]; estimatedTokens: number }
	| { kind: "escalate_global_compaction"; reason: "context_pressure" };

/** What the planner needs about the context: its size, the compaction threshold and a token estimate per message. */
export interface FoldInput {
	entries: readonly ProjectedSessionEntry[];
	contextTokens: number;
	/** Tokens at which the global compaction triggers (context window minus its reserve). */
	thresholdTokens: number;
	estimate(message: AgentMessage): number;
}

/** The turns to fold now, or why not. */
export function planFold(input: FoldInput): FoldDecision {
	if (input.contextTokens >= input.thresholdTokens)
		return { kind: "escalate_global_compaction", reason: "context_pressure" };
	if (input.contextTokens < input.thresholdTokens * FOLD_TRIGGER_RATIO)
		return { kind: "skip", reason: "below_growth_threshold" };
	const turns = turnsOf(input.entries);
	// Turn 0 holds the first user message; the recent turns stay raw.
	let keptTokens = 0;
	let end = turns.length;
	while (end > 1 && keptTokens < FOLD_KEEP_RECENT_TOKENS) {
		end--;
		keptTokens += tokensOf(turns[end] ?? [], input.estimate);
	}
	const foldable = turns.slice(1, end).filter((turn) => !isFolded(turn));
	const entries = foldable.flat();
	const estimatedTokens = tokensOf(foldable, input.estimate);
	if (entries.length === 0 || estimatedTokens < FOLD_MIN_TOKENS) return { kind: "skip", reason: "protected_window" };
	return {
		kind: "fold",
		entryIds: entries.map((entry) => entry.sourceEntry.id),
		messages: entries.flatMap((entry) => entry.messages),
		estimatedTokens,
	};
}

/** The message entries grouped by turn: a turn starts at each user message. */
function turnsOf(entries: readonly ProjectedSessionEntry[]): ProjectedSessionEntry[][] {
	const turns: ProjectedSessionEntry[][] = [];
	for (const entry of entries) {
		if (entry.sourceEntry.type !== "message" || entry.messages.length === 0) continue;
		const startsTurn = entry.messages.some((message) => message.role === "user");
		const current = turns.at(-1);
		if (startsTurn || !current) turns.push([entry]);
		else current.push(entry);
	}
	return turns;
}

const tokensOf = (
	turns: readonly ProjectedSessionEntry[] | readonly ProjectedSessionEntry[][],
	estimate: (m: AgentMessage) => number,
): number =>
	turns.flat().reduce((sum, entry) => sum + entry.messages.reduce((n, message) => n + estimate(message), 0), 0);

/** A turn already replaced by a fold block is not folded again (the global compaction summarizes it later). */
function isFolded(turn: readonly ProjectedSessionEntry[]): boolean {
	return turn.some((entry) =>
		entry.messages.some(
			(message) =>
				message.role === "user" &&
				Array.isArray(message.content) &&
				message.content.some((block) => block.type === "text" && block.text.startsWith(FOLD_MARKER)),
		),
	);
}

/** The text that replaces the first message of a folded range. */
export function foldBlockText(foldId: string | undefined, summary: string): string {
	const archived = foldId
		? ` The original messages are archived as block ${foldId} (compaction_archive).`
		: " The original messages were not archived.";
	return `${FOLD_MARKER}: earlier turns, summarized.${archived}]\n\n${summary}`;
}
