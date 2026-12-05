/**
 * Running one child agent: spawn a `nycode` process, parse its JSON event stream back
 * into messages and usage, and tear the child down on abort or a maxTurns cap.
 *
 * The only place in the subagent extension that owns a process, a temp file or a
 * worktree (besides the capped-run transcript in handback/result-notes.ts); everything
 * about how the child was configured lives in child.ts.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentToolResult } from "@nycode/agent-core";
import type { Message, Usage } from "@nycode/ai";
import { emitSubagentTextDelta } from "../../../modes/json-event.ts";
import { runSubagentStartHooks } from "../../_shared/events/subagent-hooks.ts";
import { cliSettings } from "../../_shared/settings/cli-settings.ts";
import { killProcessTree } from "../../_shared/shell/process-tree.ts";
import { isRecord } from "../../_shared/util/values.ts";
import {
	type Delegation,
	OUTPUT_FILE_ENV,
	OUTPUT_SCHEMA_ENV,
	readStructuredOutput,
	STRUCTURED_OUTPUT_TOOL,
	withForkModel,
	withStructuredOutputTool,
	writeForkSession,
} from "../delegation.ts";
import { childRunEnv, traceparentEnv, turnKillLimit } from "../env/child-env.ts";
import { currentFleetDir, fleetChildEnv, stopOrigin } from "../fleet/store.ts";
import { configuredRuntime, finishExitCode, startTracking, stopNote, toolCallScope } from "../fleet/tracker.ts";
import { FORK_PREFIX_1H_ENV, FORK_SNAPSHOT_ENV, type ForkSnapshotManifest } from "../fork/fork-snapshot.ts";
import { appendPartialNote, appendResultNote, appendWorktreeNote } from "../handback/result-notes.ts";
import { childNestingEnv, claimSpawns, recordSpawnCost, subagentDepth } from "../nesting/index.ts";
import { type TreeLimits, watchRun } from "../nesting/limits.ts";
import { type AgentConfig, resolveModelAlias } from "../registry/agents.ts";
import { getFinalOutput } from "../render/render.ts";
import {
	makeSessionDir,
	respawnDelayMs,
	respawnTask,
	shouldRespawn,
	sleepAbortable,
	useSessionArgs,
} from "../respawn/index.ts";
import { resolveSpawn, type SpawnRequest } from "../routing/apply.ts";
import { withTeamTool } from "../team/types.ts";
import { checkTypedOutput, withIsolation, withOutputContract } from "../typed-output/index.ts";
import {
	agentHooksEnv,
	agentInvocationArgs,
	agentMemoryPromptSection,
	applyCallOverrides,
	childPromptBody,
	forkInvocationArgs,
	prepareTaskArg,
	unresolvedToolsError,
	withMemoryTools,
	worktreeIsolationEnv,
} from "./child.ts";
import {
	type AssistantMessage,
	accumulateAssistantMessage,
	getNycodeInvocation,
	MAX_LINE_BUFFER_CHARS,
	parseEventLine,
	removeTmpPrompt,
	reportSubagentUsage,
	STDERR_CAP_CHARS,
	spawnChild,
	utf8Chunks,
	writePromptToTempFile,
} from "./runner/process.ts";
import type { SingleResult, SubagentDetails } from "./types.ts";
import { type AgentWorktree, cleanupAgentWorktree, createAgentWorktree } from "./worktree.ts";

export type OnUpdateCallback = (partial: AgentToolResult<SubagentDetails>) => void;

export interface RunAgentOptions {
	defaultCwd: string;
	agents: AgentConfig[];
	agentName: string;
	task: string;
	cwd?: string;
	step?: number;
	signal?: AbortSignal;
	onUpdate?: OnUpdateCallback;
	makeDetails: (results: SingleResult[]) => SubagentDetails;
	onPhase?: SubagentPhaseSink;
	/** The child's run id, set by the wrapper so the spawn env can carry it. */
	agentId?: string;
	/** SubagentStart hook context, injected ahead of the child's first prompt. */
	startContexts?: string[];
	/** Skill directories to preload from, resolved where project trust is known. */
	skillRoots?: string[];
	/** Models this user can actually run, for resolving a tier alias. */
	availableModels?: ReadonlyArray<{ id: string }>;
	/** Whether repo-controlled config (a project/local agent memory store) may be read. */
	projectApproved?: boolean;
	/** The orchestrator's per-spawn model/effort/tools/skills request (routing policy only). */
	request?: SpawnRequest;
	/** Optional usage sink to record child spend into the parent session's unified usage totals. */
	onUsage?: (provider: string, model: string, usage: Usage, note?: string) => void;
	/** Invoked once when the child emits its first assistant response (or exits early), to release prefix-staggered peers. */
	onFirstResponse?: () => void;
	/** Per-call isolation override ("none" | "worktree"). */
	isolation?: "none" | "worktree";
	/** Per-call maxTurns override (1..200). */
	maxTurns?: number;
	/** Cache-preserving fork snapshot when `fork: true`. */
	forkSnapshot?: { manifestPath: string; manifest: ForkSnapshotManifest };
	/** Eval-gated forkContext/outputSchema (delegation.ts). */
	delegation?: Delegation;
	/** Run this call in a git worktree even when the agent does not declare it (NYCODE_SUBAGENT_TYPED). */
	isolated?: boolean;
	/** JSON Schema the final answer must match; a mismatch fails the run (NYCODE_SUBAGENT_TYPED). */
	outputSchema?: Record<string, unknown>;
	/** experimental.subagentV2: deadline and verified changes (nesting/limits.ts). */
	treeLimits?: TreeLimits;
}

/** Publishes a child run's start/stop for the hooks extension's SubagentStart/Stop.
 * The stop carries the run's final assistant text, which Claude's SubagentStop
 * delivers as last_assistant_message. */
export type SubagentPhaseSink = (
	phase: "start" | "stop",
	agentType: string,
	agentId: string,
	lastAssistantMessage?: string,
) => void;

export async function runSingleAgent(requested: RunAgentOptions): Promise<SingleResult> {
	const { isolated, outputSchema } = requested;
	const options: RunAgentOptions = {
		...requested,
		agents: isolated ? withIsolation(requested.agents, requested.agentName) : requested.agents,
		task: outputSchema ? withOutputContract(requested.task, outputSchema) : requested.task,
	};
	let firstResponseNotified = false;
	const notifyFirstResponse = (): void => {
		if (firstResponseNotified) return;
		firstResponseNotified = true;
		try {
			options.onFirstResponse?.();
		} catch {
			// Observer errors must never fail or block the subagent run.
		}
	};

	const agent = options.agents.find((a) => a.name === options.agentName);
	if (!agent) {
		try {
			return await runSingleAgentInner({ ...options, onFirstResponse: notifyFirstResponse });
		} finally {
			notifyFirstResponse();
		}
	}
	// A refused launch (Claude's zero-tools error) never starts, so no
	// SubagentStart/Stop pair fires for it.
	const toolsError = unresolvedToolsError(agent);
	if (toolsError) {
		notifyFirstResponse();
		return {
			agent: agent.name,
			agentSource: agent.source,
			task: options.task,
			exitCode: 1,
			messages: [],
			stderr: toolsError,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
			...(options.step !== undefined ? { step: options.step } : {}),
		};
	}
	const agentId = `fg-${randomUUID().slice(0, 8)}`;
	// SubagentStart hooks run pre-spawn through the seam so their additionalContext
	// reaches the child before its first prompt.
	const startContexts = await runSubagentStartHooks(agent.name, agentId);
	phase(options, "start", agent.name, agentId);
	let result: SingleResult | undefined;
	const watch = watchRun(agentId, options.cwd ?? options.defaultCwd, options.task, options.treeLimits);
	try {
		result = await runSingleAgentInner({ ...options, agentId, startContexts, onFirstResponse: notifyFirstResponse });
		if (watch?.deadlineHit) {
			// Like a maxTurns cap: the work done so far is the result, not a failure to report.
			result.partial = true;
			result.exitCode = 0;
			delete result.stopReason;
			delete result.errorMessage;
		}
		for (const note of watch?.finish() ?? []) appendResultNote(result, note);
		if (outputSchema && result.exitCode === 0) result = checkTypedOutput(result, outputSchema);
		return result;
	} finally {
		watch?.finish();
		notifyFirstResponse();
		phase(options, "stop", agent.name, agentId, result ? getFinalOutput(result.messages) || undefined : undefined);
	}
}

/** D15: a sink that throws (a captured `nycode` gone stale after /reload) must neither replace this lane's result nor reject its siblings. */
function phase(
	options: Pick<RunAgentOptions, "onPhase">,
	...args: Parameters<NonNullable<RunAgentOptions["onPhase"]>>
): void {
	try {
		options.onPhase?.(...args);
	} catch {
		// Observers only: the lane's outcome is already decided.
	}
}

function unknownAgentResult(
	agents: AgentConfig[],
	agentName: string,
	task: string,
	step: number | undefined,
): SingleResult {
	const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
	return {
		agent: agentName,
		agentSource: "unknown",
		task,
		exitCode: 1,
		messages: [],
		stderr: `Unknown agent: "${agentName}". Available agents: ${available}.`,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		...(step !== undefined ? { step } : {}),
	};
}

async function runSingleAgentInner(options: RunAgentOptions): Promise<SingleResult> {
	const { defaultCwd, agents, agentName, task, cwd, step, signal, onUpdate, makeDetails } = options;
	const foundAgent = agents.find((a) => a.name === agentName);

	if (!foundAgent) return unknownAgentResult(agents, agentName, task, step);
	const agent = applyCallOverrides(foundAgent, {
		...(options.isolation !== undefined ? { isolation: options.isolation } : {}),
		...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
	});

	const runCwd = cwd ?? defaultCwd;
	// Claude's isolation: worktree gives the child an isolated copy of the repository.
	// A boundary that cannot be created fails the run: running against the real
	// checkout would silently drop the isolation the agent declared.
	let worktree: AgentWorktree | undefined;
	if (agent.isolation === "worktree") {
		const created = await createAgentWorktree(runCwd, agent.name);
		// Frozen cross-module return contract with worktree tests outside EXT33.
		if ("error" in created) {
			return {
				agent: agentName,
				agentSource: agent.source,
				task,
				exitCode: 1,
				messages: [],
				stderr: `isolation: worktree could not be created: ${created.error}`,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
				...(step !== undefined ? { step } : {}),
			};
		}
		worktree = created;
	}
	const isFork = options.forkSnapshot !== undefined;
	// Project/local memory is anchored at the SESSION project (defaultCwd), not the
	// model-supplied runCwd: projectApproved gates the session's repo, so anchoring the
	// store on a different (possibly unapproved) cwd would inject that repo's memory as
	// trusted. User-scope memory ignores cwd, so this is safe for it too.
	const memorySection = isFork
		? undefined
		: agentMemoryPromptSection(agent, defaultCwd, options.projectApproved ?? false);
	// The routing policy (docs/subagent-routing-2026-11-13.md) picks model/effort and narrows tools/skills; without one `routed.agent` is `agent`.
	const routed = isFork
		? { agent, args: [] as string[], env: {} as Record<string, string>, note: undefined }
		: resolveSpawn(agent, options.request, task);
	const outputSchema = options.delegation?.outputSchema;
	const teamAgent = withTeamTool(
		memorySection ? { ...routed.agent, tools: withMemoryTools(routed.agent.tools) } : routed.agent,
	);
	const invocationAgent = outputSchema ? withStructuredOutputTool(teamAgent) : teamAgent;
	let args = options.forkSnapshot
		? forkInvocationArgs(options.forkSnapshot.manifestPath, options.forkSnapshot.manifest)
		: agentInvocationArgs(invocationAgent, resolveModelAlias(routed.agent.modelAlias, options.availableModels ?? []));
	args.push(...routed.args);
	// forkContext: same model as the parent, or the provider prefix the child inherits is cold.
	const fork = options.delegation?.fork;
	if (fork?.model) args = withForkModel(args, fork.model);
	let structuredDir: string | undefined;
	// Claude's subagents run in-process and see the parent's --settings and
	// --setting-sources; a child Nycode process has to be handed them.
	args.push(...cliSettings().forwardArgs);

	let tmpPrompt: { dir: string; filePath: string } | undefined;
	let tmpTaskFile: { dir: string; filePath: string } | undefined;
	// Persisted session (zz-subagent-respawn): allows restarting the child with its full conversation; removed in finally.
	let sessionDir: string | undefined;
	let keepSession = false;
	// Lane visible from the start (status, panels), before the prompt files and the spawn.
	// Closed by the finish calls below and, on a throw before them, in the finally (finish is idempotent).
	const tracker: ReturnType<typeof startTracking> = startTracking({
		id: options.agentId ?? "",
		agent: agentName,
		task,
		...configuredRuntime(args),
		background: false,
		activity: "starting",
	});

	const currentResult: SingleResult = {
		agent: agentName,
		agentSource: agent.source,
		task,
		exitCode: 0,
		messages: [],
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		...(agent.model !== undefined ? { model: agent.model } : {}),
		...(step !== undefined ? { step } : {}),
	};

	const emitUpdate = () => {
		if (onUpdate) {
			onUpdate({
				content: [{ type: "text", text: getFinalOutput(currentResult.messages) || "(running...)" }],
				// -1 = still running (the parallel placeholder's sentinel): mid-run currentResult.exitCode is 0,
				// which every mode's card and renderer read as "done".
				details: makeDetails([{ ...currentResult, exitCode: -1 }]),
			});
		}
	};

	try {
		const structuredEnv: Record<string, string> = {};
		if (!isFork) {
			sessionDir = makeSessionDir();
			const childSessionId = `nycode-fg-${randomUUID().slice(0, 8)}`;
			if (sessionDir) useSessionArgs(args, sessionDir, childSessionId);
			if (fork) {
				if (!sessionDir) throw new Error("forkContext needs a session directory for the child");
				writeForkSession(sessionDir, childSessionId, worktree?.dir ?? runCwd, fork.entries);
			}
			if (outputSchema) {
				structuredDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-structured-"));
				structuredEnv[OUTPUT_SCHEMA_ENV] = JSON.stringify(outputSchema);
				structuredEnv[OUTPUT_FILE_ENV] = path.join(structuredDir, "output.json");
			}
			const promptBody = childPromptBody(routed.agent, options.skillRoots ?? [], memorySection);
			if (promptBody.trim()) {
				tmpPrompt = await writePromptToTempFile(agent.name, promptBody);
				// Claude: the agent body IS the subagent's system prompt, replacing the
				// default, not an addition to it (--system-prompt reads a file path too).
				args.push("--system-prompt", tmpPrompt.filePath);
			}
		}

		const preparedTask = prepareTaskArg(task, options.startContexts ?? [], { raw: isFork });
		tmpTaskFile = preparedTask.tmpFile;
		args.push(...preparedTask.args);
		const forkEnv: Record<string, string> = options.forkSnapshot
			? {
					[FORK_SNAPSHOT_ENV]: "1",
					...(options.forkSnapshot.manifest.prefixCache1h ? { [FORK_PREFIX_1H_ENV]: "1" } : {}),
				}
			: {};
		// One more turn than maxTurns when the child writes a tool-less summary at the cap (env/child-env.ts).
		const killLimit = turnKillLimit(agent);
		const parentToolUseId = toolCallScope.getStore();
		const childDepth = subagentDepth() + 1;
		let wasAborted = false;
		let respawnWhy: string | undefined;
		let attemptFrom = 0;
		const respawns: string[] = [];

		const runAttempt = (): Promise<number> =>
			new Promise<number>((resolve) => {
				const invocation = getNycodeInvocation(args);
				const spawned = spawnChild(invocation.command, invocation.args, {
					cwd: worktree?.dir ?? runCwd,
					// The marker and depth let the child's subagent tool enforce the nesting cap.
					env: {
						...process.env,
						...childNestingEnv(),
						// Lets the child's guard waive its non-waivable git asks: its worktree is not shared.
						...(worktree ? { NYCODE_SUBAGENT_ISOLATED: "1", NYCODE_SUBAGENT_WORKTREE: worktree.dir } : {}),
						...agentHooksEnv(agent, options.agentId ?? ""),
						...childRunEnv(agent),
						// G2: the child's root span nests under this `execute_tool subagent` span, not the process root.
						...traceparentEnv(parentToolUseId),
						...routed.env,
						...worktreeIsolationEnv(worktree?.dir, runCwd),
						...(agent.maxTurns ? { NYCODE_SUBAGENT_MAX_TURNS: String(agent.maxTurns) } : {}),
						...fleetChildEnv(options.agentId ?? ""),
						...forkEnv,
						...structuredEnv,
					},
				});
				if ("error" in spawned) {
					if (!currentResult.stderr) currentResult.stderr = spawned.error.message;
					resolve(1);
					return;
				}
				const proc = spawned.proc;
				// One tracker per run (created above), reused across respawns so the panel row does not flash 'failed' while waiting.
				tracker?.setPid(proc.pid);
				let buffer = "";
				let droppingLine = false;
				let assistantTurns = 0;

				let wrapUpGraceTimer: ReturnType<typeof setTimeout> | undefined;
				const onAssistantTurn = (msg: AssistantMessage) => {
					accumulateAssistantMessage(currentResult, msg);
					assistantTurns++;
					// Claude's maxTurns cap: end the child at the turn boundary once it has
					// produced its Nth turn, so the collected output is kept and no turn is
					// cut; the returned output is marked partial, as Claude documents.
					// If the final turn ended cleanly with plain-text synthesis (`stop`), allow a brief
					// exit grace so the child finishes teardown and exits 0 before SIGTERM fires.
					if (killLimit && assistantTurns >= killLimit) {
						currentResult.partial = true;
						if (assistantTurns === killLimit && msg.stopReason === "stop") {
							wrapUpGraceTimer ??= setTimeout(terminateGroup, 1_500);
							wrapUpGraceTimer.unref();
						} else {
							if (wrapUpGraceTimer) clearTimeout(wrapUpGraceTimer);
							wrapUpGraceTimer = undefined;
							terminateGroup();
						}
					}
				};

				const processLine = (line: string) => {
					const event = parseEventLine(line);
					if (!event) return;

					if (event.type === "message_update" && process.env.NYCODE_FORWARD_SUBAGENT_TEXT === "1") {
						const ame = event.assistantMessageEvent;
						if (
							(ame?.type === "text_delta" || ame?.type === "thinking_delta") &&
							typeof ame.delta === "string" &&
							ame.delta.length > 0
						) {
							emitSubagentTextDelta({
								runId: options.agentId ?? "",
								agent: agentName,
								textDelta: ame.delta,
								...(parentToolUseId ? { parentToolUseId } : {}),
								depth: childDepth,
							});
						}
						return;
					}
					if (!isRecord(event.message)) return;

					if (event.type === "message_start") {
						if (event.message.role === "assistant") {
							options.onFirstResponse?.();
						}
					} else if (event.type === "message_end") {
						const msg = event.message as Message;
						currentResult.messages.push(msg);
						if (msg.role === "assistant") {
							options.onFirstResponse?.();
							onAssistantTurn(msg);
						}
						emitUpdate();
					} else if (event.type === "tool_result_end") {
						currentResult.messages.push(event.message as Message);
						emitUpdate();
					}
				};

				let killTimer: ReturnType<typeof setTimeout> | undefined;
				let onAbort: (() => void) | undefined;
				const cleanup = () => {
					if (wrapUpGraceTimer) clearTimeout(wrapUpGraceTimer);
					if (killTimer) clearTimeout(killTimer);
					if (onAbort && signal) signal.removeEventListener("abort", onAbort);
				};

				const decodeStdout = utf8Chunks();
				const decodeStderr = utf8Chunks();
				proc.stdout.on("data", (data) => {
					let text = decodeStdout(data);
					if (droppingLine) {
						const end = text.indexOf("\n");
						if (end === -1) return;
						droppingLine = false;
						text = text.slice(end + 1);
					}
					buffer += text;
					const lines = buffer.split("\n");
					buffer = lines.pop() || "";
					for (const line of lines) {
						tracker?.onLine(line);
						processLine(line);
					}
					// A child emitting a giant line or no newline at all would grow `buffer`
					// without a ceiling; discard an over-cap partial line up to its newline.
					if (buffer.length > MAX_LINE_BUFFER_CHARS) {
						droppingLine = true;
						buffer = "";
					}
				});
				proc.stdout.on("error", () => {});

				proc.stderr.on("data", (data) => {
					if (currentResult.stderr.length >= STDERR_CAP_CHARS) return;
					currentResult.stderr += decodeStderr(data);
					if (currentResult.stderr.length > STDERR_CAP_CHARS) {
						currentResult.stderr = `${currentResult.stderr.slice(0, STDERR_CAP_CHARS)}\n[stderr truncated after 256 KiB]`;
					}
				});
				proc.stderr.on("error", () => {});

				proc.on("close", (code) => {
					cleanup();
					if (buffer.trim()) {
						tracker?.onLine(buffer);
						processLine(buffer);
					}
					// The fleet's stop marker (panel or {cancel}) tells a stop from a crash; callers report the note.
					const stopBy = stopOrigin(currentFleetDir(), options.agentId ?? "");
					if (stopBy) {
						currentResult.stopReason = "aborted";
						currentResult.errorMessage = stopNote(stopBy);
					}
					respawnWhy = sessionDir
						? shouldRespawn({
								wasAborted,
								...(stopBy !== undefined ? { stopBy } : {}),
								...(currentResult.partial !== undefined ? { partial: currentResult.partial } : {}),
								attempts: respawns.length,
								exitCode: code,
								messages: currentResult.messages.slice(attemptFrom),
								stderr: currentResult.stderr,
								claimBudget: () => claimSpawns(1),
							})
						: undefined;
					if (!respawnWhy)
						tracker?.finish({
							exitCode: finishExitCode(Boolean(currentResult.partial), code),
							aborted: wasAborted,
							partial: Boolean(currentResult.partial),
							...(currentResult.errorMessage !== undefined ? { error: currentResult.errorMessage } : {}),
						});
					// A capped run was stopped by this module's own SIGTERM, which nycode's print mode
					// answers with exit 143: that is not the agent failing, as background.ts also holds.
					resolve(currentResult.partial ? 0 : (code ?? 1)); // killed by a signal other than our SIGTERM = failure
				});

				proc.on("error", (error: Error) => {
					cleanup();
					// A child that never started leaves no stdout and no stderr, so this message is the
					// only diagnostic; without it the failure reads as "(no output)".
					if (!currentResult.stderr) currentResult.stderr = error.message;
					resolve(1);
				});

				const killGroup = (sig: NodeJS.Signals): void => killProcessTree(proc, sig);
				// proc.killed only reports that the signal was sent, not that the child died:
				// a child ignoring SIGTERM would run (and spend) forever. Escalate on a timer
				// that the 'close' handler clears once the child has actually exited.
				const terminateGroup = (): void => {
					killGroup("SIGTERM");
					if (!killTimer) {
						killTimer = setTimeout(() => killGroup("SIGKILL"), 5000);
						killTimer.unref();
					}
				};
				if (signal) {
					onAbort = () => {
						wasAborted = true;
						terminateGroup();
					};
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}
			});

		let exitCode = await runAttempt();
		// Bounded respawn (2x): child died or exited in error; reload session and resume where it left off.
		while (respawnWhy && !wasAborted) {
			const reason = respawnWhy;
			const waitMs = respawnDelayMs(respawns.length);
			if (onUpdate)
				onUpdate({
					content: [
						{
							type: "text",
							text: `(respawning after failure, attempt ${respawns.length + 1}/2 in ${Math.round(waitMs / 1000)}s: ${reason})`,
						},
					],
					details: makeDetails([{ ...currentResult, exitCode: -1 }]),
				});
			if (await sleepAbortable(waitMs, signal)) {
				wasAborted = true;
				tracker?.finish({ aborted: true });
				break;
			}
			respawns.push(reason);
			attemptFrom = currentResult.messages.length;
			delete currentResult.stopReason;
			delete currentResult.errorMessage;
			currentResult.stderr = "";
			if (args.length >= 2 && args[args.length - 2] === "--prompt-file") {
				args.splice(args.length - 2, 2, respawnTask(reason));
			} else {
				args[args.length - 1] = respawnTask(reason);
			}
			exitCode = await runAttempt();
		}
		// If a respawn never spawned a process, the tracker is still open (finish is idempotent).
		tracker?.finish({ exitCode, error: currentResult.errorMessage ?? currentResult.stderr });

		currentResult.exitCode = exitCode;
		if (wasAborted) throw new Error("Subagent was aborted");
		if (outputSchema && structuredEnv[OUTPUT_FILE_ENV]) {
			const value = readStructuredOutput(structuredEnv[OUTPUT_FILE_ENV]);
			if (value === undefined) {
				if (currentResult.exitCode === 0) currentResult.exitCode = 1;
				// errorMessage is what the parent model reads first; the child's stderr is rarely empty (startup notices).
				currentResult.errorMessage ||= `the child finished without calling ${STRUCTURED_OUTPUT_TOOL}`;
			} else {
				appendResultNote(currentResult, `Structured output (validated):\n${JSON.stringify(value, null, 2)}`);
			}
		}
		appendPartialNote(currentResult, options.agentId ?? `run-${randomUUID().slice(0, 8)}`);
		if (routed.note) appendResultNote(currentResult, routed.note);
		if (respawns.length)
			appendResultNote(currentResult, `[respawned ${respawns.length} time(s): ${respawns.join(" | ")}]`);
		if (sessionDir && (exitCode !== 0 || currentResult.stopReason === "error")) {
			keepSession = true;
			appendResultNote(currentResult, `[the child failed; its session is kept at ${sessionDir}]`);
		}
		return currentResult;
	} finally {
		tracker?.finish({ exitCode: 1, error: currentResult.errorMessage ?? "ended before the child finished" });
		recordSpawnCost(currentResult.usage.cost);
		reportSubagentUsage(options.onUsage, currentResult, agentName);
		// Cleanup runs on abort too: it only removes a pristine worktree, so an
		// interrupted agent's changes always survive.
		if (worktree && (await cleanupAgentWorktree(runCwd, worktree)) === "kept") {
			appendWorktreeNote(currentResult, worktree);
		}
		removeTmpPrompt(tmpPrompt);
		removeTmpPrompt(tmpTaskFile);
		if (structuredDir) fs.rmSync(structuredDir, { recursive: true, force: true });
		if (sessionDir && !keepSession) fs.rmSync(sessionDir, { recursive: true, force: true });
	}
}
