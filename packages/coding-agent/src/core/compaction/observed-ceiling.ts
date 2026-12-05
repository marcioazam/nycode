// nycode: K12 learned context ceiling. A provider can reject a request below the window its catalog declares.
// The rejected request's token count is stored as a `custom` session entry per provider/model; the compaction
// threshold then uses min(declared window, ceiling), so the next request compacts instead of overflowing again.
import type { SessionEntry } from "../session/session-manager.ts";

export const OBSERVED_CEILING_ENTRY = "nycode.observed-context-ceiling";

export interface ObservedCeilingData {
	provider: string;
	modelId: string;
	tokens: number;
}

/** Latest ceiling a branch stores for `provider/modelId`; a lower observation replaces a higher one when recorded. */
export function getObservedCeiling(
	branch: readonly SessionEntry[],
	provider: string,
	modelId: string,
): number | undefined {
	for (const entry of branch.toReversed()) {
		if (entry.type !== "custom" || entry.customType !== OBSERVED_CEILING_ENTRY) continue;
		const data = entry.data as ObservedCeilingData | undefined;
		if (data?.provider === provider && data.modelId === modelId && data.tokens > 0) return data.tokens;
	}
	return undefined;
}

/** The ceiling entry to append for a rejected request of `tokens`, or undefined when it teaches nothing new. */
export function planObservedCeiling(
	branch: readonly SessionEntry[],
	model: { provider: string; id: string; contextWindow: number },
	tokens: number,
): ObservedCeilingData | undefined {
	const floored = Math.floor(tokens);
	if (!Number.isFinite(floored) || floored <= 0 || floored >= model.contextWindow) return undefined;
	const known = getObservedCeiling(branch, model.provider, model.id);
	if (known !== undefined && known <= floored) return undefined;
	return { provider: model.provider, modelId: model.id, tokens: floored };
}

/** The window the threshold check measures against: the declared one, lowered by an observed ceiling. */
export function effectiveContextWindow(
	branch: readonly SessionEntry[],
	model: { provider: string; id: string; contextWindow: number },
): number {
	const observed = getObservedCeiling(branch, model.provider, model.id);
	return observed === undefined ? model.contextWindow : Math.min(model.contextWindow, observed);
}
