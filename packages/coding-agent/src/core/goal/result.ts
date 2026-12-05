/**
 * How a `/goal` ended, read from the goal's own transcript messages, for the exit code of `nycode -p "/goal ..."`.
 * Exit codes: met 0, impossible 3, budget or time exhausted 6; a paused goal (still set) keeps the run's code.
 */

/** Custom message type the goal's transcript lines (kickoff, verdicts, check-ins) carry. */
export const GOAL_MESSAGE = "goal";

export type GoalResultState = "met" | "impossible" | "budget" | "paused";

export interface GoalResult {
	state: GoalResultState;
	/** Turns the evaluator judged. */
	iterations: number;
}

export const GOAL_IMPOSSIBLE_EXIT_CODE = 3;
export const GOAL_BUDGET_EXIT_CODE = 6;

interface TranscriptMessage {
	role: string;
	customType?: string;
	details?: unknown;
}

function readFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readSummaryIterations(details: Record<string, unknown>): number {
	const summary = details.summary;
	if (typeof summary !== "object" || summary === null || !("iterations" in summary)) return 0;
	return readFiniteNumber(summary.iterations) ?? 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** The last goal outcome in `messages`; undefined when no goal was set or it was cleared. */
export function goalResultFromMessages(messages: readonly TranscriptMessage[]): GoalResult | undefined {
	let result: GoalResult | undefined;
	for (const message of messages) {
		if (message.role !== "custom" || message.customType !== GOAL_MESSAGE) continue;
		const details = asRecord(message.details);
		const kind = typeof details?.kind === "string" ? details.kind : undefined;
		if (!details || !kind) continue;
		switch (kind) {
			case "set":
				result = { state: "paused", iterations: 0 };
				break;
			case "not_met":
				if (result?.state === "paused") {
					result = { state: "paused", iterations: readFiniteNumber(details.turn) ?? result.iterations };
				}
				break;
			case "achieved":
				result = { state: "met", iterations: readSummaryIterations(details) };
				break;
			case "failed":
				result = {
					state: details.cause === "budget" ? "budget" : "impossible",
					iterations: readSummaryIterations(details),
				};
				break;
			case "cleared":
				result = undefined;
				break;
		}
	}
	return result;
}

export function goalExitCode(result: GoalResult): number {
	if (result.state === "impossible") return GOAL_IMPOSSIBLE_EXIT_CODE;
	if (result.state === "budget") return GOAL_BUDGET_EXIT_CODE;
	return 0;
}
