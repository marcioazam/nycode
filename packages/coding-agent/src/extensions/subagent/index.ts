/**
 * Subagent tool: delegate a task to a named agent running in its own `nycode` process,
 * so it gets an isolated context window.
 *
 * This file is the entry point only: extension wiring, tool registration, and session
 * hooks. The work lives beside it, one concern per module:
 *   dispatch.ts               request dispatch, mode selection, and detachable foreground runs
 *   delegation.ts             eval-gated forkContext and outputSchema support
 *   registry/agents.ts        discovery and frontmatter
 *   core/child.ts             how a child is configured before it is spawned
 *   core/run.ts               spawning one child and parsing its JSON event stream
 *   core/modes.ts             the four ways a request runs, and the project-agent gate
 *   core/params.ts            the tool schema and the types derived from it
 *   fleet/background.ts       detached runs, /tasks state, resume and cancel
 *   registry/registry-text.ts the text /tasks, /agents and completion notices read out
 *   render/render.ts          transcript formatting shared with the parent
 *   transcript/               how a call and its results are drawn (call box, state, tree)
 *
 * Names the tests reach for are re-exported below, so the public surface is this file
 * regardless of which module owns them.
 */
import * as os from "node:os";
import type { AgentToolResult } from "@nycode/agent-core";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { deadlineMs } from "../../core/subagent/deadline.ts";
import { enterScratch } from "../../core/subagent/scratch.ts";
import { cleanupOwnTreeDir, pruneOrphanTreeDirs } from "../../process/tree-cleanup.ts";
import { addPromptSection } from "../_shared/commands/prompt-options.ts";
import { isMcpToolAliases, MCP_TOOLS_CHANNEL } from "../_shared/events/mcp-alias.ts";
import { sessionHasTurns, sessionMailbox } from "../_shared/events/session-mailbox.ts";
import { isSubagentPhaseEvent, PLAN_STATE_CHANNEL, SUBAGENT_CHANNEL } from "../_shared/events/subagent-events.ts";
import { isProjectApprovedSilently } from "../_shared/project/project-approval.ts";
import { setAgentRunner } from "../_shared/seams/agent-run.ts";
import { setBackgroundAgentCounter } from "../_shared/seams/background-agents.ts";
import { sharedSlot } from "../_shared/seams/shared-slot.ts";
import { sanitizeSubagentOutput, sanitizeSubagentText } from "../_shared/util/sanitize-output.ts";
import { skillDirs } from "../claude-skills/index.ts";
import { announceExternalFinish } from "../todo/external.ts";
import { bindPlanModeChannel, buildHookAgent, forkAgent, setKnownMcpAliases } from "./core/child.ts";
import { runBackgroundMode, wantsBackground } from "./core/modes/background.ts";
import { runForkMode, validateForkParams } from "./core/modes/fork.ts";
import { checkProjectAgentGate, type ModeContext } from "./core/modes.ts";
import { type DelegationFlags, type SubagentParamsStatic, subagentParams } from "./core/params.ts";
import { runSingleAgent } from "./core/run.ts";
import type { SingleResult, SubagentDetails } from "./core/types.ts";
import { delegationFlags, delegationOf, registerStructuredOutput } from "./delegation.ts";
import {
	backgroundRegistryResult,
	type CompletionSink,
	gateModeOf,
	invalidModeResult,
	requestedModes,
	runDetachableForeground,
	runForegroundMode,
} from "./dispatch.ts";
import {
	activeBackgroundRuns,
	allBackgroundRuns,
	backgroundRun,
	cancelAllBackgroundRuns,
	type ResumeBackgroundOptions,
	resumeBackgroundRun,
} from "./fleet/background.ts";
import { activeAutoBatchSlots } from "./fleet/detach.ts";
import { startInboxWatcher, stopInboxWatcher } from "./fleet/inbox.ts";
import {
	fleetSourceForUi,
	getFleetSource,
	runningLaneCount,
	sendEnabled,
	stopOwnForegroundRuns,
} from "./fleet/source.ts";
import { ensureFleetDir, removeFleetDir, sweepOrphanFleetDirs } from "./fleet/store.ts";
import { laneCorrelation, laneOutcome, setPlanStep, toolCallScope } from "./fleet/tracker.ts";
import { registerFleetUi } from "./fleet-ui/index.ts";
import { formatCoalescedNotifications, NotificationCoalescer, resolveCoalesceDebounceMs } from "./fork/coalescer.ts";
import { canSpawnSubagents, claimSpawns, maxSubagentDepth, subagentDepth } from "./nesting/index.ts";
import { type AgentConfig, type AgentScope, discoverAgents, subagentSkillRoots } from "./registry/agents.ts";
import {
	agentsListText,
	backgroundCompletionText,
	formatAgentRoster,
	tasksStatusText,
} from "./registry/registry-text.ts";
import { getFinalOutput } from "./render/render.ts";
import { setRoutingSession } from "./routing/apply.ts";
import { filterAllowed } from "./routing/capabilities.ts";
import { registerRoutingCommand } from "./routing/command.ts";
import { loadPolicy, policyFile } from "./routing/policy.ts";
import { registerSessionNotices } from "./session-notices.ts";
import { registerHeadlessSettle } from "./settle/index.ts";
import { createStallWatch, type StallWatch, stallText, stallWarnEnabled } from "./stall/index.ts";
import { registerTeam } from "./team/index.ts";
import { teamEnabled, withTeamTool } from "./team/types.ts";
import { subagentToolDescription } from "./tool-description.ts";
import { renderSubagentCall, renderSubagentResult } from "./transcript/index.ts";

export {
	AGENT_HOOK_SYSTEM,
	agentMemoryDir,
	agentMemorySection,
	buildHookAgent,
	setKnownMcpAliases,
	withMemoryTools,
} from "./core/child.ts";
export { mapWithConcurrencyLimit } from "./core/concurrency.ts";
export { projectAgentGate } from "./core/modes.ts";
export { getNycodeInvocation } from "./core/runner/process.ts";
export {
	agentsListText,
	backgroundCompletionText,
	cancelResultText,
	resumeResultText,
	tasksStatusText,
} from "./registry/registry-text.ts";
// Re-exported so the render formatters stay importable from the subagent entry point,
// where the tests and the tool itself have always reached for them.
export { formatTokens, formatToolCall, formatUsageStats, getDisplayItems, getFinalOutput } from "./render/render.ts";

const fleetSweptSlot = sharedSlot<boolean>("fleet.swept");

export default function subagentExtension(nycode: ExtensionAPI) {
	// A child's private TMPDIR, removed on exit and swept when its owner is proven gone (main session: nothing).
	enterScratch();
	// Child side of outputSchema: a structured_output tool when the parent passed a schema.
	registerStructuredOutput(nycode);
	// Agent panel below the editor, transcript viewer and /tasks browser (main session only).
	const fleetUi = registerFleetUi(nycode, () => {
		try {
			return fleetSourceForUi();
		} catch {
			return undefined;
		}
	});
	// Opt-in agent team (NYCODE_TEAMS=1 or /team on): inert and silent otherwise.
	registerTeam(nycode);
	// Claude's mcp__<server> tool patterns translate against the parent's MCP roster,
	// published by the mcp extension on the shared bus. Optional-chained so a minimal
	// test stub without an event bus can still register the extension.
	// Channel `nycode:plan-state` ({executing, step?, done, total}, published by plan-mode): optional, absent = no planStep on the lanes.
	nycode.events?.on(PLAN_STATE_CHANNEL, (data) => {
		const step =
			typeof data === "object" &&
			data !== null &&
			"executing" in data &&
			data.executing === true &&
			"step" in data &&
			typeof data.step === "number"
				? data.step
				: undefined;
		setPlanStep(step);
	});
	nycode.events?.on(MCP_TOOLS_CHANNEL, (data) => {
		if (isMcpToolAliases(data)) setKnownMcpAliases(data);
	});
	if (nycode.events) bindPlanModeChannel(nycode.events);

	// The hooks extension holds Claude's idle_prompt while a background run is live.
	setBackgroundAgentCounter(() => activeBackgroundRuns());
	// A background run outlives a session switch, and this instance's Nycode throws once its
	// session is replaced; completions go to whichever instance's session is current.
	const results = sessionMailbox("subagent-results");
	const coalescer = new NotificationCoalescer({
		debounceMs: resolveCoalesceDebounceMs(),
		onFlush: (items) => {
			const content = formatCoalescedNotifications(items);
			const triggerTurn = items.some((item) => item.triggerTurn);
			results.deliver((current, startsTurn) => {
				current.sendMessage(
					{ customType: "subagent-background", content, display: true },
					{ triggerTurn: triggerTurn && startsTurn },
				);
			});
		},
	});
	const shouldCoalesce = (): boolean => activeBackgroundRuns() + activeAutoBatchSlots() > 0;

	const notifyBackgroundCompletion = (run: Parameters<CompletionSink>[0], userResume?: string): void => {
		const { output: rawOutput, stderr: rawStderr, ...rest } = run;
		const output = rawOutput
			? sanitizeSubagentOutput(rawOutput, { agent: run.agent, runId: run.id }).text
			: rawOutput;
		const stderr = rawStderr ? sanitizeSubagentText(rawStderr).text : rawStderr;
		const sanitizedRun = {
			...rest,
			...(output !== undefined ? { output } : {}),
			...(stderr !== undefined ? { stderr } : {}),
		};
		results.deliver((current, startsTurn) => {
			current.events.emit(SUBAGENT_CHANNEL, {
				phase: "stop",
				agentType: run.agent,
				agentId: run.id,
				...(output !== undefined ? { lastAssistantMessage: output } : {}),
			});
			const reminder = announceExternalFinish(
				current,
				`subagent:${run.id}`,
				run.state === "done",
				`${run.agent}, ${run.state}`,
			);
			const text = backgroundCompletionText(sanitizedRun, userResume);
			coalescer.enqueue(
				{
					id: run.id,
					agent: run.agent,
					state: run.state,
					content: reminder ? `${text}\n${reminder}` : text,
					triggerTurn: startsTurn,
				},
				{ immediate: !shouldCoalesce() },
			);
		});
	};

	// Stall clock (NYCODE_SUBAGENT_STALL_WARN=1, ZCode audit finding 15): a background run quiet for 15 min and more
	// gets a warning the coordinator reads; armed when a run starts, cleared when the session ends.
	const stallWatch: StallWatch | undefined = stallWarnEnabled()
		? createStallWatch(allBackgroundRuns, (run, quietMs) =>
				results.deliver((current, startsTurn) =>
					current.sendMessage(
						{ customType: "subagent-stall", content: stallText(run, quietMs), display: true },
						{ triggerTurn: startsTurn },
					),
				),
			)
		: undefined;
	if (stallWatch)
		nycode.events?.on(SUBAGENT_CHANNEL, (data) => {
			if (isSubagentPhaseEvent(data) && data.phase === "start") stallWatch.arm();
		});
	// Headless sessions wait for their background runs (NYCODE_SUBAGENT_HEADLESS_SETTLE=1, ZCode audit finding 25).
	registerHeadlessSettle(nycode);
	registerSessionNotices(nycode);
	// Claude's experimental `type: "agent"` hooks spawn a read-only subagent to verify a
	// condition. The hooks extension reaches it through the agent-run seam; register a
	// runner that reuses the same single-run machinery as the subagent tool. cwd and the
	// available model list are captured per session so a hook run lands in the right repo.
	let hookCwd = process.cwd();
	let hookModels: ReadonlyArray<{ id: string }> = [];
	// Captured per session like cwd: a named agent resolved for a fork skill or an agent
	// hook must respect project trust the way the tool path does, or an unapproved repo's
	// .claude/agents entry (which wins a name clash) would run on its own say-so.
	let hookAgentScope: AgentScope = "user";
	// The same session values the tool path computes per call: a named agent's skills: list
	// resolves against these roots, and its project or local memory needs the approval.
	let hookApproved = false;
	let hookSkillRoots: string[] = [];
	// The cwd of a trusted project, whose own routing policy file replaces the global one.
	let routingCwd: string | undefined;

	// Discovery walks the plugin cache, the builtin dir, and every agent dir, parsing
	// each file: dozens of fs ops per call. The roster injection below runs every turn
	// for a list that almost never changes mid-session, so it reuses one discovery per
	// (cwd, scope), dropped on session_start. The tool's execute() keeps rediscovering
	// per invocation, so a just-added agent is still runnable without a restart.
	let rosterCache: { key: string; agents: AgentConfig[] } | null = null;
	let routingPolicy = loadPolicy();
	let delegation: DelegationFlags = { fork: false, schema: false };

	const syncSession = (ctx: ExtensionContext) => {
		const projectApproved = isProjectApprovedSilently(ctx);
		const skillRoots = subagentSkillRoots(
			ctx.cwd,
			skillDirs(ctx.cwd, os.homedir(), projectApproved),
			projectApproved,
		);
		let availableModels: ReturnType<ExtensionContext["modelRegistry"]["getAvailable"]> = [];
		try {
			availableModels = ctx.modelRegistry?.getAvailable?.() ?? [];
		} catch {
			// Minimal extension stubs may omit or fail getAvailable().
		}
		const effort = nycode.getThinkingLevel?.();
		setRoutingSession({
			catalog: availableModels.map((m) => ({
				key: `${m.provider}/${m.id}`,
				...(m.cost?.output !== undefined ? { cost: m.cost.output } : {}),
			})),
			...(ctx.model ? { model: `${ctx.model.provider}/${ctx.model.id}` } : {}),
			...(effort !== undefined ? { effort } : {}),
			...(projectApproved ? { trustedCwd: ctx.cwd } : {}),
			treeLimits: delegation.v2 === true,
		});
		return { projectApproved, skillRoots, availableModels };
	};

	nycode.on("session_start", (_event, ctx) => {
		rosterCache = null;
		const flags = delegationFlags(nycode);
		const approved = isProjectApprovedSilently(ctx);
		routingCwd = approved ? ctx.cwd : undefined;
		const projectPolicy = loadPolicy(policyFile(process.env, routingCwd));
		// Re-register only on a change: the tool's description and schema carry the policy and delegation fields.
		if (
			JSON.stringify(projectPolicy) !== JSON.stringify(routingPolicy) ||
			JSON.stringify(flags) !== JSON.stringify(delegation)
		) {
			routingPolicy = projectPolicy;
			delegation = flags;
			registerSubagentTool();
		}
		const sessionState = syncSession(ctx);
		hookCwd = ctx.cwd;
		hookApproved = sessionState.projectApproved;
		hookAgentScope = hookApproved ? "both" : "user";
		hookSkillRoots = sessionState.skillRoots;
		hookModels = sessionState.availableModels;
		setAgentRunner(async (request) => {
			if (process.env.NYCODE_SUBAGENT) throw new Error("agent hooks do not run inside a subagent");
			const named = request.agent
				? discoverAgents(hookCwd, hookAgentScope).agents.find((a) => a.name === request.agent)
				: undefined;
			const agent = named ?? (request.fullTools ? forkAgent(request) : buildHookAgent(request));
			const result = await runSingleAgent({
				defaultCwd: hookCwd,
				agents: [agent],
				agentName: agent.name,
				task: request.prompt,
				...(request.signal ? { signal: request.signal } : {}),
				makeDetails: (results): SubagentDetails => ({
					mode: "single",
					agentScope: "user",
					projectAgentsDir: null,
					results,
				}),
				availableModels: hookModels,
				skillRoots: hookSkillRoots,
				projectApproved: hookApproved,
				onUsage: (provider, model, usage, note) =>
					nycode.appendUsage?.(request.fullTools ? "subagent" : "hook", provider, model, usage, note),
			});
			return getFinalOutput(result.messages);
		});
		results.attach(nycode, sessionHasTurns(ctx));
		if (process.env.NYCODE_SUBAGENT !== "1" && subagentDepth() === 0) {
			pruneOrphanTreeDirs(os.tmpdir());
		}
		stallWatch?.arm();
		if (subagentDepth() === 0 && (ctx.hasUI || teamEnabled() || sendEnabled())) {
			ensureFleetDir(); // undefined (unsafe root) disables the fleet: currentFleetDir stays unset
			if (!fleetSweptSlot.get()) {
				fleetSweptSlot.set(true);
				sweepOrphanFleetDirs();
			}
			getFleetSource({
				resume: (id, text, fromUser = true) =>
					resumeBackgroundRun(id, text, (run) => notifyBackgroundCompletion(run, fromUser ? text : undefined)) ===
					"resumed",
			});
		} else if (subagentDepth() > 0) {
			startInboxWatcher(nycode);
		}
	});

	nycode.on("agent_start", () => {
		results.markPrompted(nycode);
		coalescer.setBusy(true);
	});
	nycode.on("agent_settled", () => coalescer.setBusy(false));
	nycode.on("session_tree", () => {
		results.advanceGeneration();
	});

	nycode.on("session_shutdown", (event, ctx) => {
		coalescer.dispose();
		results.detach(nycode);
		stopInboxWatcher();
		stallWatch?.stop();
		// Quit kills detached children; same-process session switch (new/resume/fork) keeps them and warns once; reload keeps registry silent.
		if (event.reason === "quit") {
			cancelAllBackgroundRuns();
			if (subagentDepth() === 0) {
				stopOwnForegroundRuns();
				removeFleetDir();
			}
		}
		if (process.env.NYCODE_SUBAGENT !== "1" && subagentDepth() === 0) {
			cleanupOwnTreeDir(process.env, os.tmpdir(), { hasLiveBackgroundRuns: activeBackgroundRuns() > 0 });
		}
		if (event.reason === "quit") return;
		if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") {
			const active = activeBackgroundRuns() + runningLaneCount();
			if (active > 0)
				ctx.ui?.notify(
					`${active} background run${active === 1 ? "" : "s"} still active; /tasks to inspect`,
					"warning",
				);
		}
	});

	// Injects discovered agent descriptions into the prompt; project agents require silent prior trust.
	nycode.on("before_agent_start", (event, ctx) => {
		if (!canSpawnSubagents() || !nycode.getActiveTools().includes("subagent")) return;
		const scope: AgentScope = isProjectApprovedSilently(ctx) ? "both" : "user";
		const key = `${scope}\n${ctx.cwd}`;
		if (rosterCache?.key !== key) rosterCache = { key, agents: discoverAgents(ctx.cwd, scope).agents };
		const agents = filterAllowed(rosterCache.agents);
		if (agents.length === 0) return;
		const roster = formatAgentRoster(agents, ctx.model?.contextWindow);
		const text = `Delegate isolated tasks with the subagent tool ({agent, task}). Available agents:\n${roster}`;
		if (addPromptSection(event, "subagents", text)) return;
		return { systemPrompt: `${event.systemPrompt}\n\n## Subagents\n\n${text}` };
	});

	// A function so /subagents-setup can re-register it: the description and schema carry the routing policy.
	const registerSubagentTool = (): void => {
		nycode.registerTool({
			name: "subagent",
			label: "Subagent",
			description: subagentToolDescription(routingPolicy, delegation),
			parameters: subagentParams(routingPolicy !== undefined, delegation),

			// The call id rides an AsyncLocalStorage: every lane the call starts (any mode, fg or bg) records it in its fleet record.
			execute: (toolCallId, params, signal, onUpdate, ctx) =>
				toolCallScope.run(toolCallId, async (): Promise<AgentToolResult<SubagentDetails>> => {
					const agentScope: AgentScope = params.agentScope ?? (isProjectApprovedSilently(ctx) ? "both" : "user");
					if (!canSpawnSubagents()) {
						return {
							content: [
								{
									type: "text",
									text: `Nested subagent runs are not allowed: this session is at depth ${subagentDepth()}, the cap is ${maxSubagentDepth()} (NYCODE_SUBAGENT_MAX_DEPTH). Do the work here or report back to your parent.`,
								},
							],
							details: { mode: "single", agentScope, projectAgentsDir: null, results: [] },
						};
					}
					const discovery = discoverAgents(ctx.cwd, agentScope);
					const agents = filterAllowed(discovery.agents);

					const { hasChain, hasTasks, modeCount } = requestedModes(params);

					const makeDetails =
						(mode: "single" | "parallel" | "chain") =>
						(results: SingleResult[]): SubagentDetails => ({
							mode,
							agentScope,
							projectAgentsDir: discovery.projectAgentsDir,
							results,
						});

					let resumeOptions: ResumeBackgroundOptions | undefined;
					if (params.resume) {
						const { projectApproved, skillRoots, availableModels } = syncSession(ctx);
						const targetRun = backgroundRun(params.resume);
						const matched = targetRun
							? agents
									.map(withTeamTool)
									.find((a) => a.name === targetRun.agent && (a.source !== "project" || projectApproved))
							: undefined;
						// The routing fields join the schema only while a policy is saved.
						const request: SubagentParamsStatic = params;
						resumeOptions = {
							request,
							...(matched ? { agent: matched } : {}),
							availableModels,
							skillRoots,
						};
					}
					const registryResult = backgroundRegistryResult(
						params,
						nycode,
						notifyBackgroundCompletion,
						makeDetails,
						resumeOptions,
					);
					if (registryResult) return registryResult;

					if (params.fork === true) {
						const forkInvalid = validateForkParams(params);
						if (forkInvalid) {
							return { content: [{ type: "text", text: forkInvalid }], details: makeDetails("single")([]) };
						}
						const budgetError = claimSpawns(1);
						if (budgetError)
							return { content: [{ type: "text", text: budgetError }], details: makeDetails("single")([]) };
						const { projectApproved, skillRoots, availableModels } = syncSession(ctx);
						const forkMode: ModeContext = {
							agents,
							defaultCwd: ctx.cwd,
							signal,
							onUpdate,
							makeDetails,
							skillRoots,
							availableModels,
							projectApproved,
						};
						return runForkMode(params, ctx, toolCallId, forkMode, nycode);
					}

					if (modeCount !== 1) return invalidModeResult(agents, makeDetails);

					// Gate repo-controlled project agents before any run (background included).
					const gateResult = await checkProjectAgentGate(
						params,
						agents,
						ctx,
						discovery.projectAgentsDir,
						gateModeOf(hasChain, hasTasks),
						makeDetails,
					);
					if (gateResult) return gateResult;

					const budgetError = claimSpawns(
						hasChain ? (params.chain?.length ?? 1) : hasTasks ? (params.tasks?.length ?? 1) : 1,
					);
					if (budgetError)
						return {
							content: [{ type: "text", text: budgetError }],
							details: makeDetails(gateModeOf(hasChain, hasTasks))([]),
						};

					// Read after the project-agent gate above so an approval granted there counts.
					const { projectApproved, skillRoots, availableModels } = syncSession(ctx);
					const callParams: SubagentParamsStatic = params;
					const timeoutMs = deadlineMs(callParams.timeout_ms);
					const treeLimits = delegation.v2 ? { timeoutMs } : undefined;

					// Root interactive TUI: single, parallel and chain run in the background unless background: false.
					const interactive = ctx.mode === "tui" && subagentDepth() === 0;
					const batch = hasChain || hasTasks;
					const delegated = delegationOf(params, delegation, ctx, batch);
					if (typeof delegated === "string")
						return {
							content: [{ type: "text", text: delegated }],
							details: makeDetails(gateModeOf(hasChain, hasTasks))([]),
						};
					const dispatchGeneration = results.generation();
					// A delegated call needs its result processed here (structured output), so it stays in the foreground.
					if (!delegated && !(interactive && batch) && wantsBackground(params, agents, interactive))
						return runBackgroundMode(params, {
							agents: agents.map(withTeamTool),
							defaultCwd: ctx.cwd,
							nycode,
							deliver: (delivery) => {
								results.deliverInGeneration(dispatchGeneration, delivery);
							},
							makeDetails,
							skillRoots,
							availableModels,
							projectApproved,
							coalescer,
							shouldCoalesce,
							...(treeLimits ? { treeLimits } : {}),
						});

					const mode: ModeContext = {
						agents,
						defaultCwd: ctx.cwd,
						signal,
						onUpdate,
						makeDetails,
						skillRoots,
						availableModels,
						projectApproved,
						onUsage: (provider, model, usage, note) => {
							try {
								results.deliver((current) => current.appendUsage?.("subagent", provider, model, usage, note));
							} catch {
								nycode.appendUsage?.("subagent", provider, model, usage, note);
							}
						},
						...(delegated ? { delegation: delegated } : {}),
						...(treeLimits ? { treeLimits } : {}),
						// D15: a lane ends after /reload, when this instance's `nycode` throws; the event goes through the mailbox (the current instance) and can never fail the lane.
						onPhase: (phase, agentType, agentId, lastAssistantMessage) => {
							try {
								const payload = {
									phase,
									agentType,
									agentId,
									...(lastAssistantMessage === undefined ? {} : { lastAssistantMessage }),
									...laneCorrelation(),
									...(phase === "stop" ? laneOutcome(agentId) : {}),
								};
								results.deliver((current) => current.events.emit(SUBAGENT_CHANNEL, payload));
							} catch {
								// The current session refused it; the lane's result must not depend on the event.
							}
						},
					};

					if (subagentDepth() === 0 && ctx.hasUI && !delegated) {
						const deliver = (text: string): void => {
							try {
								// A /tree rewind or branch switch since dispatch fences the result out (main's generation guard).
								if (results.generation() !== dispatchGeneration) return;
								coalescer.enqueue(
									{
										id: toolCallId,
										agent: params.agent ?? "batch",
										state: "done",
										content: text,
										triggerTurn: true,
									},
									{ immediate: !shouldCoalesce() },
								);
							} catch {
								// The current session refused it; nothing else can take it.
							}
						};
						return runDetachableForeground(
							params,
							mode,
							deliver,
							makeDetails(gateModeOf(hasChain, hasTasks))([]),
							interactive && batch && params.background !== false,
						);
					}
					return runForegroundMode(params, mode);
				}),

			renderCall: (args, theme) => renderSubagentCall(args, theme),

			renderResult: (result, { expanded, isPartial }, theme, context) =>
				renderSubagentResult(result, { expanded, isPartial }, theme, context.args),
		});
	};
	registerSubagentTool();
	// /subagents-setup: which models and efforts spawned subagents may use (docs/subagent-routing-2026-11-13.md).
	registerRoutingCommand(nycode, () => {
		routingPolicy = loadPolicy(policyFile(process.env, routingCwd));
		registerSubagentTool();
	});

	// Claude's /tasks: background-run status at a glance, returning immediately without
	// interrupting the agent; the only other way to see these is to ask the model.
	nycode.registerCommand("tasks", {
		description: "Show background subagent runs",
		handler: async (
			_args,
			ctx,
		) => /* NOSONAR typescript:S7503 - the host types a command handler as returning Promise<void> */ {
			// Interactive main session: the browser of every run in the tree (any depth, any state).
			if (ctx.hasUI && subagentDepth() === 0) return fleetUi.openTasks(ctx);
			ctx.ui.notify(tasksStatusText(allBackgroundRuns()), "info");
		},
	});

	// Claude's /agents: the discovered roster with sources and paths. Approval is read
	// silently, like the roster above: project agents list only once the project is trusted.
	nycode.registerCommand("agents", {
		description: "List discovered subagents and where they come from",
		handler: async (
			_args,
			ctx,
		) => /* NOSONAR typescript:S7503 - the host types a command handler as returning Promise<void> */ {
			const { agents } = discoverAgents(ctx.cwd, isProjectApprovedSilently(ctx) ? "both" : "user");
			ctx.ui.notify(agentsListText(agents), "info");
		},
	});
}
