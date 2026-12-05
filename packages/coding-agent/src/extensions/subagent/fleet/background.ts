/**
 * Background subagent runs: fire-and-forget children whose completion wakes
 * the parent agent via a notification message. State lives in an in-memory
 * registry queried via {status: true}; it is lost on restart. A child still
 * running when Nycode quits is SIGTERMed (cancelAllBackgroundRuns); one still running
 * across a same-process session switch keeps going under the new session.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { sharedSlot } from "../../_shared/seams/shared-slot.ts";
import { cliSettings } from "../../_shared/settings/cli-settings.ts";
import { killProcessTree, readProcessStartTime } from "../../_shared/shell/process-tree.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import {
	agentInvocationArgs,
	applyCallOverrides,
	childPromptBody,
	prepareTaskArg,
	withMemoryTools,
} from "../core/child.ts";
import { getNycodeInvocation, removeTmpPrompt, spawnChild, utf8Chunks } from "../core/runner/process.ts";
import { childNestingEnv, recordSpawnCost } from "../nesting/index.ts";
import { type AgentConfig, resolveModelAlias } from "../registry/agents.ts";
import { buildCappedRunSummary, type CappedAction, compactArgsLine } from "../render/render.ts";
import {
	NO_SKILLS_ENV,
	PARENT_EFFORT_ENV,
	PARENT_MODEL_ENV,
	resolveSpawn,
	type SpawnRequest,
} from "../routing/apply.ts";
import { activeAutoBatchSlots } from "./detach.ts";
import { currentFleetDir, fleetChildEnv, stopOrigin, validRunId } from "./store.ts";
import { configuredRuntime, startTracking, stopNote } from "./tracker.ts";
import type { BackgroundRun, BackgroundSpawn, ResumeBackgroundOptions } from "./types.ts";

export type { BackgroundRun, BackgroundSpawn, ResumeBackgroundOptions } from "./types.ts";

/** The registry, held on globalThis rather than in module state. /reload and a /resume into
 * another directory clear Nycode's extension cache and evaluate this module again; a registry
 * that died with the old instance left live children unlisted, uncancellable, and running
 * on past Nycode's exit, since the quit path signals only what the registry holds. */
const registry = sharedSlot<{ runs: Map<string, BackgroundRun>; finishSequence: number }>("background-runs");
const state = registry.get() ?? { runs: new Map<string, BackgroundRun>(), finishSequence: 0 };
registry.set(state);
const runs = state.runs;

/** Cap on simultaneously running background children. */
export const MAX_BACKGROUND_RUNS = 8;

/** Finished runs kept for status listings and resume; older ones are evicted so a
 * long session's registry (each entry holds its final output) cannot grow forever. */
export const MAX_FINISHED_RUNS = 20;

/** Grace between the cancel SIGTERM and the SIGKILL that ends a child ignoring it. */
const CANCEL_KILL_GRACE_MS = 5000;

/** Characters of stderr kept per run, enough for the boot error without buffering logs. */
const STDERR_TAIL_CHARS = 2048;

export function activeBackgroundRuns(): number {
	return [...runs.values()].filter((run) => run.live || run.state === "running").length;
}

/** Background runs plus automatically detached batches share one cap. */
function backgroundCapReached(): boolean {
	return activeBackgroundRuns() + activeAutoBatchSlots() >= MAX_BACKGROUND_RUNS;
}

// state.finishSequence stamps BackgroundRun.finishedAt: a counter rather than a clock, so
// two runs completing in the same millisecond still evict in their true finish order.

/** Test seam: the registry is module state, so tests reset it between cases to
 * stay order-independent. */
export function resetBackgroundRuns(): void {
	for (const run of runs.values()) removeRunFiles(run);
	runs.clear();
	state.finishSequence = 0;
}

function evictFinishedRuns(): void {
	const finished = [...runs.values()].filter((run) => !run.live && run.state !== "running");
	finished.sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
	for (const stale of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_RUNS))) {
		removeRunFiles(stale);
		runs.delete(stale.id);
	}
}

/** A `team` send addressed to the run's parent or the lead (the session that receives the completion notice). */
function isParentSend(name: string, args: Record<string, unknown> | undefined): boolean {
	if (name !== "team" || args?.action !== "send") return false;
	const to = typeof args.to === "string" ? args.to.trim().toLowerCase() : "";
	return to === "parent" || to === "lead" || to === "main";
}

/** Line-by-line parser keeping only the last assistant text, a turn count and a
 * bounded tail of the newest 10 tool calls (arguments pre-capped one-liners), so a
 * long run's JSONL stdout never accumulates whole in the parent's memory. The tail
 * feeds the partial note of a maxTurns-capped run, matching the foreground path.
 * `onProgress` hears each line that is real progress (message_end, tool_execution_start). */
const MAX_STDOUT_LINE_BYTES = 1024 * 1024;

export function createJsonlOutputParser(
	onTurn?: (turns: number, stopReason?: string) => void,
	onProgress?: () => void,
	onLine?: (line: string) => void,
): {
	push: (chunk: string) => void;
	flush: () => {
		text: string;
		turns: number;
		cost: number;
		actions: CappedAction[];
		lastTextBeforeActions: boolean;
		reportedToParent: boolean;
	};
} {
	let buffer = "";
	let droppingLine = false;
	let text = "";
	let turns = 0;
	let cost = 0;
	let order = 0;
	let lastTextOrder = -1;
	const tail: Array<{ order: number; name: string; args: string }> = [];
	let lastToolWasParentSend = false;
	const takeLine = (raw: string): void => {
		if (!raw.trim() || raw.length > MAX_STDOUT_LINE_BYTES) return;
		onLine?.(raw);
		let event: {
			type?: string;
			message?: {
				role?: string;
				usage?: { cost?: { total?: unknown } };
				toolName?: string;
				stopReason?: string;
				content?: Array<{ type: string; text?: string; name?: string; arguments?: Record<string, unknown> }>;
			};
		};
		try {
			event = JSON.parse(raw);
		} catch {
			return;
		}
		if (event.type === "message_end" || event.type === "tool_execution_start") onProgress?.();
		// A team send that failed (the tool reports errors as text) delivered nothing: the closing text stays.
		if (event.type === "message_end" && event.message?.role === "toolResult" && event.message.toolName === "team") {
			const first = event.message.content?.find((p) => p.type === "text")?.text ?? "";
			if (!first.startsWith("sent to ")) lastToolWasParentSend = false;
			return;
		}
		if (event.type !== "message_end" || event.message?.role !== "assistant") return;
		turns++;
		const turnCost = Number(event.message.usage?.cost?.total);
		if (Number.isFinite(turnCost) && turnCost > 0) cost += turnCost;
		onTurn?.(turns, event.message.stopReason);
		// The complete text of the last assistant message, matching getFinalOutput on the
		// foreground path so a multi-part message reads the same in both.
		const content = event.message.content ?? [];
		const parts: string[] = [];
		for (const part of content) {
			if (part.type === "text" && part.text) parts.push(part.text);
		}
		if (parts.length > 0) text = parts.join("\n");
		for (const part of content) {
			order++;
			if (part.type === "text" && part.text) lastTextOrder = order;
			else if (part.type === "toolCall" && part.name) {
				tail.push({ order, name: part.name, args: compactArgsLine(part.arguments ?? {}) });
				if (tail.length > 10) tail.shift();
				lastToolWasParentSend = isParentSend(part.name, part.arguments);
			}
		}
	};
	return {
		push(chunk) {
			if (droppingLine) {
				const end = chunk.indexOf("\n");
				if (end === -1) return;
				droppingLine = false;
				chunk = chunk.slice(end + 1);
			}
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) takeLine(line);
			// The stream is line-delimited JSON of the child's own capped output: a line past
			// 1 MiB is a wedged child, and without the cap it would grow the parent's memory
			// for as long as the child withholds the newline. Drop it up to its newline.
			if (buffer.length > MAX_STDOUT_LINE_BYTES) {
				droppingLine = true;
				buffer = "";
			}
		},
		flush() {
			if (!droppingLine) takeLine(buffer);
			buffer = "";
			const lastActionOrder = tail.at(-1)?.order ?? -1;
			return {
				text,
				turns,
				cost,
				actions: tail.map(({ name, args }) => ({ name, args })),
				lastTextBeforeActions: lastTextOrder !== -1 && lastActionOrder !== -1 && lastTextOrder < lastActionOrder,
				reportedToParent: lastToolWasParentSend && lastActionOrder !== -1 && lastTextOrder > lastActionOrder,
			};
		},
	};
}

/** Extract the final assistant text and turn count from a nycode --mode json stdout stream. */
export function parseFinalOutputFromJsonl(jsonl: string): { text: string; turns: number } {
	const parser = createJsonlOutputParser();
	parser.push(jsonl);
	return parser.flush();
}

export function formatStatus(
	all: Iterable<Pick<BackgroundRun, "id" | "agent" | "task" | "state" | "turns" | "exitCode">>,
): string {
	const lines = [...all].map((run) => {
		const label =
			run.state === "running" ? "running" : `${run.state} (exit ${run.exitCode ?? "?"}, ${run.turns} turns)`;
		return `${run.id} ${run.agent}: ${label} - ${run.task.slice(0, 60)}`;
	});
	return lines.length > 0 ? lines.join("\n") : "No background runs in this session.";
}

/** Cancel a running background child. Returns what the caller should tell the model:
 * unknown id, already finished, or cancelled. */
export function cancelBackgroundRun(id: string): "cancelled" | "not-running" | "unknown" {
	const run = runs.get(id);
	if (!run) return "unknown";
	if (run.state !== "running" || !run.kill) return "not-running";
	run.state = "cancelled";
	run.kill();
	delete run.kill;
	return "cancelled";
}

/** SIGTERM every live background child, killing each process group the way a single
 * cancel does. Called on quit: a detached child would otherwise keep running (and
 * spending tokens) after Nycode exits, its completion swallowed. Returns how many were
 * signalled; each cancelled child still holds its slot until it actually dies. */
export function cancelAllBackgroundRuns(): number {
	let count = 0;
	for (const id of Array.from(runs.keys())) {
		if (cancelBackgroundRun(id) === "cancelled") count++;
	}
	// Called at quit: nothing in this registry is resumable once Nycode exits.
	for (const run of runs.values()) removeRunFiles(run);
	return count;
}

export function backgroundStatusText(): string {
	return formatStatus(runs.values());
}

/** Every run this process knows about, live and finished. The registry is module state
 * that outlives a session switch; a per-session list is not, because Nycode re-invokes each
 * extension factory per session. */
export function allBackgroundRuns(): BackgroundRun[] {
	return [...runs.values()];
}

/** A finished run, so a caller can continue its session with a follow-up task. */
export function backgroundRun(id: string): BackgroundRun | undefined {
	return runs.get(id);
}

const ROUTING_ENV_KEYS: readonly string[] = [
	"NYCODE_SUBAGENT_ROUTING_FILE",
	PARENT_MODEL_ENV,
	PARENT_EFFORT_ENV,
	NO_SKILLS_ENV,
];

function applyUnroutedRequest(
	agent: AgentConfig,
	request: SpawnRequest | undefined,
	routedByPolicy: boolean,
): AgentConfig {
	if (routedByPolicy || (!request?.model && !request?.effort)) return agent;
	const { modelAlias: _drop, ...withoutAlias } = agent;
	const base = request.model ? withoutAlias : agent;
	return {
		...base,
		...(request.model ? { model: request.model } : {}),
		...(request.effort ? { effort: request.effort } : {}),
	};
}

function withSessionFlags(args: readonly string[], sessionId: string, sessionDir: string | undefined): string[] {
	if (!sessionDir) return [...args];
	return args.flatMap((arg) =>
		arg === "--no-session" ? ["--session-id", sessionId, "--session-dir", sessionDir] : [arg],
	);
}

function writeResumePromptFile(run: BackgroundRun, promptBody: string): string | undefined {
	try {
		const dir = run.rebuiltPromptDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "nycode-subagent-"));
		run.rebuiltPromptDir = dir;
		const file = path.join(dir, "prompt.md");
		fs.writeFileSync(file, promptBody, { mode: 0o600 });
		return file;
	} catch (error) {
		console.warn(`nycode-subagent: resuming ${run.agent} without its agent prompt: ${errorMessage(error)}`);
		return undefined;
	}
}

function rebuildManagedResumeSpawn(
	run: BackgroundRun,
	rawAgent: AgentConfig,
	task: string,
	preparedTaskArgs: string[],
	options: ResumeBackgroundOptions | undefined,
): BackgroundSpawn {
	const isolation = run.spawn.agentConfig?.isolation ?? rawAgent.isolation;
	const maxTurns = run.spawn.agentConfig?.maxTurns ?? rawAgent.maxTurns;
	const mergedAgent = applyCallOverrides(rawAgent, {
		...(isolation !== undefined ? { isolation } : {}),
		...(maxTurns !== undefined ? { maxTurns } : {}),
	});
	const routed = resolveSpawn(mergedAgent, options?.request, task);
	if (routed.note !== undefined) options?.onRouteNote?.(routed.note);
	const effectiveAgent = applyUnroutedRequest(routed.agent, options?.request, routed.note !== undefined);
	const models = options?.availableModels ?? run.spawn.availableModels ?? [];
	const skillRoots = options?.skillRoots ?? run.spawn.skillRoots ?? [];
	const memorySection = run.spawn.memorySection;
	const cliArgs = agentInvocationArgs(
		memorySection ? { ...effectiveAgent, tools: withMemoryTools(effectiveAgent.tools) } : effectiveAgent,
		resolveModelAlias(effectiveAgent.modelAlias, models),
	);
	cliArgs.push(...routed.args, ...cliSettings().forwardArgs);
	const promptBody = childPromptBody(effectiveAgent, skillRoots, memorySection);
	if (promptBody.trim()) {
		const promptFile = writeResumePromptFile(run, promptBody);
		if (promptFile) cliArgs.push("--system-prompt", promptFile);
	}
	cliArgs.push(...preparedTaskArgs);
	const launcher =
		run.spawn.launcher ??
		(() => {
			const inv = getNycodeInvocation([]);
			return { command: inv.command, prefixArgs: inv.args };
		})();
	const args = withSessionFlags([...launcher.prefixArgs, ...cliArgs], run.sessionId, run.sessionDir);
	const env = { ...(run.spawn.baseEnv ?? {}), ...routed.env };
	const { promptBody: _oldPrompt, ...spawnBase } = run.spawn;
	return {
		...spawnBase,
		command: launcher.command,
		args,
		env,
		agentConfig: mergedAgent,
		availableModels: models,
		skillRoots,
		...(promptBody.trim() ? { promptBody } : {}),
	};
}

function rebuildRawResumeSpawn(
	run: BackgroundRun,
	baseArgs: string[],
	task: string,
	preparedTaskArgs: string[],
	options: ResumeBackgroundOptions | undefined,
): BackgroundSpawn {
	const runtime = configuredRuntime(baseArgs);
	const syntheticAgent: AgentConfig = {
		name: run.agent,
		description: "",
		systemPrompt: "",
		source: "user",
		filePath: "",
		...(runtime.model !== undefined ? { model: runtime.model } : {}),
		...(runtime.effort !== undefined ? { effort: runtime.effort } : {}),
	};
	const routed = resolveSpawn(syntheticAgent, options?.request, task);
	if (routed.note !== undefined) options?.onRouteNote?.(routed.note);
	const hasOverride =
		routed.note !== undefined || options?.request?.model !== undefined || options?.request?.effort !== undefined;
	if (!hasOverride) {
		return { ...run.spawn, args: [...baseArgs, ...preparedTaskArgs] };
	}
	const effective = applyUnroutedRequest(routed.agent, options?.request, routed.note !== undefined);
	const nextBase: string[] = [];
	for (let i = 0; i < baseArgs.length; i++) {
		const arg = baseArgs[i];
		if (arg === undefined) continue;
		if (arg === "--model" || arg === "--thinking") {
			i++;
			continue;
		}
		if (arg !== "--no-skills") nextBase.push(arg);
	}
	if (effective.model) {
		nextBase.push("--model", effective.effort ? `${effective.model}:${effective.effort}` : effective.model);
	} else if (effective.effort) {
		nextBase.push("--thinking", effective.effort);
	}
	nextBase.push(...routed.args);
	const nextEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(run.spawn.env ?? {})) {
		if (!ROUTING_ENV_KEYS.includes(key)) nextEnv[key] = value;
	}
	Object.assign(nextEnv, routed.env);
	const { env: _oldEnv, ...spawnWithoutEnv } = run.spawn;
	return {
		...spawnWithoutEnv,
		args: [...nextBase, ...preparedTaskArgs],
		...(Object.keys(nextEnv).length > 0 ? { env: nextEnv } : {}),
	};
}

/** Re-spawn a finished run's session with a new task, re-evaluating model overrides and the active routing policy. */
export function resumeBackgroundRun(
	id: string,
	task: string,
	onComplete: (run: BackgroundRun) => void,
	options?: ResumeBackgroundOptions,
): "resumed" | "still-running" | "at-capacity" | "cwd-gone" | "unknown" {
	const run = runs.get(id);
	if (!run) return "unknown";
	if (run.state === "running" || run.live) return "still-running";
	if (backgroundCapReached()) return "at-capacity";
	if (!fs.existsSync(run.spawn.cwd)) return "cwd-gone";
	if (run.resumeTaskDir) {
		fs.rmSync(run.resumeTaskDir, { recursive: true, force: true });
		delete run.resumeTaskDir;
	}
	const preparedTask = prepareTaskArg(task, []);
	if (preparedTask.tmpFile) run.resumeTaskDir = preparedTask.tmpFile.dir;
	const rawAgent = options?.agent ?? run.spawn.agentConfig;
	let nextSpawn: BackgroundSpawn;
	if (rawAgent) {
		nextSpawn = rebuildManagedResumeSpawn(run, rawAgent, task, preparedTask.args, options);
	} else {
		const rebuilt = withRebuiltPrompt(run.spawn, run.agent);
		if (rebuilt.dir) {
			if (run.rebuiltPromptDir) fs.rmSync(run.rebuiltPromptDir, { recursive: true, force: true });
			run.rebuiltPromptDir = rebuilt.dir;
		}
		const baseArgs =
			rebuilt.args.length >= 2 && rebuilt.args[rebuilt.args.length - 2] === "--prompt-file"
				? rebuilt.args.slice(0, -2)
				: rebuilt.args.slice(0, -1);
		nextSpawn = rebuildRawResumeSpawn(
			{ ...run, spawn: { ...run.spawn, args: rebuilt.args } },
			baseArgs,
			task,
			preparedTask.args,
			options,
		);
	}
	run.spawn = nextSpawn;
	run.state = "running";
	run.task = task;
	delete run.output;
	delete run.exitCode;
	delete run.stderr;
	delete run.finishedAt;
	run.turns = 0;
	delete run.partial;
	delete run.partialSummary;
	delete run.reportedToParent;
	driveRun(run, nextSpawn, onComplete);
	return "resumed";
}

/** Re-point --system-prompt at a fresh file when the original is gone; `dir` is the
 * temp dir created for it, which the run then owns. */
function withRebuiltPrompt(spawnSpec: BackgroundSpawn, agent: string): { args: string[]; dir?: string } {
	const flag = spawnSpec.args.indexOf("--system-prompt");
	if (flag === -1 || !spawnSpec.promptBody) return { args: spawnSpec.args };
	const current = spawnSpec.args[flag + 1];
	if (current && fs.existsSync(current)) return { args: spawnSpec.args };
	try {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-subagent-"));
		const file = path.join(dir, "prompt.md");
		fs.writeFileSync(file, spawnSpec.promptBody, { mode: 0o600 });
		const rebuilt = [...spawnSpec.args];
		rebuilt[flag + 1] = file;
		return { args: rebuilt, dir };
	} catch (error) {
		console.warn(`nycode-subagent: resuming ${agent} without its agent prompt: ${errorMessage(error)}`);
		return { args: spawnSpec.args.filter((_arg, i) => i !== flag && i !== flag + 1) };
	}
}

/** A capped run's transcript, copied out of the session dir before that dir can be
 * cleaned up: the parent only gets a bounded summary, so the copy is what a later
 * diagnosis reads. Never throws — the run's notice matters more than its transcript. */
function copySessionTranscript(run: BackgroundRun): string | undefined {
	if (!run.sessionDir || !validRunId(run.id)) return undefined;
	let dir: string | undefined;
	try {
		const file = fs.readdirSync(run.sessionDir).find((name) => name.endsWith(".jsonl"));
		if (!file) return undefined;
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-subagent-capped-"));
		fs.chmodSync(dir, 0o700);
		const dest = path.join(dir, `${run.id}.jsonl`);
		fs.copyFileSync(path.join(run.sessionDir, file), dest, fs.constants.COPYFILE_EXCL);
		fs.chmodSync(dest, 0o600);
		return dest;
	} catch {
		if (dir) {
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				/* best effort */
			}
		}
		return undefined;
	}
}

/** A run's temp files (the rebuilt prompt, its session) live as long as the run can be
 * resumed, so they go when it leaves the registry: eviction, quit, or the test reset. */
function removeRunFiles(run: BackgroundRun): void {
	for (const dir of [run.rebuiltPromptDir, run.sessionDir, run.resumeTaskDir]) {
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
	delete run.rebuiltPromptDir;
	delete run.sessionDir;
	delete run.resumeTaskDir;
}

function settleRun(run: BackgroundRun, onComplete: (run: BackgroundRun) => void, deferNotice = false): void {
	run.finishedAt = ++state.finishSequence;
	evictFinishedRuns();
	// A run outlives the session that started it, and Nycode's loader wires assertActive()
	// into every runtime call, so notifying a disposed session throws; callers route the
	// notice to the current session (session-mailbox), and this guard is the backstop.
	// This fires from the child's 'close'/'error' listener, where nothing upstream
	// catches: an escaping error reaches Node as an uncaughtException and takes Nycode down
	// with it. The run state is already recorded by this point.
	const notify = (): void => {
		try {
			onComplete(run);
		} catch {
			// no session accepted the notice
		}
	};
	if (deferNotice) queueMicrotask(notify);
	else notify();
}

export function startBackgroundRun(
	agent: string,
	task: string,
	invocation: BackgroundSpawn,
	onComplete: (run: BackgroundRun) => void,
	presetId?: string,
): string | null {
	// Checked here, synchronously with registration: callers await temp-file writes
	// between any check of their own and this call, so a parallel tool-call batch
	// could otherwise all pass that earlier check and overshoot the cap.
	if (backgroundCapReached()) return null;
	// A preset id lets the caller run SubagentStart hooks pre-spawn with the same
	// id the run will carry.
	const id = presetId ?? `bg-${randomUUID().slice(0, 8)}`;
	// A stable session id per run: the child persists its session, so a follow-up can
	// resume it instead of starting cold. It persists into a directory of its own: in the
	// project's session dir it would be the newest session there, which `nycode -c` and /resume
	// offer as the user's previous one. The same args serve the resume, so it finds the file.
	const sessionId = `nycode-${id}-${randomUUID().slice(0, 8)}`;
	let sessionDir: string;
	try {
		sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-bg-session-"));
	} catch (error) {
		// Callers own pre-spawn resources (temp prompt file, git worktree) that are cleaned up in
		// onComplete: settle as an immediate failed run with a deferred notice, matching driveRun's
		// synchronous spawn-failure contract, rather than throwing and leaking those resources.
		const run: BackgroundRun = {
			id,
			agent,
			task,
			state: "failed",
			live: false,
			exitCode: 1,
			turns: 0,
			stderr: errorMessage(error),
			sessionId,
			spawn: invocation,
			progressAt: Date.now(),
		};
		runs.set(id, run);
		settleRun(run, onComplete, true);
		return id;
	}
	const args = invocation.args.map((arg) => (arg === "--no-session" ? "--session-id" : arg));
	const withSession = args.includes("--session-id")
		? args.flatMap((arg) =>
				arg === "--session-id" ? ["--session-id", sessionId, "--session-dir", sessionDir] : [arg],
			)
		: args;
	const spawnSpec: BackgroundSpawn = { ...invocation, args: withSession };
	const run: BackgroundRun = {
		id,
		agent,
		task,
		state: "running",
		turns: 0,
		sessionId,
		sessionDir,
		spawn: spawnSpec,
		progressAt: Date.now(),
	};
	runs.set(id, run);
	driveRun(run, spawnSpec, onComplete);
	return id;
}

/** Spawn the child for a run and wire its lifecycle back onto the record. */
function driveRun(run: BackgroundRun, invocation: BackgroundSpawn, onComplete: (run: BackgroundRun) => void): void {
	// Node fires both 'error' and 'close' on a spawn failure (ENOENT); complete once.
	let completed = false;
	// A resume starts a new quiet stretch: the stall clock measures from the spawn until the first progress.
	run.progressAt = Date.now();
	// `deferNotice` holds the notification until the start or resume call has returned: the
	// caller announces the run after that, and a completion delivered first left listeners
	// with a run that started and never stopped. The record itself settles at once.
	const complete = (deferNotice = false): void => {
		if (completed) return;
		completed = true;
		settleRun(run, onComplete, deferNotice);
	};
	// The marker and depth in env let the child's subagent tool enforce the nesting cap. The run is
	// already registered as running by the caller, so a spawn that throws synchronously
	// (see spawnChild) must settle the record here: left as it was, the phantom held a cap
	// slot with no kill and no eviction for the life of the process.
	const spawned = spawnChild(invocation.command, invocation.args, {
		cwd: invocation.cwd,
		env: { ...process.env, ...childNestingEnv(), ...invocation.env, ...fleetChildEnv(run.id) },
	});
	if ("error" in spawned) {
		run.live = false;
		run.state = "failed";
		run.exitCode = 1;
		run.stderr = spawned.error.message;
		complete(true);
		return;
	}
	const proc = spawned.proc;
	const tracker = startTracking({
		id: run.id,
		agent: run.agent,
		task: run.task,
		...configuredRuntime(invocation.args),
		background: true,
	});
	tracker?.setPid(proc.pid);
	run.live = true;
	const procStartTime = readProcessStartTime(proc.pid);
	const killGroup = (signal: NodeJS.Signals): void =>
		killProcessTree(proc, signal, process.platform, signal === "SIGKILL" ? procStartTime : undefined);
	run.kill = () => {
		killGroup("SIGTERM");
		// A child ignoring SIGTERM would hold its cap slot and process forever.
		const escalate = setTimeout(() => killGroup("SIGKILL"), CANCEL_KILL_GRACE_MS);
		escalate.unref();
		proc.once("close", () => clearTimeout(escalate));
	};
	// Parsed as it streams: buffering the whole JSONL replays every tool result echoed
	// by the child through the parent's memory for the life of the run. A maxTurns cap
	// kills the child at the turn boundary after its Nth turn, so the output so far is
	// preserved and no turn is cut mid-flight.
	const maxTurns = invocation.maxTurns;
	// A maxTurns cap kills the child with SIGTERM, so its close arrives with a null code.
	// That is a clean boundary end (the foreground path treats the same cap as success),
	// so remember it and do not misreport the run as failed.
	let cappedByMaxTurns = false;
	let wrapUpGraceTimer: ReturnType<typeof setTimeout> | undefined;
	proc.once("close", () => {
		if (wrapUpGraceTimer) {
			clearTimeout(wrapUpGraceTimer);
			wrapUpGraceTimer = undefined;
		}
	});
	const parser = createJsonlOutputParser(
		maxTurns
			? (turns, stopReason) => {
					if (turns < maxTurns) return;
					cappedByMaxTurns = true;
					if (turns === maxTurns && stopReason === "stop") {
						wrapUpGraceTimer ??= setTimeout(() => run.kill?.(), 1_500);
						wrapUpGraceTimer.unref();
					} else {
						if (wrapUpGraceTimer) {
							clearTimeout(wrapUpGraceTimer);
							wrapUpGraceTimer = undefined;
						}
						run.kill?.();
					}
				}
			: undefined,
		() => {
			run.progressAt = Date.now();
		},
		tracker ? (line) => tracker.onLine(line) : undefined,
	);
	let stderrTail = "";
	const decodeStdout = utf8Chunks();
	const decodeStderr = utf8Chunks();
	proc.stdout.on("data", (data) => {
		parser.push(decodeStdout(data));
	});
	// An 'error' on a stream with no listener is rethrown by EventEmitter, and this one
	// belongs to a detached child, so a pipe read failure would exit Nycode the same way an
	// unguarded completion would. The foreground runner guards its streams the same way.
	proc.stdout.on("error", () => {});
	proc.stderr?.on("data", (data) => {
		stderrTail = (stderrTail + decodeStderr(data)).slice(-STDERR_TAIL_CHARS);
	});
	proc.stderr?.on("error", () => {});
	proc.on("close", (code) => {
		// On async spawn failure (ENOENT), Node fires 'error' before 'close' with code -2:
		// do not overwrite the error handler's exitCode and stderr diagnostic.
		if (completed) return;
		const { text, turns, cost, actions, lastTextBeforeActions, reportedToParent } = parser.flush();
		delete run.kill;
		run.live = false;
		if (run.resumeTaskDir) {
			removeTmpPrompt({ dir: run.resumeTaskDir, filePath: path.join(run.resumeTaskDir, "prompt.txt") });
			delete run.resumeTaskDir;
		}
		if (cost > 0) {
			run.cost = (run.cost ?? 0) + cost;
			recordSpawnCost(cost);
		}
		// A cancelled run keeps that state: its non-zero exit is the cancellation. A
		// maxTurns cap ends cleanly with output preserved, so it counts as done, not failed.
		if (run.state !== "cancelled") run.state = code === 0 || cappedByMaxTurns ? "done" : "failed";
		// Signal death arrives with code=null: mirror foreground run.ts by recording non-zero
		// so the fleet record cannot mistake an external kill (OOM, SIGKILL) for exit 0.
		run.exitCode = cappedByMaxTurns ? 0 : (code ?? 1);
		// Claude marks a maxTurns-capped run's output as partial and offers a resume.
		// The summary carries the run's last tool calls, like the foreground note: the
		// streamed text alone says nothing about work done after it.
		if (cappedByMaxTurns) {
			run.partial = true;
			run.partialSummary = buildCappedRunSummary(actions, {
				lastTextBeforeActions,
				transcriptPath: copySessionTranscript(run),
			});
		}
		run.output = text;
		if (reportedToParent) run.reportedToParent = true;
		else delete run.reportedToParent;
		run.turns = turns;
		const trimmedStderr = stderrTail.trim();
		if (trimmedStderr) run.stderr = trimmedStderr;
		else delete run.stderr;
		// The fleet's stop marker: how a parent process learns its child was stopped, and by whom.
		const stopBy = stopOrigin(currentFleetDir(), run.id);
		if (stopBy) {
			run.state = "cancelled";
			run.output = `${run.output ?? ""}\n[${stopNote(stopBy)}]`.trim();
		}
		const closeError = run.state === "failed" && run.stderr ? run.stderr.slice(-300) : undefined;
		tracker?.finish({
			exitCode: run.exitCode,
			cancelled: run.state === "cancelled",
			partial: run.partial === true && run.state === "done",
			...(closeError !== undefined ? { error: closeError } : {}),
		});
		complete();
	});
	proc.on("error", (error) => {
		if (completed) return;
		delete run.kill;
		run.live = false;
		run.state = "failed";
		run.exitCode = 1;
		run.stderr = stderrTail.trim() || error.message;
		tracker?.finish({
			exitCode: run.exitCode,
			cancelled: false,
			partial: false,
			...(run.stderr ? { error: run.stderr.slice(-300) } : {}),
		});
		complete();
	});
}
