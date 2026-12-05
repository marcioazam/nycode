import type { Usage } from "@nycode/ai/compat";

export type CompactionQueuedMessage = {
	text: string;
	mode: "steer" | "followUp";
};

export type CompactionCostNotice = {
	type: "compaction_cost";
	kind: "compaction" | "branch_summary";
	usage: Usage;
};
