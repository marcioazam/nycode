/**
 * Circuit breaker for threshold auto-compaction (ZCode audit finding 07).
 *
 * Problem: when the fixed prefix plus one or two large tool outputs refill the window right after a
 * compaction, the threshold check fires again on the next turn: compact, one tool call, compact, ...
 * Each cycle pays a full summary call and degrades the history. A summarizer that keeps failing loops
 * the same way.
 *
 * The breaker counts tool turns between automatic compactions and consecutive failures. It blocks
 * threshold compaction after MAX_CONSECUTIVE_RAPID_REFILLS compactions in a row that each followed
 * fewer than RAPID_REFILL_TOOL_TURN_THRESHOLD tool turns, or after MAX_CONSECUTIVE_FAILURES failed
 * automatic compactions. Overflow recovery keeps its own one-attempt guard and is not gated here.
 * In-memory only: a manual compaction or tree navigation resets it.
 */

export const RAPID_REFILL_TOOL_TURN_THRESHOLD = 3;
export const MAX_CONSECUTIVE_RAPID_REFILLS = 3;
export const MAX_CONSECUTIVE_FAILURES = 3;

/** Whether the next threshold compaction may run, or why it is blocked. */
export type AutoCompactDecision =
	| { kind: "allow"; consecutiveRapidRefills: number }
	| { kind: "block"; cause: "rapid_refill" | "failures"; message: string };

/** Whether the breaker is enabled: `NYCODE_AUTOCOMPACT_BREAKER=1` (default off until evaluated). */
export function isAutoCompactBreakerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.NYCODE_AUTOCOMPACT_BREAKER === "1";
}

/** Tracks auto-compaction cycles of one session and decides whether threshold compaction may run. */
export class AutoCompactBreaker {
	private toolTurnsSinceCompact = 0;
	private consecutiveRapidRefills = 0;
	private consecutiveFailures = 0;
	private compactedSinceReset = false;
	private blockReported = false;

	/** Count one finished turn that executed at least one tool. */
	recordToolTurn(): void {
		this.toolTurnsSinceCompact++;
	}

	/** Decide whether a threshold compaction may start now. */
	evaluate(): AutoCompactDecision {
		if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
			return {
				kind: "block",
				cause: "failures",
				message: `Auto-compaction paused after ${this.consecutiveFailures} consecutive failures. Run /compact manually or switch to a larger-context model.`,
			};
		}
		const rapid = this.compactedSinceReset && this.toolTurnsSinceCompact < RAPID_REFILL_TOOL_TURN_THRESHOLD;
		const consecutiveRapidRefills = rapid ? this.consecutiveRapidRefills + 1 : 0;
		if (consecutiveRapidRefills >= MAX_CONSECUTIVE_RAPID_REFILLS) {
			return {
				kind: "block",
				cause: "rapid_refill",
				message: `Auto-compaction paused: context refilled within ${RAPID_REFILL_TOOL_TURN_THRESHOLD} tool turns after ${MAX_CONSECUTIVE_RAPID_REFILLS} consecutive compactions. Reduce fixed context (AGENTS.md, large tool outputs), run /compact manually, or switch to a larger-context model.`,
			};
		}
		return { kind: "allow", consecutiveRapidRefills };
	}

	/**
	 * Whether a block should be reported now. A blocked breaker is checked on every turn; the user
	 * sees one error per blocked state, not one per turn.
	 */
	shouldReportBlock(): boolean {
		if (this.blockReported) return false;
		this.blockReported = true;
		return true;
	}

	/** Record a successful automatic compaction allowed by `decision`. */
	recordSuccess(decision: Extract<AutoCompactDecision, { kind: "allow" }>): void {
		this.consecutiveRapidRefills = decision.consecutiveRapidRefills;
		this.toolTurnsSinceCompact = 0;
		this.consecutiveFailures = 0;
		this.compactedSinceReset = true;
	}

	/** Record a failed automatic compaction (aborts and extension cancellations are not failures). */
	recordFailure(): void {
		this.consecutiveFailures++;
	}

	/** Forget all cycles: manual compaction, tree navigation. */
	reset(): void {
		this.toolTurnsSinceCompact = 0;
		this.consecutiveRapidRefills = 0;
		this.consecutiveFailures = 0;
		this.compactedSinceReset = false;
		this.blockReported = false;
	}
}
