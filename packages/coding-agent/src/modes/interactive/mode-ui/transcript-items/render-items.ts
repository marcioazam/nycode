import type { AgentMessage } from "@nycode/agent-core";
import type { SessionEntry } from "../../../../core/session/session-manager.ts";
import type { CompactionCostNotice } from "./compaction-types.ts";

export type RenderSessionItem =
	| AgentMessage
	| Extract<SessionEntry, { type: "custom" | "usage" }>
	| CompactionCostNotice;

// The `in` checks below tell AgentMessage (discriminated by `role`, no `type`) from session entries and cost notices
// (discriminated by `type`). Session entries are a stored format, so a tagged union would be a format change.
export function isCustomSessionEntry(item: RenderSessionItem): item is Extract<SessionEntry, { type: "custom" }> {
	return "type" in item && item.type === "custom";
}

export function isCompactionCostNotice(item: RenderSessionItem): item is CompactionCostNotice {
	return "type" in item && item.type === "compaction_cost";
}

export function isUsageSessionEntry(item: RenderSessionItem): item is Extract<SessionEntry, { type: "usage" }> {
	return "type" in item && item.type === "usage";
}
