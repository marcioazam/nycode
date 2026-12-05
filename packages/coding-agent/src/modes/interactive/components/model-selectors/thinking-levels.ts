import type { ThinkingLevel } from "@nycode/agent-core";

/** What each thinking level means, shown by the thinking pickers. */
export const THINKING_LEVEL_DESCRIPTIONS: Record<ThinkingLevel, string> = {
	off: "No reasoning",
	minimal: "Very brief reasoning (~1k tokens)",
	low: "Light reasoning (~2k tokens)",
	medium: "Moderate reasoning (~8k tokens)",
	high: "Deep reasoning (~16k tokens)",
	xhigh: "Extra-high reasoning (~32k tokens)",
	max: "Maximum reasoning",
};

/** Whether a picked value (a select list reports strings) is a thinking level. */
export const isThinkingLevel = (value: string): value is ThinkingLevel =>
	Object.hasOwn(THINKING_LEVEL_DESCRIPTIONS, value);
