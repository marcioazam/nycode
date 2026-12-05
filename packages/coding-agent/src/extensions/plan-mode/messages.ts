/** Constants and pure helpers of the plan-mode extension: tool set, tracker rules, reply and session-entry readers. */

import { readFileSync } from "node:fs";
import type { AgentMessage } from "@nycode/agent-core";
import type { AssistantMessage, TextContent } from "@nycode/ai";
import { CANCEL_RULE, DONE_RULE } from "../../core/plan/framing.ts";
import type { SessionEntry } from "../../core/session/session-manager.ts";
import type { TodoItem } from "./plan-tasks.ts";
import { CANCELLED, HOLD } from "./render/done-view.ts";

/** Plan progress for other extensions (agents correlate their runs with the open step): {executing, step?, done, total}, `step` = first open step; published only when it changes. */
export const PLAN_STATE_CHANNEL = "nycode:plan-state";

// Tools
export const PLAN_MODE_TOOLS = [
	"read",
	"bash",
	"grep",
	"find",
	"ls",
	"question",
	"plan_mode_complete",
	"tool_search",
	"web_fetch",
	"lsp_diagnostics",
	"lsp_hover",
	"lsp_definition",
	"lsp_references",
	"lsp_symbols",
	"todo",
	"subagent",
	"write",
	"edit", // subagent, write and edit are narrowed by isPlanModeToolAllowed
];

// Type guard for assistant messages
export function isAssistantMessage(m: AgentMessage): m is AssistantMessage {
	return m.role === "assistant" && Array.isArray(m.content);
}

// Extract text content from an assistant message
export function getTextContent(message: AssistantMessage): string {
	return message.content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

// PLAN CANCELLED (or PLANO CANCELADO) alone on a line of the reply
// PLAN WAITING / PLAN BLOCKED (or the pt-BR forms) alone on a line: the plan is on hold, shown in the Plan section
export const holdOf = (text: string): "waiting" | "blocked" | undefined => {
	for (const line of text.split("\n")) {
		const m = HOLD.exec(line);
		if (m) return /^(?:WAITING|AGUARDANDO)$/i.test(m[1] ?? m[2] ?? "") ? "waiting" : "blocked";
	}
	return undefined;
};

export const isCancelled = (message: AssistantMessage | undefined): boolean =>
	!!message &&
	getTextContent(message)
		.split("\n")
		.some((line) => CANCELLED.test(line));

/** Said once when plan mode is left. The earlier [PLAN MODE ACTIVE] notes stay in the transcript:
 * removing them changed the cached prefix and made Nycode replay the prompt and tools as a new head,
 * a full prompt-cache miss on every exit (measured 2026-11-14: 0 of 35.7k tokens read). */
export const PLAN_ENDED_NOTE =
	"[PLAN MODE ENDED] Full tool access is restored; earlier [PLAN MODE ACTIVE] notes no longer apply.";

// Last element matching the predicate (the lib target predates Array.prototype.findLast)
export function findLast<T>(items: T[], match: (item: T) => boolean): T | undefined {
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (item !== undefined && match(item)) return item;
	}
	return undefined;
}

// Index of the last plan-mode-execute entry, or -1 when the current run never started one
export function findLastExecuteIndex(entries: SessionEntry[]): number {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (
			entry &&
			(entry.type === "custom_message" || entry.type === "custom") &&
			entry.customType === "plan-mode-execute"
		) {
			return i;
		}
	}
	return -1;
}

/** Env marker a subagent spawned from plan mode inherits: its bash keeps plan mode's allowlist and edit/write stay off. */
export const PLAN_CHILD_ENV = "NYCODE_PLAN_READONLY";

/** Opt-in choice in the post-plan menu that resets planning exploration noise before execution. */
export const PLAN_RESET_CHOICE = "Clear context and execute the plan";

/** Menu choices offered after `plan_mode_complete`; default stays in-context execution. */
export function buildPlanNextActionChoices(todoCount: number, hasPlanFileOrTodos: boolean): string[] {
	const choices = [todoCount > 0 ? "Execute the plan (track progress)" : "Execute the plan"];
	if (hasPlanFileOrTodos) choices.push(PLAN_RESET_CHOICE);
	choices.push("Stay in plan mode", "Refine the plan");
	return choices;
}

/**
 * Deterministic zero-LLM handoff summary persisted as a compaction entry when the user selects
 * "Clear context and execute the plan" (#93). Preserves plan path, approved plan body, checklist,
 * and execution rules while dropping prior exploration noise.
 */
export function buildPlanResetHandoff(
	planFile: string | undefined,
	planText: string,
	todos: readonly TodoItem[],
): string {
	const sections: string[] = ["# Approved Plan Handoff (Fresh Execution Context)"];
	if (planFile?.trim()) {
		sections.push(`Plan file: ${planFile.trim()}`);
	}
	const body = planText.trim();
	if (body) {
		sections.push(`## Approved Plan\n\n${body}`);
	}
	if (todos.length > 0) {
		const list = todos
			.map((t) => `${t.step}. ${t.text}${t.description ? `\n   ${t.description.replace(/\n/g, "\n   ")}` : ""}`)
			.join("\n");
		sections.push(`## Execution Checklist\n\n${list}`);
	}
	sections.push(
		`## Execution Constraints\n\n- Execute every step in order with full tool access.\n- ${DONE_RULE}\n- ${CANCEL_RULE}`,
	);
	return sections.join("\n\n");
}

/** Read plan file safely for reset handoff; missing/unreadable returns empty string. */
export function readPlanFileSafe(planFile: string): string {
	if (!planFile) return "";
	try {
		return readFileSync(planFile, "utf8");
	} catch {
		return "";
	}
}

const PLAN_CONTROLLER_SLOT = Symbol.for("nycode.plan-controller");
export const PLAN_ACTIVE_SLOT = Symbol.for("nycode.plan-mode-active");

/** Registers semantic toggle slot used by Shift+Tab and `/permissions plan` (claude-compat). */
export function registerPlanPermissionController<TCtx>(
	nycode: {
		on(event: "session_start", fn: (_event: unknown, ctx: TCtx) => void): void;
		on(event: "session_shutdown", fn: () => void): void;
	},
	isActive: () => boolean,
	toggle: (ctx: TCtx) => void,
): void {
	let permissionCtx: TCtx | undefined;
	const controller = {
		active: (): boolean => isActive(),
		set: (enabled: boolean): boolean => {
			if (typeof enabled !== "boolean") return false;
			if (isActive() === enabled) return true;
			if (!permissionCtx) return false;
			try {
				toggle(permissionCtx);
			} catch {
				return false;
			}
			return isActive() === enabled;
		},
	};
	nycode.on("session_start", (_event, ctx) => {
		permissionCtx = ctx;
		(globalThis as Record<symbol, unknown>)[PLAN_CONTROLLER_SLOT] = controller;
	});
	nycode.on("session_shutdown", () => {
		permissionCtx = undefined;
		const g = globalThis as Record<symbol, unknown>;
		if (g[PLAN_CONTROLLER_SLOT] === controller) {
			delete g[PLAN_CONTROLLER_SLOT];
			delete g[PLAN_ACTIVE_SLOT];
		}
	});
}
