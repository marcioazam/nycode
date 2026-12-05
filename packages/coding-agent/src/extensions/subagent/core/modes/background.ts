/**
 * Background subagent dispatch: target validation, worktree/prompt setup, cap check,
 * fleet start, and completion delivery (with optional notification coalescing).
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "../../../../core/extensions/types.ts";
import type { SessionMailbox } from "../../../_shared/events/session-mailbox.ts";
import { SUBAGENT_CHANNEL } from "../../../_shared/events/subagent-events.ts";
import { runSubagentStartHooks } from "../../../_shared/events/subagent-hooks.ts";
import { cliSettings } from "../../../_shared/settings/cli-settings.ts";
import { sanitizeSubagentOutput, sanitizeSubagentText } from "../../../_shared/util/sanitize-output.ts";
import { announceExternalFinish, announceExternalStart } from "../../../todo/external.ts";
import { childRunEnv, traceparentEnv, turnKillLimit } from "../../env/child-env.ts";
import { activeBackgroundRuns, MAX_BACKGROUND_RUNS, startBackgroundRun } from "../../fleet/background.ts";
import { activeAutoBatchSlots } from "../../fleet/detach.ts";
import { laneCorrelation, laneOutcome, toolCallScope } from "../../fleet/tracker.ts";
import type { NotificationCoalescer } from "../../fork/coalescer.ts";
import { type TreeLimits, watchRun } from "../../nesting/limits.ts";
import { type AgentConfig, resolveModelAlias } from "../../registry/agents.ts";
import { backgroundCompletionText } from "../../registry/registry-text.ts";
import { resolveSpawn } from "../../routing/apply.ts";
import { checkTypedText, withOutputContract } from "../../typed-output/index.ts";
import {
	agentHooksEnv,
	agentInvocationArgs,
	agentMemoryPromptSection,
	applyCallOverrides,
	childPromptBody,
	type PreparedTaskArg,
	prepareTaskArg,
	unresolvedToolsError,
	withMemoryTools,
	worktreeIsolationEnv,
} from "../child.ts";
import type { MakeDetails, SubagentParamsStatic, ToolResult } from "../params.ts";
import type { RunAgentOptions } from "../run.ts";
import { getNycodeInvocation, removeTmpPrompt, writePromptToTempFile } from "../runner/process.ts";
import { type AgentWorktree, cleanupAgentWorktree, createAgentWorktree } from "../worktree.ts";

/** Whether a run belongs in the background: the caller asked, or Claude's
 * `background: true` frontmatter keeps the agent there even on a foreground ask
 * (single mode). `defaultBackground` (root interactive TUI) also backgrounds a call (single, parallel or chain)
 * that left `background` unset; an explicit `background: false` keeps it in the foreground. */
export function wantsBackground(
	params: { background?: boolean; agent?: string },
	agents: AgentConfig[],
	defaultBackground = false,
): boolean {
	if (params.background) return true;
	if (params.agent !== undefined && agents.find((a) => a.name === params.agent)?.background === true) return true;
	return defaultBackground && params.background === undefined;
}

/** Background runs plus automatically detached batches share one cap. */
function backgroundCapReached(): boolean {
	return activeBackgroundRuns() + activeAutoBatchSlots() >= MAX_BACKGROUND_RUNS;
}

function backgroundCapResult(makeDetails: MakeDetails): ToolResult {
	return {
		content: [
			{
				type: "text",
				text: `Too many background runs (max ${MAX_BACKGROUND_RUNS} running). Wait for one to finish; check progress with {status: true}.`,
			},
		],
		details: makeDetails("single")([]),
	};
}

type BackgroundTarget = { kind: "target"; task: string; agent: AgentConfig } | { kind: "refusal"; result: ToolResult };

/** The agent and task a background request names, or the refusal when it names no
 * runnable single-mode target. */
function backgroundTarget(
	params: SubagentParamsStatic,
	agents: AgentConfig[],
	makeDetails: MakeDetails,
): BackgroundTarget {
	const task = params.task;
	const agentName = params.agent;
	if (!task || !agentName) {
		return {
			kind: "refusal",
			result: {
				content: [{ type: "text", text: "background: true requires single mode (agent + task)." }],
				details: makeDetails("single")([]),
			},
		};
	}
	const agent = agents.find((a) => a.name === agentName);
	if (!agent) {
		const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
		return {
			kind: "refusal",
			result: {
				content: [{ type: "text", text: `Unknown agent: "${agentName}". Available agents: ${available}.` }],
				details: makeDetails("single")([]),
			},
		};
	}
	const toolsError = unresolvedToolsError(agent);
	if (toolsError) {
		return {
			kind: "refusal",
			result: {
				content: [{ type: "text", text: toolsError }],
				details: makeDetails("single")([]),
			},
		};
	}
	return { kind: "target", task, agent };
}

/** Everything runBackgroundMode needs from the surrounding execute() call, grouped so
 * the parameter list stays in bounds. */
export interface BackgroundContext {
	agents: AgentConfig[];
	defaultCwd: string;
	nycode: ExtensionAPI;
	/** Hands the completion to the session current when the run ends, which after a
	 * /new, /resume, /fork or /reload is not the one whose Nycode started it. */
	deliver: SessionMailbox["deliver"];
	makeDetails: MakeDetails;
	skillRoots: string[];
	availableModels: ReadonlyArray<{ id: string }>;
	projectApproved: boolean;
	/** experimental.subagentV2: deadline and verified changes (nesting/limits.ts). */
	treeLimits?: TreeLimits;
	onUsage?: RunAgentOptions["onUsage"];
	/** Optional debounced coalescer so concurrent background completions wake the parent once. */
	coalescer?: NotificationCoalescer;
	/** Returns true when sibling background runs are still live or parent is busy. */
	shouldCoalesce?: () => boolean;
}

export async function runBackgroundMode(params: SubagentParamsStatic, context: BackgroundContext): Promise<ToolResult> {
	const { agents, defaultCwd, nycode, deliver, makeDetails, skillRoots, availableModels, projectApproved } = context;
	const target = backgroundTarget(params, agents, makeDetails);
	if (target.kind === "refusal") return target.result;
	// Per-call isolation and turn cap (Claude Code audit) and output contract (OhMyPi audit finding 15), as the
	// foreground path applies them.
	const { outputSchema } = params;
	const overridden = applyCallOverrides(target.agent, {
		...(params.isolation !== undefined ? { isolation: params.isolation } : {}),
		...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
	});
	const agent: AgentConfig = params.isolated ? { ...overridden, isolation: "worktree" } : overridden;
	const task = outputSchema ? withOutputContract(target.task, outputSchema) : target.task;
	if (backgroundCapReached()) {
		return backgroundCapResult(makeDetails);
	}
	const runCwd = params.cwd ?? defaultCwd;
	// Anchor project/local memory at the session project (defaultCwd), which is the one
	// projectApproved gated; see the foreground path for why runCwd must not be used.
	const memorySection = agentMemoryPromptSection(agent, defaultCwd, projectApproved);
	const routed = resolveSpawn(agent, params, task);
	const args = agentInvocationArgs(
		memorySection ? { ...routed.agent, tools: withMemoryTools(routed.agent.tools) } : routed.agent,
		resolveModelAlias(routed.agent.modelAlias, availableModels),
	);
	args.push(...routed.args);
	// The parent's --settings and --setting-sources, as for a foreground child (run.ts).
	args.push(...cliSettings().forwardArgs);
	let tmpPrompt: { dir: string; filePath: string } | undefined;
	let preparedTask: PreparedTaskArg | undefined;
	let worktree: AgentWorktree | undefined;
	let watch: ReturnType<typeof watchRun> | undefined;
	let started = false;
	const promptBody = childPromptBody(routed.agent, skillRoots, memorySection);
	try {
		if (promptBody.trim()) {
			tmpPrompt = await writePromptToTempFile(agent.name, promptBody);
			// Claude: the agent body replaces the default system prompt (see the
			// foreground path).
			args.push("--system-prompt", tmpPrompt.filePath);
		}
		// The same isolation boundary as the foreground path: no worktree, no run. Created
		// after the temp prompt, so a prompt write that throws has nothing to leak; the cap
		// refusal below removes it again.
		if (agent.isolation === "worktree") {
			const created = await createAgentWorktree(runCwd, agent.name);
			// Frozen cross-module return contract with worktree tests outside EXT33.
			if ("error" in created) {
				removeTmpPrompt(tmpPrompt);
				return {
					content: [
						{
							type: "text",
							text: `isolation: worktree could not be created for ${agent.name}: ${created.error}`,
						},
					],
					details: makeDetails("single")([]),
				};
			}
			worktree = created;
		}
		// Preset id lets SubagentStart hooks run pre-spawn with the run's actual id.
		const presetId = `bg-${randomUUID().slice(0, 8)}`;
		const startContexts = await runSubagentStartHooks(agent.name, presetId);
		preparedTask = prepareTaskArg(task, startContexts);
		args.push(...preparedTask.args);
		const launcher = getNycodeInvocation([]);
		const baseEnv: Record<string, string> = {
			...agentHooksEnv(agent, presetId),
			...childRunEnv(agent),
			// G2: same trace nesting as the foreground path (run.ts).
			...traceparentEnv(toolCallScope.getStore()),
			...worktreeIsolationEnv(worktree?.dir, runCwd),
			...(agent.maxTurns ? { NYCODE_SUBAGENT_MAX_TURNS: String(agent.maxTurns) } : {}),
		};
		watch = watchRun(presetId, worktree?.dir ?? runCwd, task, context.treeLimits);
		const activeTmpPrompt = tmpPrompt;
		const activeTmpTask = preparedTask.tmpFile;
		const activeWorktree = worktree;
		// Checked again after the awaits above: automatic batches may have taken the room meanwhile.
		const id = backgroundCapReached()
			? null
			: startBackgroundRun(
					agent.name,
					task,
					{
						command: launcher.command,
						args: [...launcher.args, ...args],
						cwd: activeWorktree?.dir ?? runCwd,
						env: { ...baseEnv, ...routed.env },
						baseEnv,
						launcher: { command: launcher.command, prefixArgs: launcher.args },
						agentConfig: agent,
						...(memorySection !== undefined ? { memorySection } : {}),
						skillRoots,
						availableModels,
						...(activeTmpPrompt ? { promptBody } : {}),
						...(turnKillLimit(agent) !== undefined ? { maxTurns: turnKillLimit(agent) } : {}),
					},
					(run) => {
						removeTmpPrompt(activeTmpPrompt);
						removeTmpPrompt(activeTmpTask);
						for (const note of watch?.finish() ?? []) run.output = `${run.output ?? ""}\n${note}`.trim();
						if (outputSchema && run.state === "done") {
							const checked = checkTypedText(run.output ?? "", outputSchema);
							run.output =
								checked.kind === "valid"
									? checked.text
									: `${run.output ?? ""}\n[outputSchema: ${checked.reason}]`.trim();
						}
						const finish = (): void => {
							// A delivery that throws must not escape: driveRun's catch covers the synchronous
							// path, but the worktree branch reaches here from an async continuation outside it.
							try {
								const sanitizedRun = {
									...run,
									...(run.output !== undefined
										? {
												output: run.output
													? sanitizeSubagentOutput(run.output, { agent: run.agent, runId: run.id }).text
													: run.output,
											}
										: {}),
									...(run.stderr !== undefined
										? { stderr: run.stderr ? sanitizeSubagentText(run.stderr).text : run.stderr }
										: {}),
								};
								deliver((current) => {
									current.events.emit(SUBAGENT_CHANNEL, {
										phase: "stop",
										agentType: run.agent,
										agentId: run.id,
										...laneOutcome(run.id),
										...(sanitizedRun.output?.trim()
											? { lastAssistantMessage: sanitizedRun.output.trim() }
											: {}),
									});
									// todo.sync: one reminder line naming the waiting item (undefined when off).
									const reminder = announceExternalFinish(
										current,
										`subagent:${run.id}`,
										run.state === "done",
										`${run.agent}, ${run.state}`,
									);
									const text = backgroundCompletionText(sanitizedRun);
									const content = reminder ? `${text}\n${reminder}` : text;
									if (context.coalescer) {
										context.coalescer.enqueue(
											{ id: run.id, agent: run.agent, state: run.state, content, triggerTurn: true },
											{ immediate: !(context.shouldCoalesce?.() ?? true) },
										);
									} else {
										current.sendMessage(
											{
												customType: "subagent-background",
												content,
												display: true,
											},
											{ triggerTurn: true },
										);
									}
								});
							} catch {
								// The current session refused it; nothing else can take it.
							}
						};
						if (!activeWorktree) {
							finish();
							return;
						}
						// Cleanup only removes a pristine worktree; a kept one is reported in the
						// completion text so the parent knows where the changes live.
						void cleanupAgentWorktree(runCwd, activeWorktree)
							.then((outcome) => {
								if (outcome === "kept")
									run.output =
										`${run.output ?? ""}\n[isolation: worktree kept at ${activeWorktree.dir} (branch ${activeWorktree.branch}); the agent's changes live there]`.trim();
							})
							.catch(() => {})
							.finally(finish);
					},
					presetId,
				);
		if (id === null) {
			watch?.finish();
			// Lost the cap race to a parallel batch: the atomic check inside startBackgroundRun
			// refused. A pristine worktree is removed by the same cleanup a finished run uses.
			removeTmpPrompt(tmpPrompt);
			removeTmpPrompt(preparedTask.tmpFile);
			if (worktree) await cleanupAgentWorktree(runCwd, worktree).catch(() => {});
			return backgroundCapResult(makeDetails);
		}
		started = true;
		nycode.events.emit(SUBAGENT_CHANNEL, {
			phase: "start",
			agentType: agent.name,
			agentId: id,
			...laneCorrelation(),
		});
		announceExternalStart(nycode, `subagent:${id}`, `subagent ${agent.name} ${id}`);
		return {
			content: [
				{
					type: "text",
					text: `Started background run ${id} (${agent.name}). A notification will arrive on completion; check progress with {status: true}.${routed.note ? `\n${routed.note}` : ""}`,
				},
			],
			details: makeDetails("single")([]),
		};
	} catch (error) {
		if (!started) {
			watch?.finish();
			removeTmpPrompt(tmpPrompt);
			removeTmpPrompt(preparedTask?.tmpFile);
			if (worktree) await cleanupAgentWorktree(runCwd, worktree).catch(() => {});
		}
		throw error;
	}
}
