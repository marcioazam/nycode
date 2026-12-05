// Warns the model when it repeats one tool call with identical arguments several times in a row.

import type { AgentLoopConfig, AgentToolCall } from "../types.ts";

/** Tools whose job is to be called again and again with the same arguments. */
const POLLING_TOOL_NAMES: ReadonlySet<string> = new Set(["wait", "sleep", "poll"]);

/** JSON text of `value` with object keys sorted and `undefined` properties dropped, so equal arguments compare equal. */
export function canonicalJsonString(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value) ?? "null";
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => canonicalJsonString(item)).join(",")}]`;
	}
	const properties = Object.entries(value)
		.filter(([, property]) => property !== undefined)
		// UTF-16 code unit order, the order of `Array.prototype.sort()` on the keys.
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${properties.map(([key, property]) => `${JSON.stringify(key)}:${canonicalJsonString(property)}`).join(",")}}`;
}

function isPollingCall(toolCall: AgentToolCall): boolean {
	if (POLLING_TOOL_NAMES.has(toolCall.name.toLowerCase())) return true;
	// A `subagent` status query is a poll too. The stream function is caller-supplied: tolerate a call without arguments.
	return toolCall.name === "subagent" && toolCall.arguments?.status === true;
}

/** Counts consecutive identical tool calls across the turns of one loop run. */
export class RepeatedToolCallMonitor {
	private readonly threshold: number;
	private readonly maxWarnings: number;
	private lastSignature: string | undefined;
	private streak = 0;
	private warningsEmitted = 0;

	constructor(settings: Pick<AgentLoopConfig, "loopWarningThreshold" | "maxLoopWarnings">) {
		this.threshold = Math.max(2, settings.loopWarningThreshold ?? 3);
		this.maxWarnings = Math.max(0, settings.maxLoopWarnings ?? 3);
	}

	/** Record the tool calls of one assistant message; returns the warning to attach to a result, by tool call id. */
	observe(toolCalls: readonly AgentToolCall[]): Map<string, string> {
		const warningsById = new Map<string, string>();
		for (const toolCall of toolCalls) {
			if (isPollingCall(toolCall)) {
				this.lastSignature = undefined;
				this.streak = 0;
				continue;
			}
			const signature = `${toolCall.name}:${canonicalJsonString(toolCall.arguments ?? {})}`;
			if (signature === this.lastSignature) {
				this.streak++;
			} else {
				this.lastSignature = signature;
				this.streak = 1;
			}
			if (this.streak >= this.threshold && this.warningsEmitted < this.maxWarnings) {
				this.warningsEmitted++;
				warningsById.set(
					toolCall.id,
					`<system-reminder>Repeated identical tool call "${toolCall.name}" (${this.streak}x in a row with identical arguments). Verify whether state changed or adjust your strategy instead of repeating the same call.</system-reminder>`,
				);
			}
		}
		return warningsById;
	}
}
