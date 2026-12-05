import type { ModelThinkingLevel } from "../providers/models/model-schema.ts";
import type { Api, Model } from "../types/model-types.ts";

const EXTENDED_THINKING_LEVELS: ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function getSupportedThinkingLevels<TApi extends Api>(model: Model<TApi>): ModelThinkingLevel[] {
	if (!model.reasoning) return ["off"];

	return EXTENDED_THINKING_LEVELS.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

export function clampThinkingLevel<TApi extends Api>(
	model: Model<TApi>,
	level: ModelThinkingLevel,
): ModelThinkingLevel {
	const availableLevels = getSupportedThinkingLevels(model);
	if (availableLevels.includes(level)) return level;

	const requestedIndex = EXTENDED_THINKING_LEVELS.indexOf(level);
	if (requestedIndex === -1) return availableLevels[0] ?? "off";

	const above = EXTENDED_THINKING_LEVELS.slice(requestedIndex);
	const below = EXTENDED_THINKING_LEVELS.slice(0, requestedIndex).reverse();
	const nearest = [...above, ...below].find((candidate) => availableLevels.includes(candidate));
	if (nearest !== undefined) return nearest;
	return availableLevels[0] ?? "off";
}
