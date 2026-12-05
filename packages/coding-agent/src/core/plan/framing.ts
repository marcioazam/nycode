// What plan mode tells the model about its phase, once per phase instead of every turn: the planning rules when
// planning starts, the steps when execution starts (the end is already announced: `plan-mode-ended` and
// `plan-complete`). A compaction drops those messages, so it reopens the latch for one more delivery. It also keeps the approved plan's exact text, so a
// plan file edited after approval is reported to the model instead of followed silently.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** The tracker reads only this literal tag from the reply text; prose or ☑ checkboxes do not count. */
export const DONE_RULE =
	"When you finish step n, complete its todo item or write the literal tag [DONE:n] in the final reply of the turn (the message without a tool call); only the tag counts, not prose or checkboxes. If it ended mid-work, repeat the tag in the final reply. In it tick box n under `## Progresso` of the task record.";

/** Only the end of the plan or an explicit user request ends plan mode: nothing else, no event, no command. */
export const CANCEL_RULE =
	"Only when the user explicitly asks to leave plan mode or cancel the plan, end your reply with the line PLAN CANCELLED on its own; never on your own initiative.";

export type PlanPhase = "idle" | "planning" | "executing";

/** What to deliver on this turn. */
export type PlanFramingEmission = { kind: "none" } | { kind: "enter_planning" } | { kind: "enter_executing" };

/** The plan text the user approved. */
export interface ApprovedPlanSnapshot {
	readonly path: string;
	readonly content: string;
	readonly sha256: string;
	readonly approvedAt: string;
}

/** The planning rules, delivered when planning starts; `workflowSkill` is the plan-workflow skill file to follow. */
export function planningFraming(planFile: string, workflowSkill: string): string {
	return `[PLAN MODE ACTIVE]
Read-only planning mode. Allowed: read, bash (allowlisted), lsp_*, tool_search with read-only MCP tools, web_fetch, subagent with read-only agents only, question, todo. Use write/edit (bash cannot write) ONLY on the plan file ${planFile}, and only for draft notes in a long session.
Triage first. T0 = a mechanical edit with no behavior change (typo, rename, comment) and nothing ambiguous: skip the skill, verify with one lookup, submit 1-3 tasks. Anything else: read ${workflowSkill} and follow it (tier, questions, decomposition, checklists).
Submit the full plan once with plan_mode_complete, which lints it and saves it to the plan file. Lint: first line "Tier: Tn (signals)"; task titles ≤50 chars; every task has ≥1 '-' bullet under it (shown as its description); every A# line has a %; T1+ has "AC1: WHEN … THE SYSTEM SHALL …" lines, each AC cited by a task, and a "check:" per task; T2+ a risks line; T3 a rollback line.
Only tracked tasks are numbered (1., 2., … globally); phases are headings, steps and checklists are '-' bullets, never numbered.
Never settle these yourself, ask with the question tool: a contradiction in the request; a choice of data format, public contract, security or deletion.
Make no other changes.
${CANCEL_RULE}`;
}

/** The execution rules with the steps left, delivered when execution starts (and again after a compaction). */
export function executionFraming(remaining: string): string {
	return `[EXECUTING PLAN - Full tool access enabled]

Remaining steps:
${remaining}

Execute each step in order.
${DONE_RULE}
${CANCEL_RULE}`;
}

/** Remembers which phase the model was last told about. */
export class FramingLatch {
	// "idle" at start: a session that never planned has nothing to announce.
	private delivered: PlanPhase | undefined = "idle";

	/** What `phase` needs delivered now; the latch then records it as delivered. */
	next(phase: PlanPhase): PlanFramingEmission {
		const was = this.delivered;
		this.delivered = phase;
		if (was === phase) return { kind: "none" };
		if (phase === "planning") return { kind: "enter_planning" };
		return phase === "executing" ? { kind: "enter_executing" } : { kind: "none" };
	}

	/** A compaction dropped the delivered messages: the current phase is delivered again, once. */
	reset(): void {
		this.delivered = undefined;
	}
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The snapshot of the plan file as approved now, or undefined when it cannot be read. */
export function snapshotPlan(path: string, now: Date = new Date()): ApprovedPlanSnapshot | undefined {
	try {
		const content = readFileSync(path, "utf8");
		return { path, content, sha256: sha256(content), approvedAt: now.toISOString() };
	} catch {
		return undefined; // no plan file (a plan approved from the conversation): nothing to compare
	}
}

/** Reports a plan file that changed after approval, once per changed content. */
export class DriftWatch {
	private notified = "";

	/** The notice for the file's current content, or undefined when it matches the snapshot or was already reported. */
	check(snapshot: ApprovedPlanSnapshot | undefined): string | undefined {
		if (!snapshot) return undefined;
		let current: string;
		try {
			current = sha256(readFileSync(snapshot.path, "utf8"));
		} catch {
			current = "missing";
		}
		if (current === snapshot.sha256) {
			this.notified = "";
			return undefined;
		}
		if (current === this.notified) return undefined;
		this.notified = current;
		return formatPlanDriftNotice(snapshot);
	}
}

/** The drift notice: follow the approved text, treat the file's later changes as unreviewed. */
export function formatPlanDriftNotice(snapshot: ApprovedPlanSnapshot): string {
	return `[PLAN DRIFT] The plan file ${snapshot.path} changed after the user approved it (${snapshot.approvedAt}). Follow the approved plan below; treat the file's later changes as unreviewed and mention them to the user.\n\n<approved_plan>\n${snapshot.content}\n</approved_plan>`;
}

/** A snapshot read back from the session (a trust boundary: session data on disk). */
export function readSnapshot(value: unknown): ApprovedPlanSnapshot | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const s = value as Record<string, unknown>;
	return typeof s.path === "string" &&
		typeof s.content === "string" &&
		typeof s.sha256 === "string" &&
		typeof s.approvedAt === "string"
		? { path: s.path, content: s.content, sha256: s.sha256, approvedAt: s.approvedAt }
		: undefined;
}
