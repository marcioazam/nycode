// Child side of the subagent max-turns summary step (experimental.subagentMaxTurnsSummary).
// The parent passes NYCODE_SUBAGENT_MAX_TURNS=N and NYCODE_SUBAGENT_MAX_TURNS_SUMMARY=1 and kills the child after
// turn N+1; this module makes turn N+1 a tool-less summary turn. agent-session.ts calls `prepare` from prepareRequest
// and `guard` from beforeToolCall.
import type { AgentContext, AgentMessage, BeforeToolCallResult, ThinkingLevel } from "@nycode/agent-core";

export const MAX_TURNS_ENV = "NYCODE_SUBAGENT_MAX_TURNS";
export const MAX_TURNS_SUMMARY_ENV = "NYCODE_SUBAGENT_MAX_TURNS_SUMMARY";
export const TOOLS_DISABLED_REASON = "Tools are disabled after the maximum turns";

const SUMMARY_INSTRUCTION = [
	"You have used all the turns this task allows, so tools are now disabled. Reply with a final text summary only:",
	"1. Done: what you completed, with the files or results that matter.",
	"2. Pending: what is unfinished or unverified, and why.",
	"3. Next steps: what the caller should do to finish, in order.",
	"Be concrete and brief. Do not call any tool.",
].join("\n");

export interface MaxTurnsSummaryUpdate {
	context: AgentContext;
	/** "none" on the summary turn, so the provider cannot emit a tool call; absent otherwise. */
	toolChoice?: "none";
}

export interface MaxTurnsSummary {
	/** Counts one provider request. From turn N+1 on, appends the summary instruction; undefined before. */
	prepare(context: AgentContext, thinkingLevel: ThinkingLevel): MaxTurnsSummaryUpdate | undefined;
	/** Blocks every tool call once the summary turn has begun; undefined before. */
	guard(): BeforeToolCallResult | undefined;
}

/** The summary step for this process, or undefined when the parent did not ask for it. */
export function createMaxTurnsSummary(env: NodeJS.ProcessEnv = process.env): MaxTurnsSummary | undefined {
	if (env[MAX_TURNS_SUMMARY_ENV] !== "1") return undefined;
	const limit = Number(env[MAX_TURNS_ENV]);
	if (!Number.isInteger(limit) || limit < 1) return undefined;
	let turn = 0;
	return {
		prepare(context, thinkingLevel) {
			turn++;
			if (turn <= limit) return undefined;
			const instruction: AgentMessage = { role: "user", content: SUMMARY_INSTRUCTION, timestamp: Date.now() };
			// Anthropic rejects tool_choice "none" with thinking on: there the guard alone stops tool use.
			return {
				context: { ...context, messages: [...context.messages, instruction] },
				...(thinkingLevel === "off" ? { toolChoice: "none" as const } : {}),
			};
		},
		guard() {
			return turn > limit ? { block: true, reason: TOOLS_DISABLED_REASON } : undefined;
		},
	};
}
