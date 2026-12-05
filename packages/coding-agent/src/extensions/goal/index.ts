/**
 * Goal Extension: Claude Code's /goal, a completion condition the session keeps working toward, judged after each
 * turn by a separate model. Behavior, limits and the audit additions (--verify, --audit, --max-idle-turns) are in
 * README.md next to this file.
 */

import type { AgentMessage } from "@nycode/agent-core";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { runReadonlyAudit } from "../../core/goal/auditor.ts";
import { goalPrecheck } from "../../core/goal/checks.ts";
import { GOAL_MESSAGE } from "../../core/goal/result.ts";
import { isVerifyTrusted, trustVerifyCommand } from "../../core/goal/verify.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { isPlanModeState, PLAN_MODE_CHANNEL } from "../_shared/events/plan-mode-state.ts";
import { isSubagentPhaseEvent, SUBAGENT_CHANNEL } from "../_shared/events/subagent-events.ts";
import {
	checkinIntervalMs,
	checkinText,
	classifyTurnError,
	classifyUnrecoverable,
	EVALUATOR_SYSTEM,
	evaluatorPrompt,
	formatAchievedGoal,
	formatActiveGoal,
	formatDuration,
	formatTokens,
	GOAL_CONDITION_MAX_CHARS,
	type GoalSummary,
	type GoalVerdict,
	goalMaxTurns,
	goalStagnationCap,
	isClearAlias,
	isStagnantDelta,
	kickoffPrompt,
	MAX_IDLE_CHECKINS,
	MAX_TURN_RETRIES,
	NO_GOAL_TEXT,
	parseVerdict,
	type RunningWork,
	renderTranscript,
	summaryText,
	turnRetryDelayMs,
	VERDICT_TOOL,
	VERDICT_TOOL_NOTE,
	verdictFromArgs,
} from "../_shared/goal/goal-evaluator.ts";
import { GOAL_STATE_CHANNEL, type GoalStateRequest } from "../_shared/goal/goal-state.ts";
import { type GoalMessageDetails, type GoalPanelState, indicatorText } from "../_shared/goal/goal-ui.ts";
import { canForceTool, completeText, completeToolCall, modelOutputLimit } from "../_shared/model/model-complete.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { stopHookBlockCap } from "../claude-hooks/index.ts";
import { evaluatorModel, modelLabel, transcriptBudget } from "./evaluator-model.ts";
import { evaluationSignal, sleep, TruncatedVerdict } from "./evaluator-retry.ts";
import { interviewGoal } from "./guided.ts";
import {
	type ActiveGoal,
	branchMessages,
	budgetStatus,
	GOAL_ENTRY,
	type GoalBudget,
	type GoalEntry,
	type GoalState,
	goalUnavailable,
	lastAssistant,
	lastGoalEntry,
	parseGoalArgs,
	type SessionReader,
	sessionTokens,
	type TokenUsage,
	usageTokens,
} from "./session.ts";
import { judgeInSession, sessionJudgeEnabled } from "./session-prefix.ts";
import { NO_STREAK, nextReasonStreak, REPEAT_STALL_CAP } from "./stall.ts";
import { registerGoalMessageRenderer, showGoalPanel } from "./ui/panel.ts";

/** Custom session entry recording each evaluated /goal iteration as an audit trail. */
export const GOAL_ITERATION_ENTRY = "goal-iteration";
/** One retry with this cap when a reply was cut off before its verdict. Only a model without a declared
 * output limit needs it: the others get their own limit, as in Claude Code, which sets no evaluator cap. */
const EVALUATOR_RETRY_MAX_TOKENS = 4096;
/** Evaluator calls per turn before the goal pauses on an evaluator error. */
const EVALUATOR_ATTEMPTS = 3;
const EVALUATOR_BACKOFF_MS = 2_000;
/** The `◎ goal <elapsed>` indicator re-renders on this cadence while a goal is active. */
const INDICATOR_REFRESH_MS = 60_000;

export default function goalExtension(nycode: ExtensionAPI) {
	let goal: ActiveGoal | undefined;
	/** The last goal achieved this session, for the status view after it clears. */
	let achieved: GoalSummary | undefined;
	/** The live context, for timer callbacks that fire outside any Nycode event. */
	let sessionCtx: ExtensionContext | undefined;
	/** Bumped whenever the goal is set, cleared, or the session changes, so an evaluation
	 * that resolves after any of those is dropped instead of steering the wrong goal. */
	let generation = 0;
	/** Whether the run now ending executed a tool: Claude's "progress" for the block cap. */
	let turnUsedTools = false;
	/** Not-met verdicts in a row on turns that used no tool. */
	let noProgressStreak = 0;
	/** Not-met verdicts in a row with the same reason (`experimental.goalStallOnRepeat`). */
	let reasonStreak = NO_STREAK;
	/** Consecutive not-met verdicts carrying the same/stagnant blocker (independent of tool usage). */
	let stagnantDeltaStreak = 0;
	let lastNotMetReason: string | undefined;
	/** The error the last run ended on, judged once the run settles (past Nycode's retries). */
	let lastTurnError: string | undefined;
	/** Subagents still running, by id, from the subagent extension's bus events. */
	const running = new Map<string, string>();
	let deferredSince: number | undefined;
	let checkinsDelivered = 0;
	let idleCheckins = 0;
	/** A check-in came due while a turn was running: deliver it at the next turn end. */
	let checkinDue = false;
	let checkinTimer: ReturnType<typeof setTimeout> | undefined;
	/** Automatic retries of failed turns since the last good turn or user prompt. */
	let turnRetries = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let indicatorTimer: ReturnType<typeof setInterval> | undefined;
	/** Plan mode's read-only state from its bus channel. Not reset on session_start: plan mode republishes it there,
	 * possibly before this extension's handler runs. */
	let planActive = false;

	/** A goal line in the transcript, which the model also reads. A timer can outlive the
	 * session that armed it, and sendMessage throws on a disposed one. */
	function send(
		content: string,
		details: GoalMessageDetails,
		options: { triggerTurn: boolean; deliverAs?: "followUp" },
	): void {
		try {
			nycode.sendMessage({ customType: GOAL_MESSAGE, content, display: true, details }, options);
		} catch {
			// Disposed session: nothing left to tell.
		}
	}

	/** A line for the user. Headless runs have no notify surface, and a refusal or a
	 * loop that stops there without a word would look like a hang, so it also goes to
	 * stderr (where Claude's -p mode prints its goal messages). */
	function tell(ctx: ExtensionContext, text: string, level: "info" | "warning" | "error"): void {
		ctx.ui.notify(text, level);
		if (!ctx.hasUI) process.stderr.write(`${text}\n`);
	}

	function currentSummary(ctx: SessionReader): GoalSummary | undefined {
		if (!goal) return undefined;
		const evaluator = goal.evaluator ?? (sessionCtx ? modelLabel(evaluatorModel(sessionCtx)) : undefined);
		return {
			condition: goal.condition,
			durationMs: Date.now() - goal.setAt,
			iterations: goal.iterations,
			tokens: sessionTokens(ctx) - goal.tokensAtStart + goal.evaluatorTokens,
			...(goal.lastReason !== undefined ? { lastReason: goal.lastReason } : {}),
			...(evaluator !== undefined ? { evaluator } : {}),
		};
	}

	function showIndicator(ctx: ExtensionContext): void {
		if (!goal) return;
		ctx.ui.setStatus("goal", ctx.ui.theme.fg("accent", indicatorText(Date.now() - goal.setAt, goal.iterations)));
		if (!indicatorTimer) {
			indicatorTimer = setInterval(() => {
				if (sessionCtx) showIndicator(sessionCtx);
			}, INDICATOR_REFRESH_MS);
			indicatorTimer.unref?.();
		}
	}

	function stopIndicator(ctx: ExtensionContext): void {
		clearInterval(indicatorTimer);
		indicatorTimer = undefined;
		ctx.ui.setStatus("goal", undefined);
	}

	function stopCheckin(): void {
		clearTimeout(checkinTimer);
		checkinTimer = undefined;
	}

	function endDeferral(): void {
		deferredSince = undefined;
		checkinDue = false;
		stopCheckin();
	}

	function stopRetry(): void {
		clearTimeout(retryTimer);
		retryTimer = undefined;
		turnRetries = 0;
	}

	function resetStreaks(): void {
		noProgressStreak = 0;
		reasonStreak = NO_STREAK;
		stagnantDeltaStreak = 0;
		lastNotMetReason = undefined;
	}

	/** Make `condition` the active goal with fresh counters; the entry is the caller's. */
	function activate(ctx: ExtensionContext, condition: string, budget?: GoalBudget): void {
		goal = {
			condition,
			setAt: Date.now(),
			iterations: 0,
			tokensAtStart: sessionTokens(ctx),
			evaluatorTokens: 0,
			...(budget ? { budget } : {}),
		};
		generation += 1;
		resetStreaks();
		checkinsDelivered = 0;
		idleCheckins = 0;
		endDeferral();
		stopRetry();
		showIndicator(ctx);
	}

	/** Drop the active goal, recording how it ended; returns its condition. */
	function endGoal(ctx: ExtensionContext, state: Exclude<GoalState, "active">): string | undefined {
		const ended = goal;
		if (!ended) return undefined;
		goal = undefined;
		generation += 1;
		endDeferral();
		stopRetry();
		stopIndicator(ctx);
		nycode.appendEntry(GOAL_ENTRY, { state, condition: ended.condition } satisfies GoalEntry);
		return ended.condition;
	}

	function finish(
		ctx: ExtensionContext,
		state: "achieved" | "failed",
		reason: string,
		cause?: "impossible" | "budget",
	): void {
		const summary = currentSummary(ctx);
		if (!summary) return;
		if (state === "achieved") achieved = summary;
		endGoal(ctx, state);
		const head =
			state === "achieved"
				? `Goal achieved (${summaryText(summary)}): ${summary.condition}`
				: `Goal could not be achieved (${summaryText(summary)}): ${summary.condition}`;
		const judge = summary.evaluator ? `Evaluator (${summary.evaluator})` : "Evaluator";
		send(
			reason ? `${head}\n${judge}: ${reason}` : head,
			{ kind: state, condition: summary.condition, reason, summary, ...(cause ? { cause } : {}) },
			{ triggerTurn: false },
		);
	}

	/** Claude feeds a not-met reason back as the next turn, under the Stop hooks' cap. */
	function continueGoal(ctx: ExtensionContext, active: ActiveGoal, reason: string): void {
		noProgressStreak = turnUsedTools ? 0 : noProgressStreak + 1;
		const cap = stopHookBlockCap();
		const maxTurns = goalMaxTurns(process.env);
		const stagnationCap = process.env.NYCODE_GOAL_STAGNATION_CAP !== undefined ? goalStagnationCap(process.env) : 0;
		const pause = (why: string): void => {
			resetStreaks();
			tell(
				ctx,
				`Objetivo pausado após ${why}; continua definido e a checagem volta após o seu próximo prompt.`,
				"warning",
			);
		};
		showIndicator(ctx);
		if (maxTurns !== undefined && active.iterations >= maxTurns) {
			pause(`atingir o limite de ${maxTurns} turnos (NYCODE_GOAL_MAX_TURNS)`);
			return;
		}
		// Judged on the verdict's own reason: `reason` may carry the budget note.
		if (experimentalEnabled(nycode.getSettings(), process.env, "goalStallOnRepeat")) {
			reasonStreak = nextReasonStreak(reasonStreak, active.lastReason ?? reason);
			if (reasonStreak.count >= REPEAT_STALL_CAP) {
				pause(`${REPEAT_STALL_CAP} vereditos seguidos com o mesmo motivo`);
				return;
			}
		}
		if (stagnationCap > 0 && stagnantDeltaStreak >= stagnationCap) {
			pause(`${stagnationCap} turnos seguidos com o mesmo bloqueio (${reason.slice(0, 160)})`);
			return;
		}
		if (noProgressStreak >= cap) {
			pause(`${cap} turnos seguidos sem uso de ferramenta`);
			return;
		}
		const summary = currentSummary(ctx);
		const spent = summary ? ` · ${formatDuration(summary.durationMs)} · ${formatTokens(summary.tokens)} tokens` : "";
		send(
			`Goal not yet met (turn ${active.iterations}${spent}): ${reason}\nGoal: ${active.condition}`,
			{ kind: "not_met", condition: active.condition, reason, turn: active.iterations },
			{ triggerTurn: true },
		);
	}

	async function askEvaluator(
		ctx: ExtensionContext,
		active: ActiveGoal,
		model: NonNullable<ExtensionContext["model"]>,
		maxTokens: number | undefined,
		structured: boolean,
	): Promise<GoalVerdict> {
		const transcript = renderTranscript(branchMessages(ctx), transcriptBudget(model));
		const signal = evaluationSignal(ctx);
		// Claude runs its evaluator with thinking disabled: the verdict is mechanical.
		// completeText asks for no thinking, or the lowest level a model that cannot turn it
		// off accepts.
		const progress = { turn: active.iterations + 1, elapsedMs: Date.now() - active.setAt };
		const prompt = evaluatorPrompt(transcript, active.condition, progress);
		// Where the model allows it, the verdict is a forced tool call held to a schema (Claude
		// pins its evaluator reply with a JSON schema); otherwise it is JSON text.
		const { text, usage, stopReason, args } = structured
			? await completeToolCall(model, prompt, VERDICT_TOOL, {
					system: `${EVALUATOR_SYSTEM}\n${VERDICT_TOOL_NOTE}`,
					...(maxTokens !== undefined ? { maxTokens } : {}),
					signal,
					registry: ctx.modelRegistry,
				})
			: {
					...(await completeText(model, prompt, {
						system: EVALUATOR_SYSTEM,
						...(maxTokens !== undefined ? { maxTokens } : {}),
						signal,
						registry: ctx.modelRegistry,
					})),
					args: undefined,
				};
		if (usage) nycode.appendUsage?.("goal", model.provider, model.id, usage);
		active.evaluatorTokens += usageTokens(usage as TokenUsage | undefined);
		const verdict = verdictFromArgs(args) ?? parseVerdict(text);
		if (verdict) return verdict;
		if (stopReason === "length") throw new TruncatedVerdict(text);
		throw new Error(text ? `unreadable verdict: ${text.slice(0, 200)}` : `empty verdict (stop reason ${stopReason})`);
	}

	/** Up to EVALUATOR_ATTEMPTS calls: a cut-off reply gets a larger budget, a model the
	 * user cannot reach (an unavailable Haiku) falls back to the session model, and other
	 * failures back off briefly. Throws the last error once attempts run out. */
	async function judge(
		ctx: ExtensionContext,
		active: ActiveGoal,
		first: NonNullable<ExtensionContext["model"]>,
		startedGeneration: number,
	): Promise<GoalVerdict> {
		// Finding 07: the session model judges on its cached prefix; undefined falls through to the small judge.
		const setEvaluatorLabel = (m: ExtensionContext["model"]): void => {
			const label = modelLabel(m);
			if (label !== undefined) active.evaluator = label;
			else delete active.evaluator;
		};
		if (sessionJudgeEnabled(nycode)) {
			const verdict = await judgeInSession(nycode, ctx, active, evaluationSignal(ctx));
			if (verdict) {
				setEvaluatorLabel(ctx.model);
				return verdict;
			}
		}
		let model = first;
		let maxTokens = modelOutputLimit(first);
		/** Off once a forced-tool call fails, so a provider that rejects it still gets a verdict as text. */
		let toolAllowed = true;
		let lastError: unknown;
		for (let attempt = 1; attempt <= EVALUATOR_ATTEMPTS; attempt++) {
			try {
				const verdict = await askEvaluator(ctx, active, model, maxTokens, toolAllowed && canForceTool(model));
				setEvaluatorLabel(model);
				return verdict;
			} catch (error) {
				lastError = error;
				if (ctx.signal?.aborted || generation !== startedGeneration) throw error;
				if (error instanceof TruncatedVerdict && maxTokens === undefined) {
					maxTokens = EVALUATOR_RETRY_MAX_TOKENS;
					continue;
				}
				const unrecoverable = classifyUnrecoverable(errorMessage(error));
				if (unrecoverable && ctx.model && model !== ctx.model) {
					tell(
						ctx,
						`O avaliador ${modelLabel(model)} falhou (${unrecoverable}); avaliando com o modelo da sessão ${modelLabel(ctx.model)}.`,
						"warning",
					);
					model = ctx.model;
					maxTokens = modelOutputLimit(model);
					continue;
				}
				if (unrecoverable) throw error;
				if (toolAllowed && canForceTool(model)) {
					toolAllowed = false;
					continue;
				}
				if (attempt < EVALUATOR_ATTEMPTS) await sleep(EVALUATOR_BACKOFF_MS * attempt, ctx.signal);
			}
		}
		throw lastError;
	}

	async function evaluate(ctx: ExtensionContext, runMessages: readonly AgentMessage[] = []): Promise<void> {
		const active = goal;
		if (!active) return;
		const startedGeneration = generation;
		const model = evaluatorModel(ctx);
		if (!model) {
			tell(ctx, "O avaliador não tem modelo para rodar; o objetivo continua definido.", "warning");
			return;
		}
		let verdict: GoalVerdict;
		try {
			// --max-idle-turns and --verify run first: a failed verify returns to work without an evaluator call.
			const pre = await goalPrecheck(active.budget, runMessages, active.idleTurns ?? 0, ctx.cwd, ctx.signal);
			active.idleTurns = pre.idleTurns;
			if (ctx.signal?.aborted || generation !== startedGeneration) return;
			if (pre.result.kind === "pause") return tell(ctx, `Objetivo pausado: ${pre.result.reason}.`, "warning");
			if (pre.result.kind === "continue")
				return applyVerdict(ctx, active, { ok: false, impossible: false, reason: pre.result.reason });
			const facts = pre.result.facts;
			const audited = active.budget?.audit
				? await runReadonlyAudit({
						model,
						modelRegistry: ctx.modelRegistry,
						cwd: ctx.cwd,
						condition: active.condition,
						transcript: renderTranscript(branchMessages(ctx), transcriptBudget(model)),
						...(facts ? { facts } : {}),
						...(ctx.signal ? { signal: ctx.signal } : {}),
					})
				: undefined;
			verdict = audited ?? (await judge(ctx, active, model, startedGeneration));
		} catch (error) {
			// A user interrupt is not an evaluator failure: the goal stays, nothing to say.
			if (ctx.signal?.aborted) return;
			// No verdict is a hook error in Claude's terms: the turn ends and the goal stays,
			// paused until the user's next prompt (Claude's "Goal paused" for a hook).
			if (generation === startedGeneration)
				tell(
					ctx,
					`Objetivo pausado: o avaliador falhou ${EVALUATOR_ATTEMPTS} vezes (${errorMessage(error)}). O objetivo continua definido; envie uma mensagem para seguir e o próximo turno é avaliado de novo.`,
					"warning",
				);
			return;
		}
		// Interrupted, cleared, or replaced during the await: this verdict must not act.
		if (ctx.signal?.aborted || generation !== startedGeneration) return;
		applyVerdict(ctx, active, verdict);
	}

	function applyVerdict(ctx: ExtensionContext, active: ActiveGoal, verdict: GoalVerdict): void {
		// A turn that reached a verdict is a good turn: the retry allowance starts over.
		turnRetries = 0;
		active.iterations += 1;
		active.lastReason = verdict.reason;
		if (!verdict.ok && !verdict.impossible) {
			stagnantDeltaStreak = isStagnantDelta(lastNotMetReason, verdict.reason) ? stagnantDeltaStreak + 1 : 1;
			lastNotMetReason = verdict.reason;
		} else {
			stagnantDeltaStreak = 0;
			lastNotMetReason = undefined;
		}
		const summary = currentSummary(ctx);
		nycode.appendEntry(GOAL_ITERATION_ENTRY, {
			turn: active.iterations,
			ok: verdict.ok,
			impossible: verdict.impossible,
			reason: verdict.reason.slice(0, 400),
			usedTools: turnUsedTools,
			stagnantDeltaStreak,
			tokens: summary?.tokens ?? 0,
		});
		if (verdict.ok) finish(ctx, "achieved", verdict.reason);
		else if (verdict.impossible) finish(ctx, "failed", verdict.reason, "impossible");
		else {
			const spent = sessionTokens(ctx) - active.tokensAtStart + active.evaluatorTokens;
			const status = budgetStatus(active.budget, spent, Date.now() - active.setAt, active.budgetWarned === true);
			if (status.kind === "exhausted") finish(ctx, "failed", status.reason, "budget");
			else if (status.kind === "warn") {
				active.budgetWarned = true;
				continueGoal(ctx, active, `${verdict.reason}\n\n${status.note}`);
			} else continueGoal(ctx, active, verdict.reason);
		}
	}

	function deliverCheckin(paused: boolean): void {
		if (!goal) return;
		checkinDue = false;
		checkinsDelivered += 1;
		const work: RunningWork[] = [...running].map(([id, agentType]) => ({ id, agentType }));
		send(
			checkinText(goal.condition, Date.now() - (deferredSince ?? Date.now()), work, paused),
			{ kind: "checkin", condition: goal.condition },
			{ triggerTurn: true },
		);
	}

	function onCheckinDue(): void {
		checkinTimer = undefined;
		if (!goal || !sessionCtx) return;
		// Claude delivers a due check-in at the next turn end when a turn is running, and
		// only starts idle turns for it up to the per-prompt cap.
		if (!sessionCtx.isIdle() || idleCheckins >= MAX_IDLE_CHECKINS) {
			checkinDue = true;
			return;
		}
		idleCheckins += 1;
		deliverCheckin(idleCheckins >= MAX_IDLE_CHECKINS);
	}

	function armCheckin(): void {
		if (checkinTimer) return;
		const ms = checkinIntervalMs(process.env, checkinsDelivered);
		if (ms <= 0) return;
		checkinTimer = setTimeout(onCheckinDue, ms);
		checkinTimer.unref?.();
	}

	/** Background work keeps the goal waiting: no verdict this turn, a check-in later. */
	function deferEvaluation(): void {
		deferredSince ??= Date.now();
		if (checkinDue) {
			deliverCheckin(false);
			return;
		}
		armCheckin();
	}

	/** Claude's handling of a failed turn whose error leaves the goal set: an interactive
	 * session retries a transient failure up to MAX_TURN_RETRIES times with a growing
	 * wait, then pauses; a failure a retry would only repeat (rate or usage limit, a hook)
	 * pauses at once. CLAUDE_CODE_GOAL_CHECKIN_MINUTES=0 turns retries off, and headless
	 * runs only pause, as Claude's do. */
	function handleTurnError(ctx: ExtensionContext, message: string): void {
		const { action, cause } = classifyTurnError(message);
		const brief = message.length > 200 ? `${message.slice(0, 200)}...` : message;
		const retriesOff = checkinIntervalMs(process.env, 0) <= 0;
		if (action === "pause" || retriesOff || !ctx.hasUI || turnRetries >= MAX_TURN_RETRIES) {
			const why =
				action === "retry" && turnRetries >= MAX_TURN_RETRIES
					? `${cause}, após ${MAX_TURN_RETRIES} tentativas automáticas`
					: cause;
			clearTimeout(retryTimer);
			retryTimer = undefined;
			tell(
				ctx,
				`Objetivo pausado (${why}): "${brief}". O objetivo continua definido; envie uma mensagem para seguir.`,
				"warning",
			);
			return;
		}
		turnRetries += 1;
		const attempt = turnRetries;
		const delay = turnRetryDelayMs(attempt);
		const startedGeneration = generation;
		tell(
			ctx,
			`Objetivo ainda ativo após um turno com falha (${cause}); nova tentativa em ${Math.round(delay / 1000)}s (${attempt}/${MAX_TURN_RETRIES}).`,
			"info",
		);
		clearTimeout(retryTimer);
		retryTimer = setTimeout(() => {
			retryTimer = undefined;
			if (!goal || generation !== startedGeneration || !sessionCtx?.isIdle()) return;
			send(
				`Goal retry ${attempt}/${MAX_TURN_RETRIES} after a failed turn (${cause}: ${brief}). Continue toward the goal.\nGoal: ${goal.condition}`,
				{ kind: "retry", condition: goal.condition },
				{ triggerTurn: true },
			);
		}, delay);
		retryTimer.unref?.();
	}

	function statusText(ctx: SessionReader): string {
		const summary = currentSummary(ctx);
		if (summary) return formatActiveGoal(summary);
		if (achieved) return formatAchievedGoal(achieved);
		return NO_GOAL_TEXT;
	}

	async function showPanel(ctx: ExtensionContext): Promise<void> {
		const active = currentSummary(ctx);
		const state: GoalPanelState = {
			...(active !== undefined ? { active } : {}),
			...(achieved !== undefined ? { achieved } : {}),
		};
		await showGoalPanel(ctx, state);
	}

	registerGoalMessageRenderer(nycode);

	/** `/goal [--budget-tokens N] [--max-minutes M] <condition>`; also the target of `/guided-goal`. */
	async function handleGoal(args: string, ctx: ExtensionCommandContext): Promise<void> {
		sessionCtx = ctx;
		const parsed = parseGoalArgs(args);
		if (parsed.kind === "error") return tell(ctx, parsed.message, "error");
		const condition = parsed.condition;
		if (condition === "") {
			if (ctx.mode !== "tui") return tell(ctx, statusText(ctx), "info");
			await showPanel(ctx);
			return;
		}
		if (isClearAlias(condition)) {
			const cleared = endGoal(ctx, "cleared");
			if (cleared === undefined) tell(ctx, "Nenhum objetivo definido", "info");
			else send(`Goal cleared: ${cleared}`, { kind: "cleared", condition: cleared }, { triggerTurn: false });
			return;
		}
		if (condition.length > GOAL_CONDITION_MAX_CHARS)
			return tell(
				ctx,
				`A condição do objetivo é limitada a ${GOAL_CONDITION_MAX_CHARS} caracteres (recebi ${condition.length})`,
				"error",
			);
		const blocked = goalUnavailable(ctx);
		if (blocked) return tell(ctx, blocked, "error");
		// A read-only planner and a keep-working loop give contradictory orders (ZCode audit finding 15). Executing
		// the plan leaves plan mode, so /plan -> execute -> /goal still works.
		if (planActive)
			return tell(
				ctx,
				"Modo de planejamento ativo: /goal não roda junto com /plan. Saia do plano (executando-o ou com Ctrl+Shift+P) e defina o objetivo depois.",
				"error",
			);
		// A new goal replaces the current one, as Claude documents; the entry written here
		// is the state a resume restores.
		let effectiveBudget = parsed.budget;
		const verify = effectiveBudget?.verify;
		if (verify && !isVerifyTrusted(ctx.cwd, verify)) {
			if (
				ctx.hasUI &&
				(await ctx.ui.confirm("Run this verify command before each goal check?", `${ctx.cwd}\n$ ${verify}`))
			) {
				trustVerifyCommand(ctx.cwd, verify);
			} else {
				tell(ctx, "Comando de verificação não confiado: o objetivo segue sem ele.", "warning");
				if (effectiveBudget) {
					const { verify: _dropped, ...restBudget } = effectiveBudget;
					effectiveBudget = Object.keys(restBudget).length > 0 ? restBudget : undefined;
				}
			}
		}
		activate(ctx, condition, effectiveBudget);
		nycode.appendEntry(GOAL_ENTRY, {
			state: "active",
			condition,
			...(effectiveBudget ? { budget: effectiveBudget } : {}),
		} satisfies GoalEntry);
		if (!ctx.hasUI) tell(ctx, `Objetivo definido: ${condition}`, "info");
		// Setting a goal starts a turn immediately with the condition as the directive; a
		// send during streaming queues it as a follow-up turn.
		send(
			kickoffPrompt(condition),
			{ kind: "set", condition },
			ctx.isIdle() ? { triggerTurn: true } : { triggerTurn: true, deliverAs: "followUp" },
		);
		// A headless run (`nycode -p "/goal ..."`) exits as soon as the command returns, before
		// the kickoff turn runs. Nycode marks the run active synchronously on the send, and the
		// continuations queued at agent_end extend that run, so waiting here holds the
		// process open until the goal resolves, as Claude's -p mode does. The TUI's main
		// loop returns to the editor on its own, so it must not block on the loop.
		if (!ctx.hasUI) await ctx.waitForIdle();
	}

	nycode.registerCommand("goal", {
		description:
			"Set a goal the session keeps working toward until a separate check confirms it is met; /goal shows status, /goal clear stops",
		handler: handleGoal,
	});

	nycode.registerCommand("guided-goal", {
		description: "Build a /goal through a short interview (goal, how to verify, constraints, token budget)",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI || ctx.mode !== "tui")
				return tell(ctx, "/guided-goal só roda no modo interativo; use /goal <condição>.", "error");
			const goalArgs = await interviewGoal(ctx.ui);
			if (goalArgs === undefined) return tell(ctx, "Objetivo guiado cancelado.", "info");
			await handleGoal(goalArgs, ctx);
		},
	});

	nycode.events.on(PLAN_MODE_CHANNEL, (data) => {
		if (isPlanModeState(data)) planActive = data.active;
	});

	// Plan mode asks before entering read-only mode (see goal-state.ts).
	nycode.events.on(GOAL_STATE_CHANNEL, (data) => {
		if (goal) (data as GoalStateRequest).reply();
	});

	nycode.events.on(SUBAGENT_CHANNEL, (data) => {
		if (!isSubagentPhaseEvent(data)) return;
		if (data.phase === "start") running.set(data.agentId, data.agentType);
		else running.delete(data.agentId);
	});

	nycode.on("session_start", (_event, ctx) => {
		// Nycode's CLI builds a fresh extension instance per session replacement; RPC mode can reuse
		// one across sessions, so drop the previous session's goal and
		// timers before reading this session's persisted state.
		sessionCtx = ctx;
		goal = undefined;
		achieved = undefined;
		generation += 1;
		turnUsedTools = false;
		resetStreaks();
		lastTurnError = undefined;
		checkinsDelivered = 0;
		idleCheckins = 0;
		running.clear();
		endDeferral();
		stopRetry();
		stopIndicator(ctx);
		const entry = lastGoalEntry(ctx);
		if (entry?.state !== "active") return;
		// Claude restores a still-active goal on resume with its counters reset.
		activate(ctx, entry.condition, entry.budget);
		tell(ctx, `Objetivo restaurado: ${entry.condition}`, "info");
	});

	nycode.on("session_shutdown", () => {
		stopCheckin();
		stopRetry();
		clearInterval(indicatorTimer);
		indicatorTimer = undefined;
	});

	nycode.on("agent_start", () => {
		turnUsedTools = false;
	});
	nycode.on("tool_execution_start", () => {
		turnUsedTools = true;
	});

	nycode.on("input", (event) => {
		// Only genuine user input resets streaks/check-ins and cancels any pending auto-retry.
		if (event.source === "extension") return;
		resetStreaks();
		idleCheckins = 0;
		stopRetry();
	});

	// On agent_end (not agent_settled) so peer dialogs cannot starve evaluation and continuations stay in-run.
	nycode.on("agent_end", async (event, ctx) => {
		sessionCtx = ctx;
		const last = lastAssistant(event.messages);
		lastTurnError = last?.stopReason === "error" ? (last.errorMessage ?? "unknown error") : undefined;
		// Skip evaluation on user abort or turn error (handled in agent_settled); keep goal active.
		if (!goal || last?.stopReason === "aborted" || lastTurnError !== undefined) return;
		if (running.size > 0) {
			deferEvaluation();
			return;
		}
		endDeferral();
		await evaluate(ctx, event.messages);
	});

	nycode.on("agent_settled", (_event, ctx) => {
		const message = lastTurnError;
		lastTurnError = undefined;
		if (!goal || message === undefined) return;
		const kind = classifyUnrecoverable(message);
		if (!kind) {
			handleTurnError(ctx, message);
			return;
		}
		endGoal(ctx, "cleared");
		const text = `Goal cleared after an unrecoverable error (${kind}): "${message}". Run /goal again to continue.`;
		send(text, { kind: "error" }, { triggerTurn: false });
		tell(
			ctx,
			`Objetivo encerrado após um erro sem recuperação (${kind}): "${message}". Rode /goal de novo para continuar.`,
			"warning",
		);
	});
}
