// /guided-goal (audit finding 16): a short interview that turns the user's answers into a /goal
// condition with an observable stopping test and an optional token budget. Interactive only.

import type { ExtensionContext } from "../../core/extensions/types.ts";

/** The questions asked, in order; an empty answer to the first one cancels. */
export const GUIDED_QUESTIONS = [
	"Objetivo: o que deve estar feito?",
	"Como verificar que terminou (comando, teste, arquivo, saída observável)?",
	"Restrições (o que não fazer), opcional:",
	"Orçamento de tokens (ex.: 200k), opcional:",
] as const;

/** Ask the questions; returns the `/goal` arguments, or undefined when the user cancels. */
export async function interviewGoal(ui: ExtensionContext["ui"]): Promise<string | undefined> {
	const answers: string[] = [];
	for (const question of GUIDED_QUESTIONS) {
		const answer = (await ui.input(question))?.trim();
		if (answer === undefined || (answers.length === 0 && !answer)) return undefined;
		answers.push(answer);
	}
	return composeGoalArgs(answers);
}

const BUDGET_ANSWER = /^(\d+(?:\.\d+)?)([km]?)$/i;

/** `/goal` arguments from the answers: `--budget-tokens N` when given, then goal, check and constraints. */
export function composeGoalArgs([goal, check, limits, budget]: readonly string[]): string {
	const parts: string[] = [];
	if (goal) parts.push(goal);
	if (check) parts.push(`Done when: ${check}`);
	if (limits) parts.push(`Constraints: ${limits}`);
	const match = BUDGET_ANSWER.exec(budget ?? "");
	const unit = (match?.[2] ?? "").toLowerCase();
	const scale = unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1;
	const tokens = match ? Math.round(Number(match[1]) * scale) : 0;
	return `${tokens > 0 ? `--budget-tokens ${tokens} ` : ""}${parts.join(". ")}`;
}
