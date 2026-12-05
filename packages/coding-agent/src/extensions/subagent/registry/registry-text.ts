/**
 * The text the subagent surfaces read out: a finished background run's notification,
 * the /tasks table and the /agents roster. No process state, no rendering widgets, so
 * each is a pure string function the tests can pin directly.
 */

import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";
import { capForContext } from "../../_shared/web/output-guard.ts";
import {
	allBackgroundRuns,
	type BackgroundRun,
	backgroundRun,
	backgroundStatusText,
	cancelBackgroundRun,
	MAX_BACKGROUND_RUNS,
	type ResumeBackgroundOptions,
	resumeBackgroundRun,
} from "../fleet/background.ts";
import { fleetStatusLines, sendEnabled, stopOwnRun } from "../fleet/source.ts";
import { currentFleetDir, readRecords, requestStop, undeliveredCount } from "../fleet/store.ts";
import type { LeadSendOutcome } from "../fleet/types.ts";
import { framedReport } from "../handback/index.ts";
import type { AgentConfig, AgentSource } from "./agents.ts";

/** AC4: messages sent with `send` that no turn of the run consumed; empty when none or when send is off. */
function undeliveredNote(id: string): string {
	const dir = currentFleetDir();
	const n = dir && sendEnabled() ? undeliveredCount(dir, id) : 0;
	return n > 0 ? `${n} message(s) sent with send were not delivered; resend with resume` : "";
}

export const CLOSING_TEXT_OMITTED = "Report already sent to you with team send; closing prose omitted.";

/** The completion notice a background run sends when it finishes. */
export function backgroundCompletionText(
	run: {
		id: string;
		agent: string;
		state: string;
		turns: number;
		output?: string;
		stderr?: string;
		partial?: boolean;
		partialSummary?: string;
		reportedToParent?: boolean;
	},
	userResume?: string,
): string {
	// The run already sent its report to this session with `team send`; repeating its closing prose costs tokens twice.
	const output =
		run.reportedToParent && run.state === "done" && !run.partial
			? CLOSING_TEXT_OMITTED
			: capForContext(framedReport(run.agent, run.output ?? "")) || "(no output)";
	// A child that dies at boot writes its reason only to stderr; without this the
	// notice reads "failed after 0 turns ... (no output)" with nothing to act on.
	const diagnostics = run.state === "failed" && run.stderr ? `\n\nstderr tail:\n${capForContext(run.stderr)}` : "";
	// Claude marks maxTurns-capped output as partial and notes the run can be
	// resumed to continue from where it stopped. The summary lists the run's last
	// tool calls: a capped run usually ends on tool-call-only turns, and the text
	// alone (often "(no output)") would lose all trace of the work.
	const partialNote = run.partial
		? `\n\n[Output is partial: the run stopped at its maxTurns limit. Resume it with {resume: "${run.id}", task: "..."} to continue.${run.partialSummary ? `\n${run.partialSummary}` : ""}]`
		: "";
	// A resume the user sent from the agent panel. Unexplained, the model distrusts a run it never resumed;
	// worded as the user's message alone, it repeats the work (seen live with Haiku): say it is a done report.
	const origin =
		userResume === undefined
			? ""
			: `Report only, no action needed: the user messaged this run from the agent panel, which resumed it, and that resumed run has finished. Do not resume or repeat it. The user's message to the run was: "${userResume.length > 500 ? `${userResume.slice(0, 500)}…` : userResume}"\n\n`;
	const undelivered = undeliveredNote(run.id);
	const undeliveredLine = undelivered ? `\n\n[${undelivered}]` : "";
	return `${origin}Background subagent run ${run.id} (${run.agent}) ${run.state} after ${run.turns} turns.\n\n${output}${diagnostics}${partialNote}${undeliveredLine}`;
}

/** What to tell the model about a send request. */
export function sendResultText(id: string, outcome: LeadSendOutcome): string {
	const text: Record<LeadSendOutcome, string> = {
		queued: `Message queued for run ${id}: it is delivered at the run's next turn boundary, not in the middle of a tool call.`,
		resumed: `Run ${id} had finished; resumed it with your message. A notification will arrive on completion.`,
		"not-running": `Run ${id} is not running, so send cannot reach it: use {resume: "${id}", task: "..."} for a finished background run, or start a new run.`,
		"not-delivered": `Run ${id} ended before it read your message and could not be resumed: start a new run.`,
		unknown: `Unknown run: ${id}.\n\n${statusWithFleet()}`,
		disabled: "send is disabled (NYCODE_SUBAGENT_SEND=0).",
		empty: "Pass task with send: the message needs text.",
		"too-long": "Message too long: send takes at most 4000 characters.",
		"not-owned": `Run ${id} was not started by this session: send only reaches your own runs.`,
		"run-limit": `Run ${id} already took 20 messages: use resume or start a new run.`,
		"process-limit": "This session already sent 60 messages with send.",
	};
	return text[outcome];
}

/** What to tell the model about a resume request. */
export function resumeResultText(
	id: string,
	task: string | undefined,
	onComplete: (run: {
		id: string;
		agent: string;
		state: string;
		turns: number;
		output?: string;
		stderr?: string;
	}) => void,
	onResumed?: (run: { id: string; agent: string }) => void,
	options?: ResumeBackgroundOptions,
): string {
	if (!task) return "Pass task with resume: the follow-up needs an instruction.";
	let routeNote: string | undefined;
	const outcome = resumeBackgroundRun(id, task, onComplete, {
		...options,
		onRouteNote: (note) => {
			routeNote = note;
			options?.onRouteNote?.(note);
		},
	});
	if (outcome === "resumed") {
		const run = backgroundRun(id);
		if (run) onResumed?.({ id: run.id, agent: run.agent });
		return `Resumed background run ${id} with the follow-up task; a notification will arrive on completion.${routeNote ? `\n${routeNote}` : ""}`;
	}
	if (outcome === "still-running") return `Background run ${id} is still running; wait for it or cancel it first.`;
	if (outcome === "at-capacity")
		return `Background run cap reached (${MAX_BACKGROUND_RUNS} concurrent); wait for a run to finish before resuming ${id}.`;
	if (outcome === "cwd-gone")
		return `Background run ${id} ran in a working directory that no longer exists (an isolation worktree is cleaned up after an unchanged run); start a new run instead.`;
	return `Unknown background run: ${id}.\n\n${backgroundStatusText()}`;
}

/** What to tell the model about a cancel request. */
export function cancelResultText(id: string): string {
	// The model's cancel records its origin like the fleet path does (stoppedBy 'agent', note to the run's output).
	const dir = currentFleetDir();
	if (dir && backgroundRun(id)?.state === "running") requestStop(dir, id, "agent");
	const outcome = cancelBackgroundRun(id);
	if (outcome === "cancelled") return `Cancelled background run ${id}.`;
	if (outcome === "not-running") return `Background run ${id} already finished; nothing to cancel.`;
	const fleet = stopOwnRun(id);
	if (fleet === "stopping") return `Stopped run ${id}.`;
	if (fleet === "not-running") return `Run ${id} already finished; nothing to cancel.`;
	return `Unknown background run: ${id}.\n\n${statusWithFleet()}`;
}

/** The registry status plus every other lane of the session (the calls auto-detached or moved with Ctrl+B, nested lanes, finished ones), which live outside the registry. */
export function statusWithFleet(): string {
	const lanes = fleetStatusLines();
	const registry = allBackgroundRuns().length > 0 ? backgroundStatusText() : "";
	const base =
		lanes.length > 0
			? [registry, `Agent lanes:\n${lanes.join("\n")}`].filter(Boolean).join("\n\n")
			: backgroundStatusText();
	const dir = currentFleetDir();
	if (!dir || !sendEnabled()) return base;
	const lost = readRecords(dir)
		.filter((rec) => rec.ownerPid === process.pid && rec.state !== "running")
		.map((rec) => ({ id: rec.id, note: undeliveredNote(rec.id) }))
		.filter((run) => run.note)
		.map((run) => `${run.id}: ${run.note}`);
	return lost.length > 0 ? `${base}\n\n${lost.join("\n")}` : base;
}

/** The registry fields the /tasks listing prints. */
type BackgroundRunView = Pick<BackgroundRun, "id" | "agent" | "task" | "state" | "turns" | "output" | "stderr">;

const TASK_PREVIEW_CHARS = 60;
const TAIL_PREVIEW_CHARS = 200;

const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/\s+/g, " ").trim();

/** Truncate to at most `max` codepoints, iterating by codepoint so a multi-byte
 * character on the boundary is never cut into a lone surrogate. Returns the whole
 * string when it already fits, so a caller can tell it did not clip. */
function clipCodepoints(text: string, max: number): string {
	const points = Array.from(text);
	return points.length > max ? points.slice(0, max).join("") : text;
}

/** A one-line tail of what a run last said: the stderr tail for a failure (the only
 * diagnostics a boot failure leaves), the latest assistant text otherwise. */
function runOutputTail(run: BackgroundRunView): string | undefined {
	const stderrTail = run.state === "failed" ? run.stderr?.trim() : undefined;
	const raw = sanitizarTextoPlano(stderrTail || run.output || "").trim();
	if (!raw) return undefined;
	const last = raw.split("\n").at(-1)?.replace(/\s+/g, " ").trim() ?? "";
	if (!last) return undefined;
	const shortened = clipCodepoints(last, TAIL_PREVIEW_CHARS);
	const clipped = shortened === last ? last : `${shortened}...`;
	return stderrTail ? `stderr: ${clipped}` : clipped;
}

/** The /tasks listing: one line per background run, plus the short output tail the
 * registry's own status lines omit. A pure formatter so it tests against a plain list. */
export function tasksStatusText(runs: ReadonlyArray<BackgroundRunView>): string {
	if (runs.length === 0) return "No background subagent runs.";
	return runs
		.map((run) => {
			const plural = run.turns === 1 ? "" : "s";
			const label = run.state === "running" ? "running" : `${safeLine(run.state)} (${run.turns} turn${plural})`;
			const head = `${safeLine(run.id)} ${safeLine(run.agent)}: ${label} - ${clipCodepoints(safeLine(run.task), TASK_PREVIEW_CHARS)}`;
			const tail = runOutputTail(run);
			return tail ? `${head}\n  ${tail}` : head;
		})
		.join("\n");
}

/** Listing order for /agents: lowest to highest precedence, matching how discovery
 * lets a later source win a name clash. */
const AGENT_SOURCE_ORDER: ReadonlyArray<AgentSource> = ["builtin", "plugin", "user", "project"];

const AGENTS_DIR_HINT = "Add agents as markdown files under ~/.nycode/agent/agents (user) or .nycode/agents (project).";

/** The /agents listing: the discovered roster grouped by source, with file paths.
 * A pure formatter so it tests against a sample roster. */
export function agentsListText(agents: ReadonlyArray<Pick<AgentConfig, "name" | "source" | "filePath">>): string {
	if (agents.length === 0) return `No agents discovered.\n${AGENTS_DIR_HINT}`;
	const sections: string[] = [];
	for (const source of AGENT_SOURCE_ORDER) {
		const group = agents.filter((agent) => agent.source === source);
		if (group.length === 0) continue;
		const lines = group.map((agent) => `  ${safeLine(agent.name)} - ${safeLine(agent.filePath)}`).join("\n");
		sections.push(`${source}:\n${lines}`);
	}
	return `${sections.join("\n")}\n\n${AGENTS_DIR_HINT}`;
}

/** Default size of the agent roster in the system prompt, in characters: the skill listing's default. */
const ROSTER_DEFAULT_BUDGET_CHARS = 8000;
const ROSTER_BUDGET_FRACTION = 0.01;
const ROSTER_CHARS_PER_TOKEN = 4;
const ROSTER_MAX_DESCRIPTION_CHARS = 200;
const ROSTER_DESCRIPTION_STEP = 40;

/**
 * The agent roster of the system prompt, within 1% of the model's context window (8,000 characters when the window
 * is unknown). Over budget, every description shrinks by the same step, down to names only: an agent is never left
 * out, since a name is all a delegation needs (context-economy audit A9).
 */
export function formatAgentRoster(
	agents: ReadonlyArray<{ name: string; source: string; description: string }>,
	contextWindowTokens?: number,
): string {
	const budget =
		contextWindowTokens !== undefined && Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
			? Math.floor(contextWindowTokens * ROSTER_BUDGET_FRACTION * ROSTER_CHARS_PER_TOKEN)
			: ROSTER_DEFAULT_BUDGET_CHARS;
	const render = (cap: number): string =>
		agents
			.map((agent) => {
				const description = agent.description.replace(/\s+/g, " ").trim().slice(0, cap);
				return description
					? `- ${agent.name} (${agent.source}): ${description}`
					: `- ${agent.name} (${agent.source})`;
			})
			.join("\n");
	let cap = ROSTER_MAX_DESCRIPTION_CHARS;
	let roster = render(cap);
	while (roster.length > budget && cap > 0) {
		cap -= ROSTER_DESCRIPTION_STEP;
		roster = render(cap);
	}
	return roster;
}
