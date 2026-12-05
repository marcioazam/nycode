/**
 * Plan Mode Extension
 *
 * Read-only exploration mode for safe code analysis.
 * When enabled, only read-only tools are available.
 *
 * Features:
 * - /plan [description] to enter (and start a task), Ctrl+Shift+P to toggle
 * - Bash restricted to allowlisted read-only commands
 * - Extracts numbered plan steps from "Plan:" sections
 * - [DONE:n] markers to complete steps during execution
 * - Progress tracking widget during execution
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage } from "@nycode/ai";
import { Key } from "@nycode/tui";
import { getAgentDir } from "../../config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { isBypassOn } from "../../core/permissions/bypass-state.ts";
import {
	type ApprovedPlanSnapshot,
	DriftWatch,
	executionFraming,
	FramingLatch,
	type PlanPhase,
	planningFraming,
	readSnapshot,
	snapshotPlan,
} from "../../core/plan/framing.ts";
import { createPhaseProfiles } from "../../core/plan/phase-profile.ts";
import type { SessionEntry } from "../../core/session/session-manager.ts";
import { resolveNycodeSettings } from "../../core/settings/settings-nycode.ts";
import { PLAN_MODE_CHANNEL, TODO_STEP_DONE_CHANNEL } from "../_shared/events/plan-mode-state.ts";
import { isGoalActive } from "../_shared/goal/goal-state.ts";
import type { UiTheme } from "../subagent/fleet-ui/panel.ts";
import { hudTheme } from "../subagent/fleet-ui/style/palette.ts";
import { type PlanActionHost, promptPlanNextAction, startExecution } from "./actions/clear-context.ts";
import { registerEnterPlanModeTool, registerPlanModeCompleteTool } from "./actions/enter-tool.ts";
import { resolvePlanWorkflowSkillPath } from "./actions/skill-path.ts";
import { openPlanFile, planMarkdown } from "./manage.ts";
import {
	buildPlanResetHandoff,
	findLast,
	findLastExecuteIndex,
	getTextContent,
	holdOf,
	isAssistantMessage,
	isCancelled,
	PLAN_ACTIVE_SLOT,
	PLAN_CHILD_ENV,
	PLAN_ENDED_NOTE,
	PLAN_MODE_TOOLS,
	PLAN_STATE_CHANNEL,
	readPlanFileSafe,
	registerPlanPermissionController,
} from "./messages.ts";
import { PlanModal, planTitle } from "./modal.ts";
import { markCompletedSteps, restoredPlanState, type TodoItem, todoRowsProgress, todosToItems } from "./plan-tasks.ts";
import { isSafeCommand } from "./policy/bash-allowlist.ts";
import { isPlanModeToolAllowed, type PlanToolPolicy, plansDir } from "./policy/tool-policy.ts";
import { donePaint, fmtSent, sentTimestamp } from "./render/done-paint.ts";
import { renderDoneTags } from "./render/done-view.ts";
import { PlanSection, setPlanPath } from "./section.ts";
import { createStepPublisher } from "./sync/todo-sync.ts";

export default function planModeExtension(nycode: ExtensionAPI): void {
	let planModeEnabled = false;
	// read-only agents may carry bash (A5); without this their child bash could write outside plan mode's rules
	const planChild = process.env[PLAN_CHILD_ENV] === "1";
	const planSection = new PlanSection();
	// Management keys of the Plan section (skip, pause, open) reach the agent and the desktop through here.
	planSection.host = {
		notify: (text, trigger) => {
			// Idle: the note rides with the user's next prompt (a resume starts the turn); running: it steers the current run.
			if (trigger || lastCtx?.isIdle() === false) nycode.sendUserMessage(text, { deliverAs: "steer" });
			else nycode.sendMessage({ customType: "plan-note", content: text, display: false }, { deliverAs: "nextTurn" });
		},
		abort: () => lastCtx?.abort(),
		persist: () => persistState(),
		ask: async (title) => (await lastCtx?.ui.input(title, "")) ?? undefined,
		open: async (markdown) => {
			let file = planFile && existsSync(planFile) ? planFile : "";
			if (!file) {
				file = join(mkdtempSync(join(tmpdir(), "nycode-plan-")), "plan.md");
				writeFileSync(file, markdown, { mode: 0o600, flag: "wx" });
			}
			return (await openPlanFile(file)) ? undefined : `não consegui abrir: ${file}`;
		},
		// `o` and the footer button: the plan in an overlay. Terminal only: print/RPC modes have nothing to show it on.
		show: (items) => {
			const ctx = lastCtx;
			try {
				if (!ctx?.hasUI || typeof ctx.ui.custom !== "function") return; // RPC: custom() resolves at once, showing nothing
				let title = "Plan";
				const file = executionMode && planFile ? planFile : undefined;
				try {
					if (file) title = planTitle(readFileSync(file, "utf8"));
				} catch {
					// no plan file yet: the default title
				}
				const open = (): void =>
					void planSection.host?.open(planMarkdown(items)).then((msg) => msg && ctx.ui.notify(msg, "warning"));
				void ctx.ui
					.custom<void>(
						(tui, theme, _kb, done) =>
							new PlanModal(items, { title, file }, hudTheme(theme as unknown as UiTheme), {
								done: () => done(),
								open,
								rows: () =>
									Math.max(
										6,
										Math.floor(((tui as { terminal?: { rows?: number } }).terminal?.rows ?? 24) * 0.8),
									),
							}),
						{
							overlay: true,
							overlayOptions: { anchor: "center", width: "80%", maxHeight: "80%" },
						},
					)
					.catch(() => {});
			} catch {
				// stale session context: nothing to open
			}
		},
	};
	let executionMode = false;
	const latch = new FramingLatch();
	const drift = new DriftWatch();
	let approved: ApprovedPlanSnapshot | undefined;
	const profiles = createPhaseProfiles(
		nycode,
		() => resolveNycodeSettings(nycode.getSettings(), process.env).plan.profiles,
	);
	let profilePhase: PlanPhase = "idle";
	const phase = (): PlanPhase =>
		planModeEnabled ? "planning" : executionMode && todoItems.length > 0 ? "executing" : "idle";
	let todoItems: TodoItem[] = [];
	// Set by a PLAN WAITING / PLAN BLOCKED line of the last reply; cleared when the next prompt starts (D3).
	let hold: "waiting" | "blocked" | undefined;
	// JSON of the last plan-mode entry written or restored: an identical state is not appended again (D1).
	let lastPersisted = "";
	let lastProgress = "";
	const steps = createStepPublisher(nycode);
	// Step titles from the latest execution: endExecution clears todoItems, while rendered tags may repaint afterward.
	let finishedTodos: TodoItem[] = [];
	// Data/hora do envio das mensagens do assistente (mensagens em streaming não trazem timestamp na 1ª chamada: cacheia a hora real).
	const sentTimes = new Map<string, number>();
	// Só a exibição: a sessão, o modelo e markCompletedSteps seguem com a tag [DONE:n] literal.
	nycode.registerMarkdownTransformer?.(
		(markdown, context) => {
			const paint = donePaint(lastCtx, context.isStreaming);
			const ts = sentTimestamp(context, markdown, sentTimes);
			const sentAt = Number.isFinite(ts) && ts > 0 ? fmtSent(ts) : "";
			const activeSteps =
				todoItems.length > 0 ? todoItems : finishedTodos.length > 0 ? finishedTodos : externalTodos;
			return renderDoneTags(markdown, activeSteps, paint, context.isStreaming, context.availableWidth, true, sentAt);
		},
		{ messageTypes: ["assistant"] },
	);
	let planFromTool = false;
	let savedTools: string[] = [];
	/** Every tool Nycode had registered when the set was saved, active or not: a tool outside it
	 * was registered later, and Nycode activated it on top of whatever set was in force. */
	let toolsAtSave = new Set<string>();
	/** Plan file of this session, fixed when plan mode is entered. */
	let planFile = "";
	/** Lint rejections since the last accepted plan or the last entry into plan mode. */
	let lintRejections = 0;
	/** One-shot deterministic handoff summary armed when the user picks fresh-context execution. */
	let pendingPlanReset: string | undefined;

	function readPlanConfig(): { plansDirectory?: string; showClearContextOnPlanAccept: boolean } {
		const rawPlan = (nycode.getSettings()?.plan ?? {}) as {
			plansDirectory?: unknown;
			showClearContextOnPlanAccept?: unknown;
		};
		return {
			...(typeof rawPlan.plansDirectory === "string" ? { plansDirectory: rawPlan.plansDirectory } : {}),
			showClearContextOnPlanAccept:
				typeof rawPlan.showClearContextOnPlanAccept === "boolean" ? rawPlan.showClearContextOnPlanAccept : true,
		};
	}

	function effectivePlansDir(ctx?: ExtensionContext): string {
		return plansDir(readPlanConfig().plansDirectory, ctx?.cwd);
	}

	function ensurePlanFile(ctx: ExtensionContext): void {
		if (planFile) return;
		const sid = (ctx.sessionManager as { getSessionId?: () => string }).getSessionId?.();
		const id = sid ? sid.slice(0, 8) : `plan-${Date.now()}`;
		planFile = join(effectivePlansDir(ctx), `${new Date().toISOString().slice(0, 10)}-${id}.md`);
		setPlanPath(planFile);
	}

	/** Registry and user allowlist the plan-mode verdict reads; fresh on each call (MCP servers connect late, settings reload). */
	const toolPolicy = (ctx?: ExtensionContext): PlanToolPolicy => ({
		tools: nycode.getAllTools?.() ?? [],
		userReadOnly: resolveNycodeSettings(nycode.getSettings(), process.env).plan.readOnlyTools,
		...(ctx?.cwd !== undefined ? { cwd: ctx.cwd } : {}),
		...(planFile ? { activePlanFile: planFile } : {}),
	});

	const registeredTools = (): Set<string> => new Set((nycode.getAllTools?.() ?? []).map((tool) => tool.name));

	function enterPlanTools(ctx?: ExtensionContext): void {
		savedTools = nycode.getActiveTools();
		toolsAtSave = registeredTools();
		nycode.setActiveTools(planActiveTools(ctx));
	}

	/** The fixed plan set plus the MCP tools that were active and are read-only (readOnlyHint or the user's list). */
	function planActiveTools(ctx?: ExtensionContext): string[] {
		const policy = toolPolicy(ctx);
		const dir = effectivePlansDir(ctx);
		const mcp = savedTools.filter((t) => t.startsWith("mcp__") && isPlanModeToolAllowed(t, {}, dir, policy).ok);
		return [...PLAN_MODE_TOOLS.filter((t) => savedTools.includes(t)), ...mcp];
	}

	/** Put back the saved set, plus any tool registered since: Nycode activates a late one (an MCP
	 * server past its connect window) on top of the restricted set, and overwriting with the
	 * snapshot dropped it for the rest of the session. A tool that was registered but not
	 * active at entry is not late, and stays out. */
	function restoreTools(): void {
		if (savedTools.length === 0) return;
		const late = nycode.getActiveTools().filter((name) => !toolsAtSave.has(name) && !savedTools.includes(name));
		nycode.setActiveTools([...savedTools, ...late]);
		savedTools = [];
		toolsAtSave = new Set();
	}

	/** Hooks and subagent spawners read plan-mode state from this bus channel and slot (no global process.env mutation). */
	function publishPlanState(): void {
		(globalThis as Record<symbol, unknown>)[PLAN_ACTIVE_SLOT] = planModeEnabled;
		nycode.events.emit(PLAN_MODE_CHANNEL, { active: planModeEnabled });
	}

	nycode.registerFlag("plan", {
		description: "Start in plan mode (read-only exploration)",
		type: "boolean",
		default: false,
	});

	function updateStatus(ctx: ExtensionContext): void {
		if (phase() !== profilePhase) {
			profilePhase = phase();
			void profiles.enter(profilePhase, ctx);
		}
		// Footer status
		// No plan step counter in the status line while executing (user request 2026-11-13).
		if (planModeEnabled && !executionMode) {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("warning", "⏸ plan"));
		} else {
			ctx.ui.setStatus("plan-mode", undefined);
		}

		// Checklist: the Plan section below the status line (title, done/total, bounded scrolling body, rule).
		lastCtx = ctx;
		// The todo tool keeps its own list during execution: a `todo d/t` summary on the footer shows it (D4).
		const doingText = externalTodos.find((t) => t.doing && !t.completed)?.text;
		const todo =
			executionMode && externalTodos.length > 0
				? {
						...todoRowsProgress(externalTodos),
						...(doingText !== undefined ? { doing: doingText } : {}),
					}
				: undefined;
		planSection.update(ctx, executionMode ? todoItems : externalTodos, executionMode ? "plan" : "todo", {
			hold: executionMode ? hold : undefined,
			todo,
		});
		publishProgress();
	}

	// Todos from the todo tool (todo.ts) share this list when no plan is executing: always in the Plan section, never in the chat.
	let externalTodos: TodoItem[] = [];
	let lastCtx: ExtensionContext | undefined;
	nycode.events.on("nycode:todos", (data) => {
		if (!Array.isArray(data)) return;
		const rows: Array<{ id: number; text: string; status: string; reason?: string }> = [];
		for (const entry of data) {
			if (typeof entry !== "object" || entry === null) continue;
			const r = entry as Record<string, unknown>;
			if (typeof r.id !== "number" || typeof r.text !== "string" || typeof r.status !== "string") continue;
			rows.push({
				id: r.id,
				text: r.text,
				status: r.status,
				...(typeof r.reason === "string" ? { reason: r.reason } : {}),
			});
		}
		externalTodos = todosToItems(rows);
		if (!lastCtx) return;
		try {
			if (executionMode) updateStatus(lastCtx);
			else planSection.update(lastCtx, externalTodos, "todo");
		} catch {
			lastCtx = undefined; // stale session context
		}
	});

	function togglePlanMode(ctx: ExtensionContext): void {
		// Read-only planning under a /goal that keeps the session working gives contradictory orders (ZCode audit finding 15).
		if (!planModeEnabled && isGoalActive(nycode.events)) {
			ctx.ui.notify("A /goal is active: plan mode cannot run alongside it. Run /goal clear first.", "warning");
			return;
		}
		planModeEnabled = !planModeEnabled;
		executionMode = false;
		todoItems = [];
		planFromTool = false;
		lintRejections = 0;

		if (planModeEnabled) {
			ensurePlanFile(ctx);
			enterPlanTools(ctx);
			ctx.ui.notify(`Plan mode enabled. Tools: ${nycode.getActiveTools().join(", ")}`);
		} else {
			restoreTools();
			nycode.sendMessage(
				{ customType: "plan-mode-ended", content: PLAN_ENDED_NOTE, display: false },
				{ deliverAs: "nextTurn" },
			);
			ctx.ui.notify("Plan mode disabled. Full access restored.");
		}
		// Persist the toggle so a resume does not restore a state the user left.
		persistState();
		publishPlanState();
		updateStatus(ctx);
	}

	function planPayload(): Record<string, unknown> {
		return {
			enabled: planModeEnabled,
			todos: todoItems,
			executing: executionMode,
			// The exact plan text approved, to report a plan file edited after approval.
			...(approved ? { approved } : {}),
			// The pre-plan tool set has to survive with the state that caused it to shrink.
			// /reload rebuilds this extension with an empty snapshot while Nycode carries the
			// restricted tools into the new runtime, so a restore has no way to work out
			// what was active before plan mode unless it was written down here.
			savedTools,
			// Skip marks and the user's pause survive /reload and resume (D7); the step clocks do not.
			marks: executionMode ? planSection.exportMarks() : [],
			paused: executionMode && planSection.paused,
		};
	}

	/** Appends the plan state only when it differs from the last one written or restored (D1: a turn_end used to append it unchanged). */
	function persistState(): void {
		publishProgress();
		const data = planPayload();
		const json = JSON.stringify(data);
		if (json === lastPersisted) return;
		lastPersisted = json;
		nycode.appendEntry("plan-mode", data);
	}

	function publishProgress(): void {
		const open = todoItems.find((t) => !t.completed);
		const progress = {
			executing: executionMode,
			...(executionMode && open ? { step: open.step } : {}),
			done: todoItems.filter((t) => t.completed).length,
			total: todoItems.length,
		};
		if (executionMode) steps.publish(lastCtx, todoItems);
		const json = JSON.stringify(progress);
		if (json === lastProgress) return;
		lastProgress = json;
		nycode.events.emit(PLAN_STATE_CHANNEL, progress);
	}

	function endExecution(ctx: ExtensionContext, content: string, customType = "plan-complete"): void {
		nycode.sendMessage({ customType, content, display: true }, { triggerTurn: false });
		executionMode = false;
		approved = undefined;
		finishedTodos = todoItems;
		todoItems = [];
		steps.end(lastCtx);
		restoreTools();
		updateStatus(ctx);
		persistState(); // Save cleared state so resume doesn't restore old execution mode
	}

	// Announce completion and reset once every step is done
	function finalizeCompletedExecution(ctx: ExtensionContext): void {
		if (!todoItems.every((t) => t.completed)) return;
		const completedList = todoItems.map((t) => `~~${t.text}~~`).join("\n");
		endExecution(ctx, `**Plan Complete!**\n\n${completedList}`);
	}

	const planActionHost: PlanActionHost = {
		getTodoItems: () => todoItems,
		getPlanFile: () => planFile,
		beginExecutionState: (ctx) => {
			planModeEnabled = false;
			executionMode = todoItems.length > 0;
			planFromTool = false;
			restoreTools();
			publishPlanState();
			updateStatus(ctx);
			// The approved text, so a later edit of the plan file is reported as drift (achado 17).
			approved = planFile ? snapshotPlan(planFile) : undefined;
			persistState();
		},
		clearPlanFromTool: () => {
			planFromTool = false;
		},
		shouldShowClearContext: () => readPlanConfig().showClearContextOnPlanAccept,
		startFreshExecution: (ctx) => startFreshExecution(ctx),
	};

	function startFreshExecution(ctx: ExtensionContext): void {
		pendingPlanReset = buildPlanResetHandoff(planFile || undefined, readPlanFileSafe(planFile), todoItems);
		// Append a custom boundary entry so compaction drops prior exploration while keeping plan-gate / /tree intact.
		nycode.appendEntry("plan-mode-reset", { planFile });
		let finished = false;
		const resume = () => {
			if (finished) return;
			finished = true;
			pendingPlanReset = undefined;
			startExecution(nycode, ctx, planActionHost);
		};
		if (typeof ctx.compact === "function") ctx.compact({ onComplete: resume, onError: resume });
		else resume();
	}

	registerEnterPlanModeTool(nycode, {
		isActive: () => planModeEnabled,
		enter: (ctx) => {
			if (!planModeEnabled) togglePlanMode(ctx);
		},
	});

	// Rebuild completion state from assistant messages after the last execute marker
	function rescanCompletion(entries: SessionEntry[]): void {
		const executeIndex = findLastExecuteIndex(entries);
		const messages: AssistantMessage[] = [];
		for (let i = executeIndex + 1; i < entries.length; i++) {
			const entry = entries[i];
			if (entry?.type === "message" && isAssistantMessage(entry.message)) {
				messages.push(entry.message);
			}
		}
		markCompletedSteps(messages.map(getTextContent).join("\n"), todoItems);
	}

	nycode.registerCommand("plan", {
		description:
			"Enter plan mode; an optional description starts that task (leave with Ctrl+Shift+P or by executing the plan)",
		handler: async (
			args,
			ctx,
		) => /* NOSONAR typescript:S7503 - Nycode types a command handler as returning Promise<void> */ {
			const task = args.trim();
			if (!planModeEnabled) togglePlanMode(ctx);
			// Claude's wording with no plan yet; with one, only the first sentence applies.
			else if (!task)
				ctx.ui.notify(
					todoItems.length > 0 ? "Already in plan mode." : "Already in plan mode. No plan written yet.",
					"info",
				);
			if (!planModeEnabled) return; // refused (a /goal is active): the task must not run outside plan mode
			// A bare send throws (and is silently swallowed) while the agent is streaming.
			if (task) nycode.sendUserMessage(task, ctx.isIdle() ? {} : { deliverAs: "followUp" });
		},
	});

	registerPlanModeCompleteTool(nycode, {
		isActive: () => planModeEnabled,
		ensurePlanFile: (ctx) => {
			if (!planFile) ensurePlanFile(ctx);
			return planFile;
		},
		getLintRejections: () => lintRejections,
		setLintRejections: (count) => {
			lintRejections = count;
		},
		acceptPlan: (todos) => {
			todoItems = todos;
			planFromTool = true;
			persistState();
		},
	});

	nycode.registerCommand("plan-todos", {
		description: "Show current plan todo list",
		handler: async (
			_args,
			ctx,
		) => /* NOSONAR typescript:S7503 - Nycode types a command handler as returning Promise<void> */ {
			if (todoItems.length === 0) {
				ctx.ui.notify("No todos. Create a plan first with /plan", "info");
				return;
			}
			const list = todoItems
				.map((item, i) => `${i + 1}. ${item.text}${item.completed ? " · concluída" : ""}`)
				.join("\n");
			ctx.ui.notify(`Plan Progress:\n${list}`, "info");
		},
	});

	nycode.registerShortcut(Key.ctrlShift("p"), {
		description: "Toggle plan mode",
		handler: async (ctx) => togglePlanMode(ctx), // NOSONAR typescript:S7503 - Nycode catches only a rejected promise from a shortcut handler (Promise.resolve(handler()).catch)
	});

	// Enforce plan mode at call time, not only through the active-tool set: Nycode
	// activates tools registered after the restriction was applied (an MCP server
	// connecting during session_start, or a mid-session list_changed refresh), so the
	// set alone leaks write-capable tools into plan mode.
	nycode.on("tool_call", (event, ctx) => {
		if (!planModeEnabled) {
			if (!planChild) return;
			if (event.toolName === "edit" || event.toolName === "write")
				return {
					block: true,
					reason: `Plan mode (parent session): ${event.toolName} blocked in a read-only subagent.`,
				};
			if (event.toolName === "bash" && !isSafeCommand(String(event.input.command ?? "")))
				return {
					block: true,
					reason: `Plan mode (parent session): command blocked (not allowlisted) in a read-only subagent.\nCommand: ${String(event.input.command)}`,
				};
			return;
		}
		if (!PLAN_MODE_TOOLS.includes(event.toolName) && !event.toolName.startsWith("mcp__")) {
			return {
				block: true,
				reason: `Plan mode: tool blocked (read-only mode). Press Ctrl+Shift+P to leave plan mode first.\nTool: ${event.toolName}`,
			};
		}
		ensurePlanFile(ctx);
		const verdict = isPlanModeToolAllowed(event.toolName, event.input, effectivePlansDir(ctx), toolPolicy(ctx));
		if (!verdict.ok) {
			return {
				block: true,
				reason: `Plan mode: ${event.toolName} blocked (${verdict.reason}). Plan file: ${planFile}`,
			};
		}
		// Only the user's agent files: a project agent with an allowlisted name could carry write tools.
		if (event.toolName === "subagent" && !event.input.status && event.input.cancel === undefined)
			event.input.agentScope = "user";
		if (event.toolName !== "bash") return;

		const command = typeof event.input.command === "string" ? event.input.command : "";
		if (!isSafeCommand(command)) {
			return {
				block: true,
				reason: `Plan mode: command blocked (not allowlisted). Press Ctrl+Shift+P to leave plan mode first.\nCommand: ${command}`,
			};
		}
	});

	// One-shot zero-LLM compaction handler for "Clear context and execute the plan" (#93).
	nycode.on("session_before_compact", (event) => {
		if (pendingPlanReset === undefined) return;
		const summary = pendingPlanReset;
		pendingPlanReset = undefined;
		const latestEntryId = event.branchEntries.at(-1)?.id ?? event.preparation.firstKeptEntryId;
		return {
			compaction: {
				summary,
				firstKeptEntryId: latestEntryId,
				tokensBefore: event.preparation.tokensBefore,
			},
		};
	});

	// Plan/execution context, once per phase (FramingLatch), plus a notice when an approved plan file drifted.
	nycode.on("before_agent_start", (_event, ctx) => {
		if (hold) {
			hold = undefined;
			updateStatus(ctx);
		}
		if (planModeEnabled) ensurePlanFile(ctx);
		const emission = latch.next(phase());
		const remaining = todoItems.filter((t) => !t.completed).map((t) => `${t.step}. ${t.text}`);
		const parts = [
			emission.kind === "enter_planning"
				? planningFraming(planFile, resolvePlanWorkflowSkillPath(getAgentDir()))
				: undefined,
			emission.kind === "enter_executing" ? executionFraming(remaining.join("\n")) : undefined,
			phase() === "executing" ? drift.check(approved) : undefined,
		].filter((part) => part !== undefined);
		if (parts.length === 0) return;
		const customType = planModeEnabled ? "plan-mode-context" : "plan-execution-context";
		return { message: { customType, content: parts.join("\n\n"), display: false } };
	});
	nycode.on("session_compact", () => latch.reset());

	// Track progress after each turn
	nycode.on("turn_end", (event, ctx) => {
		if (!executionMode || todoItems.length === 0) return;
		if (!isAssistantMessage(event.message)) return;

		const text = getTextContent(event.message);
		const nextHold = holdOf(text);
		const holdChanged = nextHold !== hold;
		hold = nextHold;
		if (markCompletedSteps(text, todoItems) > 0 || holdChanged) {
			updateStatus(ctx);
		}
		persistState();
	});

	// Only the end of the plan or an explicit PLAN CANCELLED ends it: Esc, send-now, chat or a run that
	// stops without progress leave plan mode and execution as they are.
	nycode.on("agent_end", async (event, ctx) => {
		const last = [...event.messages].reverse().find(isAssistantMessage);
		if (executionMode && todoItems.length > 0) {
			if (isCancelled(last)) {
				const remaining = todoItems
					.filter((t) => !t.completed)
					.map((t) => `${t.step}. ${t.text}`)
					.join("\n");
				endExecution(
					ctx,
					`**Plan cancelled** at the user's request. Unfinished steps:\n\n${remaining}`,
					"plan-cancelled",
				);
			} else finalizeCompletedExecution(ctx);
			return;
		}

		if (!planModeEnabled) return;
		if (isCancelled(last)) {
			togglePlanMode(ctx);
			return;
		}
		// The menu only follows a plan accepted by plan_mode_complete in a run the user did not interrupt; under
		// bypass there is no menu (the plan executes at once), so no UI is needed.
		if (!planFromTool || last?.stopReason === "aborted" || (!ctx.hasUI && !isBypassOn())) return;
		planFromTool = false;
		await promptPlanNextAction(nycode, ctx, planActionHost);
	});

	// Rebuilds the plan from the current branch: session start/resume (`fromFlag`: the --plan flag applies) and /tree or rewind (D6).
	function restoreFromBranch(ctx: ExtensionContext, fromFlag: boolean): void {
		// Nycode's CLI builds a fresh extension instance per session replacement; RPC mode can reuse
		// one across sessions, so clear prior state first there too: a fresh
		// session (/new, no plan entry) must not inherit the last session's plan or execution.
		planModeEnabled = false;
		lintRejections = 0;
		executionMode = false;
		todoItems = [];
		finishedTodos = [];
		planFromTool = false;
		planFile = "";
		pendingPlanReset = undefined;
		steps.reset();

		hold = undefined;
		if (fromFlag && nycode.getFlag("plan") === true) {
			planModeEnabled = true;
		}

		// The current branch only: getEntries() lists every branch in the file, so after a
		// rewind past a plan it would resurrect the abandoned plan and its tool restriction.
		const entries = ctx.sessionManager.getBranch();

		// Restore persisted state. The entry is JSON on disk, so every field is checked
		// before it is used: savedTools reaches nycode.setActiveTools.
		const planModeEntry = findLast(
			entries,
			(e: { type: string; customType?: string }) => e.type === "custom" && e.customType === "plan-mode",
		) as { data?: unknown } | undefined;
		const restored = restoredPlanState(planModeEntry?.data);

		planModeEnabled = restored.enabled ?? planModeEnabled;
		todoItems = restored.todos ?? todoItems;
		// Titles for already-rendered [DONE:n] tags: plan completion persists an empty list, so fall back to the last entry with steps.
		if (todoItems.length === 0) {
			const withTodos = findLast(
				entries,
				(e: { type: string; customType?: string; data?: unknown }) =>
					e.type === "custom" &&
					e.customType === "plan-mode" &&
					(restoredPlanState(e.data).todos?.length ?? 0) > 0,
			) as { data?: unknown } | undefined;
			finishedTodos = restoredPlanState(withTodos?.data).todos ?? [];
		}
		executionMode = restored.executing ?? executionMode;
		approved = executionMode
			? readSnapshot((planModeEntry?.data as { approved?: unknown } | undefined)?.approved)
			: undefined;
		const savedMarks = (planModeEntry?.data ?? {}) as { marks?: unknown; paused?: unknown };
		planSection.restore(executionMode ? savedMarks : undefined, executionMode && planModeEntry !== undefined);
		publishPlanState();

		// On resume: re-scan messages after the last "plan-mode-execute" to rebuild
		// completion state without picking up [DONE:n] from previous plans
		const isResume = planModeEntry !== undefined;
		if (isResume && executionMode && todoItems.length > 0) {
			rescanCompletion(entries);
			// On hold when the branch ends on a PLAN WAITING / PLAN BLOCKED reply (D3).
			const lastMessage = findLast(entries, (e) => e.type === "message");
			if (lastMessage?.type === "message" && isAssistantMessage(lastMessage.message)) {
				hold = holdOf(getTextContent(lastMessage.message));
			}
		}

		if (planModeEnabled) {
			ensurePlanFile(ctx);
			// Restoring into plan mode is the only case the recorded snapshot is for.
			// Re-reading the active set here would capture the restriction Nycode carried
			// across /reload and cost the session edit and write for good; applying the
			// snapshot when plan mode is off would instead push a stale set over whatever
			// Nycode has registered since, so it stays scoped to this branch.
			savedTools = restored.savedTools ?? nycode.getActiveTools();
			toolsAtSave = registeredTools();
			nycode.setActiveTools(planActiveTools(ctx));
			// --plan enters plan mode without ever toggling, so nothing has persisted yet
			// and a /reload would find no snapshot to restore from. Record it now, while
			// the active set still says what was there before the restriction.
			//
			// Only with no entry at all: an entry written before this field existed means
			// the active set has already been through a restore and may be the restriction
			// itself. Those tools are lost for this process either way, but persisting a
			// guess would write the loss into the session file, where a later resume would
			// inherit it instead of starting over.
			if (!planModeEntry) persistState();
		} else {
			// A prior session in this instance may have shrunk the tool set; undo that when
			// the restored/fresh state is not plan mode.
			restoreTools();
		}
		lastPersisted = planModeEntry ? JSON.stringify(planPayload()) : "";
		updateStatus(ctx);
		if (!executionMode) steps.end(ctx); // branch without an active plan: clear any linked todo items
	}
	nycode.on("session_start", (_event, ctx) => restoreFromBranch(ctx, true));
	nycode.on("session_tree", (_event, ctx) => restoreFromBranch(ctx, false));

	// Linked item completed via the todo tool: same effect as a [DONE:n] tag (plan completion still runs on agent_end).
	nycode.events.on(TODO_STEP_DONE_CHANNEL, (data) => {
		const step = (data as { step?: unknown } | undefined)?.step;
		const item = executionMode ? todoItems.find((t) => t.step === step) : undefined;
		if (!item || item.completed) return;
		item.completed = true;
		try {
			if (lastCtx) updateStatus(lastCtx);
		} catch {
			lastCtx = undefined; // stale session context
		}
		persistState();
	});

	// Semantic controller for Shift+Tab and /permissions plan (Claude compatibility).
	registerPlanPermissionController(nycode, () => planModeEnabled === true, togglePlanMode);

	nycode.on("session_shutdown", (_event, ctx) => planSection.shutdown(ctx));
}
