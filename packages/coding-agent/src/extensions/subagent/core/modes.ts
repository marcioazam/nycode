/**
 * Execution-mode handlers for the subagent tool: the project-agent confirmation gate,
 * foreground chain, parallel, and single modes. Background and fork modes live in
 * `./modes/background.ts` and `./modes/fork.ts` and are re-exported here for callers.
 */

import * as path from "node:path";
import type { ExtensionContext } from "../../../core/extensions/types.ts";
import { sanitizeInline } from "../../../core/tools/renderers/format.ts";
import { isProjectApproved } from "../../_shared/project/project-approval.ts";
import { sanitizeSubagentOutput, sanitizeSubagentText } from "../../_shared/util/sanitize-output.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import { capForContext } from "../../_shared/web/output-guard.ts";
import type { Delegation } from "../delegation.ts";
import { framedReport } from "../handback/index.ts";
import { parallelConcurrency } from "../nesting/index.ts";
import type { TreeLimits } from "../nesting/limits.ts";
import { type AgentConfig, resolveModelAlias } from "../registry/agents.ts";
import { getFinalOutput } from "../render/render.ts";
import type { SpawnRequest } from "../routing/apply.ts";
import {
	classifyProviderStopReason,
	isRateLimitSignal,
	MAX_PARALLEL_TASKS,
	mapWithConcurrencyAndPrefixStagger,
	ProviderStopError,
	resolvePrefixStaggerMs,
} from "./concurrency.ts";
import type {
	ChainStepParam,
	MakeDetails,
	SubagentMode,
	SubagentParamsStatic,
	TaskItemParam,
	ToolResult,
	TypedCall,
} from "./params.ts";
import { type OnUpdateCallback, type RunAgentOptions, runSingleAgent, type SubagentPhaseSink } from "./run.ts";
import type { SingleResult } from "./types.ts";

/**
 * Decide how to gate project-scoped agents, whose system prompt and tools are
 * repo-controlled. Untrusted projects require interactive confirmation, and are
 * refused when headless; trusted projects run unless confirmProjectAgents asks
 * for a prompt anyway.
 */
export function projectAgentGate(
	projectAgentCount: number,
	trusted: boolean,
	hasUI: boolean,
	confirmProjectAgents: boolean,
): "allow" | "confirm" | "refuse" {
	if (projectAgentCount === 0) return "allow";
	if (trusted && !confirmProjectAgents) return "allow";
	if (hasUI) return "confirm";
	return trusted ? "allow" : "refuse";
}

/** Everything a mode handler needs from the surrounding execute() call. */
export interface ModeContext {
	agents: AgentConfig[];
	defaultCwd: string;
	signal: AbortSignal | undefined;
	onUpdate: OnUpdateCallback | undefined;
	makeDetails: MakeDetails;
	onPhase?: SubagentPhaseSink;
	skillRoots: string[];
	availableModels: ReadonlyArray<{ id: string }>;
	projectApproved: boolean;
	onUsage?: RunAgentOptions["onUsage"];
	/** Eval-gated forkContext/outputSchema of a single-mode call (delegation.ts). */
	delegation?: Delegation;
	/** experimental.subagentV2: deadline and verified changes per run (nesting/limits.ts). */
	treeLimits?: TreeLimits;
}

export async function checkProjectAgentGate(
	params: SubagentParamsStatic,
	agents: AgentConfig[],
	ctx: ExtensionContext,
	projectAgentsDir: string | null,
	gateMode: SubagentMode,
	makeDetails: MakeDetails,
): Promise<ToolResult | null> {
	const requestedAgentNames = new Set<string>();
	if (params.agent) requestedAgentNames.add(params.agent);
	for (const step of params.chain ?? []) requestedAgentNames.add(step.agent);
	for (const t of params.tasks ?? []) requestedAgentNames.add(t.agent);
	const requestedProjectAgents = [...requestedAgentNames]
		.map((name) => agents.find((a) => a.name === name))
		.filter((a): a is AgentConfig => a?.source === "project");

	// No project agents means nothing repo-controlled to gate; skip the approval check so a
	// user-scope run never prompts or persists a trust decision it does not need.
	if (requestedProjectAgents.length === 0) return null;

	// isProjectTrusted alone is true for a repo Nycode never asked about; see project-approval.
	const approved = await isProjectApproved(ctx);
	const gate = projectAgentGate(
		requestedProjectAgents.length,
		approved,
		ctx.hasUI,
		params.confirmProjectAgents ?? false,
	);
	// Agent names and paths come from repo-controlled frontmatter/filesystem; strip control
	// sequences and collapse whitespace so they cannot forge prompt lines or terminal escapes.
	const names = requestedProjectAgents.map((a) => sanitizeInline(a.name).replace(/\s+/g, " ").trim()).join(", ");
	if (gate === "refuse") {
		return {
			content: [
				{
					type: "text",
					text: `Project-local agents (${names}) require a trusted project; refusing in non-interactive mode.`,
				},
			],
			details: makeDetails(gateMode)([]),
		};
	}
	if (gate === "confirm") {
		// Each agent knows where it was loaded from; projectAgentsDir only ever held the project's nycode agents dir.
		const dirs = [
			...new Set(
				requestedProjectAgents.map((a) => sanitizeInline(path.dirname(a.filePath)).replace(/\s+/g, " ").trim()),
			),
		];
		const dir = dirs.join(", ") || (projectAgentsDir ? sanitizeInline(projectAgentsDir) : "(unknown)");
		const ok = await ctx.ui.confirm(
			"Run project-local agents?",
			`Agents: ${names}\nSource: ${dir}\n\nProject agents are repo-controlled. Only continue for trusted repositories.`,
		);
		if (!ok)
			return {
				content: [{ type: "text", text: "Canceled: project-local agents not approved." }],
				details: makeDetails(gateMode)([]),
			};
	}
	return null;
}

function sharedRunContext(mode: ModeContext) {
	return {
		defaultCwd: mode.defaultCwd,
		agents: mode.agents,
		skillRoots: mode.skillRoots,
		availableModels: mode.availableModels,
		projectApproved: mode.projectApproved,
		...(mode.signal !== undefined ? { signal: mode.signal } : {}),
		...(mode.onPhase !== undefined ? { onPhase: mode.onPhase } : {}),
		...(mode.treeLimits !== undefined ? { treeLimits: mode.treeLimits } : {}),
		...(mode.onUsage !== undefined ? { onUsage: mode.onUsage } : {}),
	};
}

export async function runChainMode(chain: ChainStepParam[], mode: ModeContext): Promise<ToolResult> {
	const { onUpdate, makeDetails } = mode;
	const results: SingleResult[] = [];
	let previousOutput = "";

	for (const [i, step] of chain.entries()) {
		// Function replacement: a string here would interpret $-patterns in the output.
		const taskWithContext = step.task.replaceAll("{previous}", () => previousOutput);

		// Create update callback that includes all previous results
		const chainUpdate: OnUpdateCallback | undefined = onUpdate
			? (partial) => {
					// Combine completed results with current streaming result
					const currentResult = partial.details?.results[0];
					if (currentResult) {
						const allResults = [...results, currentResult];
						onUpdate({
							content: partial.content,
							details: makeDetails("chain")(allResults),
						});
					}
				}
			: undefined;

		const result = await runSingleAgent({
			...sharedRunContext(mode),
			agentName: step.agent,
			task: taskWithContext,
			...(step.cwd !== undefined ? { cwd: step.cwd } : {}),
			step: i + 1,
			...(chainUpdate !== undefined ? { onUpdate: chainUpdate } : {}),
			makeDetails: makeDetails("chain"),
			request: step,
			...(step.isolation !== undefined ? { isolation: step.isolation } : {}),
			...(step.maxTurns !== undefined ? { maxTurns: step.maxTurns } : {}),
		});
		results.push(result);

		const isError = result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted";
		if (isError) {
			const errorMsg = sanitizeSubagentText(
				result.errorMessage || result.stderr || getFinalOutput(result.messages) || "(no output)",
			).text;
			return {
				content: [
					{ type: "text", text: capForContext(`Chain stopped at step ${i + 1} (${step.agent}): ${errorMsg}`) },
				],
				details: makeDetails("chain")(results),
			};
		}
		previousOutput = capForContext(sanitizeSubagentText(getFinalOutput(result.messages)).text);
	}
	const lastResult = results.at(-1);
	const lastAgent = chain.at(-1)?.agent ?? lastResult?.agent ?? "chain";
	const rawFinal = getFinalOutput(lastResult?.messages ?? []);
	const finalText = rawFinal
		? sanitizeSubagentOutput(rawFinal, { agent: lastResult?.agent ?? "chain", wrapXml: false }).text
		: "(no output)";
	return {
		content: [{ type: "text", text: capForContext(framedReport(lastAgent, finalText)) }],
		details: makeDetails("chain")(results),
	};
}

export async function runParallelMode(tasks: TaskItemParam[], mode: ModeContext): Promise<ToolResult> {
	const { agents, defaultCwd, signal, onUpdate, makeDetails } = mode;
	if (tasks.length > MAX_PARALLEL_TASKS)
		return {
			content: [
				{
					type: "text",
					text: `Too many parallel tasks (${tasks.length}). Max is ${MAX_PARALLEL_TASKS}.`,
				},
			],
			details: makeDetails("parallel")([]),
		};

	// Track all results for streaming updates
	const allResults: SingleResult[] = tasks.map((t) => ({
		agent: t.agent,
		agentSource: "unknown",
		task: t.task,
		exitCode: -1, // -1 = still running
		messages: [],
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
	}));

	const emitParallelUpdate = () => {
		if (onUpdate) {
			const running = allResults.filter((r) => r.exitCode === -1).length;
			const done = allResults.filter((r) => r.exitCode !== -1).length;
			onUpdate({
				content: [{ type: "text", text: `Parallel: ${done}/${allResults.length} done, ${running} running...` }],
				details: makeDetails("parallel")([...allResults]),
			});
		}
	};

	const getGroupKey = (t: TaskItemParam): string => {
		const agentDef = agents.find((a) => a.name === t.agent);
		const model = t.model ?? agentDef?.model ?? resolveModelAlias(agentDef?.modelAlias, mode.availableModels) ?? "";
		const effort = t.effort ?? agentDef?.effort ?? "";
		const taskCwd = t.cwd ?? defaultCwd;
		return `${t.agent}:${model}:${effort}:${taskCwd}`;
	};

	const results = await mapWithConcurrencyAndPrefixStagger(
		tasks,
		parallelConcurrency(),
		getGroupKey,
		resolvePrefixStaggerMs(),
		async (t, index, { onFirstResponse }) => {
			let result: SingleResult;
			try {
				result = await runSingleAgent({
					...sharedRunContext(mode),
					agentName: t.agent,
					task: t.task,
					...(t.cwd !== undefined ? { cwd: t.cwd } : {}),
					...(t.isolated !== undefined ? { isolated: t.isolated } : {}),
					...(t.outputSchema !== undefined ? { outputSchema: t.outputSchema } : {}),
					onFirstResponse,
					request: t,
					...(t.isolation !== undefined ? { isolation: t.isolation } : {}),
					...(t.maxTurns !== undefined ? { maxTurns: t.maxTurns } : {}),
					// Per-task update callback
					onUpdate: (partial) => {
						const live = partial.details?.results[0];
						if (live) {
							// The streamed result already carries the running sentinel (exitCode -1, run.ts emitUpdate).
							allResults[index] = live;
							emitParallelUpdate();
						}
					},
					makeDetails: makeDetails("parallel"),
				});
			} catch (error) {
				if (signal?.aborted) throw error;
				const message = errorMessage(error);
				result = {
					agent: t.agent,
					agentSource: agents.find((a) => a.name === t.agent)?.source ?? "unknown",
					task: t.task,
					exitCode: 1,
					messages: [],
					stderr: message,
					errorMessage: message,
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
				};
			}
			allResults[index] = result;
			emitParallelUpdate();
			return result;
		},
		signal,
		{
			classifyOutcome: (result) => {
				const errText = `${result.errorMessage ?? ""}\n${result.stderr ?? ""}`;
				const stopReason = result.exitCode !== 0 ? classifyProviderStopReason(errText) : undefined;
				if (stopReason) {
					return {
						providerStop: new ProviderStopError(
							stopReason,
							`Stopped sibling tasks after deterministic provider error (${stopReason}): ${result.errorMessage || result.stderr}`,
						),
					};
				}
				return { rateLimited: isRateLimitSignal(errText) };
			},
			onProviderStopSkipped: (stopError, index) => {
				const existing = allResults[index];
				const taskItem = tasks[index];
				const base: SingleResult = existing ?? {
					agent: taskItem?.agent ?? "unknown",
					agentSource: "unknown",
					task: taskItem?.task ?? "",
					exitCode: -1,
					messages: [],
					stderr: "",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
				};
				const skipped: SingleResult = {
					...base,
					exitCode: 1,
					stopReason: "error",
					errorMessage: stopError.message,
				};
				allResults[index] = skipped;
				emitParallelUpdate();
				return skipped;
			},
		},
	);

	const successCount = results.filter((r) => r.exitCode === 0).length;
	const summaries = results.map((r) => {
		const raw = getFinalOutput(r.messages);
		const output = raw ? sanitizeSubagentOutput(raw, { agent: r.agent, wrapXml: false }).text : "";
		const status = r.exitCode === 0 ? "completed" : "failed";
		const errFallback = r.exitCode !== 0 ? r.errorMessage || r.stderr : "";
		const detail =
			framedReport(r.agent, output) || (errFallback ? sanitizeSubagentText(errFallback).text : "") || "(no output)";
		return `[${r.agent}] ${status}: ${detail}`;
	});
	return {
		content: [
			{
				type: "text",
				// Full reports, so a fan-out can be synthesized from; capped at Nycode's tool-output budget.
				text: capForContext(`Parallel: ${successCount}/${results.length} succeeded\n\n${summaries.join("\n\n")}`),
			},
		],
		details: makeDetails("parallel")(results),
	};
}

export async function runSingleMode(
	agentName: string,
	task: string,
	cwd: string | undefined,
	mode: ModeContext,
	request?: SpawnRequest & TypedCall & { isolation?: "none" | "worktree"; maxTurns?: number },
): Promise<ToolResult> {
	const { onUpdate, makeDetails } = mode;
	const result = await runSingleAgent({
		...sharedRunContext(mode),
		agentName,
		task,
		...(cwd !== undefined ? { cwd } : {}),
		...(request?.isolated !== undefined ? { isolated: request.isolated } : {}),
		...(request?.outputSchema !== undefined ? { outputSchema: request.outputSchema } : {}),
		...(onUpdate !== undefined ? { onUpdate } : {}),
		makeDetails: makeDetails("single"),
		...(request !== undefined ? { request } : {}),
		...(request?.isolation !== undefined ? { isolation: request.isolation } : {}),
		...(request?.maxTurns !== undefined ? { maxTurns: request.maxTurns } : {}),
		...(mode.delegation !== undefined ? { delegation: mode.delegation } : {}),
	});
	const isError = result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted";
	if (isError) {
		const errorMsg = sanitizeSubagentText(
			result.errorMessage || result.stderr || getFinalOutput(result.messages) || "(no output)",
		).text;
		return {
			content: [{ type: "text", text: capForContext(`Agent ${result.stopReason || "failed"}: ${errorMsg}`) }],
			details: makeDetails("single")([result]),
		};
	}
	const raw = getFinalOutput(result.messages);
	const sanitized = raw ? sanitizeSubagentOutput(raw, { agent: result.agent, wrapXml: false }).text : "(no output)";
	return {
		content: [{ type: "text", text: capForContext(framedReport(agentName, sanitized)) }],
		details: makeDetails("single")([result]),
	};
}
