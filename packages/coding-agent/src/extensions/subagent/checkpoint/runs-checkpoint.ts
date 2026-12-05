// Post-compaction checkpoint: lists the background subagents still running so the coordinator does not
// launch duplicates or assume they died. Compaction collapses the transcript into a summary, which
// is written by the model from the old transcript and can miss runs still working, so the live list follows it.
import { sanitizeInline } from "../../../core/tools/renderers/format.ts";
import type { ActiveRun } from "./active-runs.ts";

const MAX_LISTED = 20;
const MAX_TASK_CHARS = 120;
const SUBAGENTS_TAG_RE = /<(\/?subagents\b)/gi;

function sanitizeCheckpointField(value: string): string {
	return sanitizeInline(value).replace(/\s+/g, " ").replace(SUBAGENTS_TAG_RE, "&lt;$1").trim();
}

/** The checkpoint text, or undefined when no run is active. */
export function buildRunsCheckpoint(runs: ActiveRun[]): string | undefined {
	if (runs.length === 0) return undefined;
	const lines = runs.slice(0, MAX_LISTED).map((run) => {
		const id = sanitizeCheckpointField(run.id);
		const agent = sanitizeCheckpointField(run.agent);
		const task = sanitizeCheckpointField(run.task);
		const cut = task.length > MAX_TASK_CHARS ? `${task.slice(0, MAX_TASK_CHARS - 1)}…` : task;
		return `- ${id} · ${agent} · running · ${cut}`;
	});
	if (runs.length > MAX_LISTED) lines.push(`- … and ${runs.length - MAX_LISTED} more`);
	return [
		"<subagents>",
		...lines,
		"</subagents>",
		"This list of running subagents is newer than the compaction summary above; if they disagree, trust this list.",
		"Each run reports its own result when it finishes: do not start the same work again.",
	].join("\n");
}
