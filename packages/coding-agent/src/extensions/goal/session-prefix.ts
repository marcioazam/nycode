/**
 * /goal judged inside the session's own request (`experimental.goalSessionJudge`, OpenCode audit finding 07).
 *
 * Problem: the small-model evaluator re-renders the whole transcript as new input on every check. Example: a
 * 150k-token session pays 25k-100k uncached tokens per check and the judge sees tool results cut to 6,000 chars.
 * Solution: send the session's own messages (system prompt and tool declarations included, as the session sends
 * them) plus the judge's question as the last user turn, so the provider reads the cached prefix and the judge sees
 * every result in full. The verdict comes back as text in the format `parseVerdict` reads. A tool call, an unreadable
 * reply or any failure (a context overflow included) returns undefined and the caller judges with the small model.
 */

import { filterProviderReplayMessages } from "@nycode/agent-core";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { convertToLlm } from "../../core/session/messages.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { type GoalVerdict, parseVerdict, sessionJudgePrompt } from "../_shared/goal/goal-evaluator.ts";
import { completeInSession, modelOutputLimit } from "../_shared/model/model-complete.ts";
import { type ActiveGoal, type TokenUsage, usageTokens } from "./session.ts";

/** Whether the judge rides the session's cached prefix: `experimental.goalSessionJudge`. */
export function sessionJudgeEnabled(nycode: ExtensionAPI): boolean {
	return experimentalEnabled(nycode.getSettings(), process.env, "goalSessionJudge");
}

/**
 * The session model's verdict on `active`, or undefined when the small-model judge must decide. The request
 * keeps the session's thinking level and sets no `toolChoice`: Anthropic keys the messages cache on both.
 * An abort by the user propagates; the evaluation deadline does not, so a slow session model falls back.
 */
export async function judgeInSession(
	nycode: ExtensionAPI,
	ctx: ExtensionContext,
	active: ActiveGoal,
	signal: AbortSignal,
): Promise<GoalVerdict | undefined> {
	const model = ctx.model;
	if (!model) return undefined;
	const messages = filterProviderReplayMessages(convertToLlm(ctx.sessionManager.buildSessionProjection().messages));
	const level = nycode.getThinkingLevel();
	const progress = { turn: active.iterations + 1, elapsedMs: Date.now() - active.setAt };
	try {
		const maxTokens = modelOutputLimit(model);
		const reasoning = model.reasoning && level !== "off" ? level : undefined;
		const reply = await completeInSession(model, messages, sessionJudgePrompt(active.condition, progress), {
			registry: ctx.modelRegistry,
			signal,
			sessionId: ctx.sessionManager.getSessionId(),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			...(reasoning !== undefined ? { reasoning } : {}),
		});
		nycode.appendUsage?.("goal", model.provider, model.id, reply.usage);
		active.evaluatorTokens += usageTokens(reply.usage as TokenUsage);
		return reply.toolCalled ? undefined : parseVerdict(reply.text);
	} catch (error) {
		if (ctx.signal?.aborted) throw error;
		return undefined;
	}
}
