/** Persisted goal state and the session readers /goal evaluates against. */

import * as os from "node:os";
import type { ExtensionContext } from "../../core/extensions/types.ts";
import { GOAL_ENTRY } from "../_shared/goal/active-goal.ts";
import { isProjectApprovedSilently } from "../_shared/project/project-approval.ts";
import { readManagedSettings } from "../_shared/settings/managed-settings.ts";
import { hookFiles, readSettingsDisableAllHooks } from "../claude-hooks/index.ts";

export { GOAL_ENTRY };

const HOOKS_GATE =
	"/goal can't run while hooks are restricted (disableAllHooks or allowManagedHooksOnly is set in settings or by policy).";

export type GoalState = "active" | "cleared" | "achieved" | "failed";

export interface GoalEntry {
	state: GoalState;
	condition: string;
	/** Optional limits from `/goal --budget-tokens N --max-minutes M`; persisted so a resume keeps them. */
	budget?: GoalBudget;
}

/** Limits and checks of a goal: tokens (agent plus evaluator), wall-clock time, turns without progress, the verify
 * command run before the evaluator, and the read-only auditor in place of the transcript evaluator. */
export interface GoalBudget {
	tokens?: number;
	timeMs?: number;
	/** `--max-idle-turns N`: pause after N turns in a row that only inspected or talked. */
	maxIdleTurns?: number;
	/** `--verify "<cmd>"`: run before the evaluator (only when the user trusted it for this directory). */
	verify?: string;
	/** `--audit`: judge with the read-only auditor (read, grep, find, ls) instead of the transcript evaluator. */
	audit?: boolean;
}

export interface ActiveGoal {
	condition: string;
	setAt: number;
	iterations: number;
	lastReason?: string;
	/** Session token total when the goal was set; spend is measured from here. */
	tokensAtStart: number;
	/** Evaluator calls are not on the session total; they count toward the goal's spend. */
	evaluatorTokens: number;
	/** provider/id of the model that gave the latest verdict. */
	evaluator?: string;
	budget?: GoalBudget;
	/** The 80% budget notice was already given. */
	budgetWarned?: boolean;
	/** Turns in a row without progress, for `maxIdleTurns`. */
	idleTurns?: number;
}

export type ParsedGoalArgs =
	| { kind: "goal"; condition: string; budget?: GoalBudget }
	| { kind: "error"; message: string };

const BUDGET_FLAGS = /^--(budget-tokens|max-minutes|max-idle-turns)\s+(\S+)\s*/;
const VERIFY_FLAG = /^--verify(?:=(\S+)|\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'))\s*/;
const AUDIT_FLAG = /^--audit(?:\s+|$)/;

/** Leading flags (`--budget-tokens N`, `--max-minutes M`, `--max-idle-turns N`, `--verify "<cmd>"`, `--audit`), then the condition. */
export function parseGoalArgs(args: string): ParsedGoalArgs {
	let rest = args.trim();
	const budget: GoalBudget = {};
	for (;;) {
		const number = BUDGET_FLAGS.exec(rest);
		const verify = VERIFY_FLAG.exec(rest);
		const audit = AUDIT_FLAG.exec(rest);
		const match = number ?? verify ?? audit;
		if (!match) break;
		if (number) {
			const flag = number[1];
			const value = Number(number[2]);
			if (!Number.isFinite(value) || value <= 0)
				return { kind: "error", message: `--${flag} needs a positive number` };
			if (flag === "budget-tokens" || flag === "max-idle-turns") {
				const floored = Math.floor(value);
				if (floored < 1) return { kind: "error", message: `--${flag} needs a positive number` };
				if (flag === "budget-tokens") budget.tokens = floored;
				else budget.maxIdleTurns = floored;
			} else budget.timeMs = value * 60_000;
		} else if (verify) {
			const command = (verify[1] ?? verify[2]?.replace(/\\(.)/g, "$1") ?? verify[3] ?? "").trim();
			if (!command) return { kind: "error", message: "--verify needs a command" };
			budget.verify = command;
		} else budget.audit = true;
		rest = rest.slice(match[0].length);
	}
	const hasBudget = Object.keys(budget).length > 0;
	if (hasBudget && rest === "") return { kind: "error", message: "/goal budget flags need a condition after them" };
	return hasBudget ? { kind: "goal", condition: rest, budget } : { kind: "goal", condition: rest };
}

export type BudgetStatus = { kind: "ok" } | { kind: "warn"; note: string } | { kind: "exhausted"; reason: string };

/** Where a goal stands against its budget: under 80%, past 80% (warn once), or at 100% (stop). */
export function budgetStatus(
	budget: GoalBudget | undefined,
	spentTokens: number,
	elapsedMs: number,
	warned: boolean,
): BudgetStatus {
	if (!budget) return { kind: "ok" };
	const tokenShare = budget.tokens ? spentTokens / budget.tokens : 0;
	const timeShare = budget.timeMs ? elapsedMs / budget.timeMs : 0;
	if (tokenShare >= 1)
		return { kind: "exhausted", reason: `Token budget exhausted: ${spentTokens} of ${budget.tokens} tokens used.` };
	if (timeShare >= 1)
		return { kind: "exhausted", reason: `Time budget exhausted: ${Math.round(elapsedMs / 60_000)} min elapsed.` };
	if (!warned && Math.max(tokenShare, timeShare) >= 0.8) {
		const share = Math.round(Math.max(tokenShare, timeShare) * 100);
		return {
			kind: "warn",
			note: `Budget: ${share}% of this goal's budget is used. Finish the most important remaining work and wrap up.`,
		};
	}
	return { kind: "ok" };
}

export interface TurnMessage {
	role?: string;
	stopReason?: string;
	errorMessage?: string;
}

export interface TokenUsage {
	totalTokens?: number;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export function usageTokens(usage: TokenUsage | undefined): number {
	if (!usage) return 0;
	return (
		usage.totalTokens ?? (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
	);
}

export function lastAssistant(messages: readonly unknown[]): TurnMessage | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as TurnMessage | undefined;
		if (message?.role === "assistant") return message;
	}
	return undefined;
}

export type SessionReader = Pick<ExtensionContext, "sessionManager">;

/** The branch as the evaluator reads it: messages plus the goal's own transcript lines,
 * which live in custom_message entries. */
export function branchMessages(ctx: SessionReader): unknown[] {
	const messages: unknown[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "message") messages.push(entry.message);
		else if (entry.type === "custom_message")
			messages.push({ role: "custom", customType: entry.customType, content: entry.content });
	}
	return messages;
}

/** Cumulative assistant usage on the branch: the session's token spend so far. */
export function sessionTokens(ctx: SessionReader): number {
	let total = 0;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "message" && entry.message.role === "assistant")
			total += usageTokens(entry.message.usage as TokenUsage | undefined);
	}
	return total;
}

function isGoalState(raw: unknown): raw is GoalState {
	return raw === "active" || raw === "cleared" || raw === "achieved" || raw === "failed";
}

function parsePersistedBudget(raw: unknown): GoalBudget | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const src = raw as Record<string, unknown>;
	const budget: GoalBudget = {};
	if (typeof src.tokens === "number" && Number.isFinite(src.tokens) && src.tokens >= 1)
		budget.tokens = Math.floor(src.tokens);
	if (typeof src.timeMs === "number" && Number.isFinite(src.timeMs) && src.timeMs > 0) budget.timeMs = src.timeMs;
	if (typeof src.maxIdleTurns === "number" && Number.isFinite(src.maxIdleTurns) && src.maxIdleTurns >= 1)
		budget.maxIdleTurns = Math.floor(src.maxIdleTurns);
	if (typeof src.verify === "string" && src.verify.trim() !== "") budget.verify = src.verify.trim();
	if (src.audit === true) budget.audit = true;
	return Object.keys(budget).length > 0 ? budget : undefined;
}

/** The newest goal entry on the branch, which is the goal's persisted state. */
export function lastGoalEntry(ctx: SessionReader): GoalEntry | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (!entry || entry.type !== "custom" || entry.customType !== GOAL_ENTRY) continue;
		const data = entry.data as Partial<GoalEntry> | undefined;
		if (typeof data?.condition !== "string" || !isGoalState(data.state)) return undefined;
		const budget = parsePersistedBudget(data.budget);
		return {
			state: data.state,
			condition: data.condition,
			...(budget !== undefined ? { budget } : {}),
		};
	}
	return undefined;
}

/** Claude's availability rule: /goal rides the hooks system, so a hooks restriction refuses it
 * with the reason. Claude also refuses an untrusted workspace; Nycode does not (C-F6-13). */
export function goalUnavailable(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted" | "ui">): string | undefined {
	const managed = readManagedSettings();
	const trusted = isProjectApprovedSilently(ctx);
	const restricted =
		managed.disableAllHooks === true ||
		managed.allowManagedHooksOnly === true ||
		readSettingsDisableAllHooks(hookFiles(ctx.cwd, os.homedir(), trusted));
	if (restricted) return HOOKS_GATE;
	// No trust gate (C-F6-13): /goal runs in an untrusted workspace too; `trusted` only decides whether project hook files count above.
	return undefined;
}
