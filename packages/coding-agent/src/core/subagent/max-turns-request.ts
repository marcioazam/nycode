// Puts the subagent max-turns summary step (max-turns-summary.ts) behind an existing prepareRequest.
import type { AgentRequestUpdate, PrepareRequest } from "@nycode/agent-core";
import type { MaxTurnsSummary } from "./max-turns-summary.ts";

/** `previous` followed by the summary step; the step sees the context and thinking level `previous` chose. */
export function chainMaxTurnsSummary(previous: PrepareRequest, summary: MaxTurnsSummary): PrepareRequest {
	return async (request, signal): Promise<AgentRequestUpdate | undefined> => {
		const update = (await previous(request, signal)) || undefined;
		const step = summary.prepare(update?.context ?? request.context, update?.thinkingLevel ?? request.thinkingLevel);
		return step ? { ...update, ...step } : update;
	};
}
