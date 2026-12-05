import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { type ChildProcess, spawn } from "child_process";
import { type Static, Type } from "typebox";
import { applySessionEnvDelta } from "../../../extensions/_shared/hooks/slots.ts";
import {
	type AdoptedBackgroundProcess,
	backgroundAllowed,
	backgroundShell,
	getBackgroundShellAdopt,
} from "../../../extensions/_shared/seams/background-shell.ts";
import { writeOutputFile } from "../../../fs/output-files.ts";
import { wrapSpawnWithMemoryLimit } from "../../../process/cgroup-memory.ts";
import { waitForChildProcess } from "../../../process/child-process.ts";
import {
	getShellConfig,
	getShellEnv,
	killProcessTreeGraceful,
	SHELL_COMMAND_ENV_VAR,
	type ShellConfig,
	trackDetachedChildPid,
	untrackDetachedChildPid,
} from "../../../process/shell.ts";
import type { ExtensionContext, ToolDefinition } from "../../extensions/types.ts";
import {
	classifySandboxRunnerFailure,
	type OsSandboxSettings,
	wrapShellConfigWithOsSandbox,
} from "../../permissions/os-sandbox.ts";
import { forgetReads } from "../read/file-read-state.ts";
import { BASH_UPDATE_THROTTLE_MS, createShellRenderers } from "../renderers/bash.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, type TruncationResult, truncateTail } from "../truncate.ts";
import { classifyBashExit } from "./bash-exit.ts";
import { exitOneMeaning } from "./bash-exit-semantics.ts";
import { minimizeBashOutput } from "./bash-minimizer.ts";
import { applyBashTimeout, DEFAULT_TIMEOUT_S } from "./bash-timeout.ts";
import { OutputAccumulator, type OutputSnapshot } from "./output-accumulator.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
/** Output limit of `structuredContent.output`, which programmatic callers such as codemode scripts receive. */
const STRUCTURED_OUTPUT_MAX_BYTES = 1024 * 1024;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

/**
 * Condensed model-facing output (`NYCODE_BASH_MINIMIZE=1`, audit finding 9). The raw output is
 * always on disk and its path is in the footer, so nothing is lost.
 */
async function condenseShellOutput(
	command: string,
	raw: string,
	savedPath: string | undefined,
): Promise<string | undefined> {
	const minimized = minimizeBashOutput(command, raw);
	if (!minimized) return undefined;
	const rawPath = savedPath ?? (await writeOutputFile("nycode-bash", ".log", raw));
	const shown = truncateTail(minimized.text);
	const footer = `[Output condensed by the ${minimized.filter} filter: ${formatSize(Buffer.byteLength(raw))} -> ${formatSize(Buffer.byteLength(shown.content))}${shown.truncated ? ", last lines shown" : ""}. Raw output: ${rawPath}]`;
	return `${shown.content}\n\n${footer}`;
}

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
	if (timeout === undefined) return undefined;
	if (!Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout: must be a finite number of seconds");
	}

	const timeoutMs = timeout * 1000;
	if (timeoutMs > MAX_TIMEOUT_MS) {
		throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
	}
	return timeoutMs;
}

const bashSchema = Type.Object({
	command: Type.String({ description: "Shell command to execute" }),
	timeout: Type.Optional(
		Type.Number({
			description:
				"Timeout in seconds (default 120s / max 600s in interactive mode; default 600s / max 1800s in headless/subagent mode)",
		}),
	),
	run_in_background: Type.Optional(
		Type.Boolean({
			description:
				"Run the command in the background and keep working; you are notified when it finishes. Stop it with task_stop.",
		}),
	),
});

export const bashToolSystemPromptContribution = {
	snippet: "Execute bash commands (ls, grep, find, etc.)",
	guidelines: ["You can inspect NYCODE_* environment variables for current model and session details."],
} as const;

export type BashToolInput = Static<typeof bashSchema>;

/**
 * Result for programmatic callers such as codemode scripts. A non-zero exit code is an error result for the model, but scripts still resolve to this value.
 * `output` is not limited like the model-facing output: callers decide how much of it reaches the model.
 */
const bashOutputSchema = Type.Object({
	output: Type.String({ description: "Combined stdout and stderr, possibly truncated" }),
	truncated: Type.Boolean(),
	full_output_path: Type.Optional(Type.String({ description: "Full output, when truncated" })),
	full_output_error: Type.Optional(
		Type.String({ description: "Why the full output could not be saved, when truncated and saving failed" }),
	),
	exit_code: Type.Number(),
	wall_time_seconds: Type.Number(),
});

export type BashToolOutput = Static<typeof bashOutputSchema>;

export interface BashToolDetails {
	truncation?: TruncationResult;
	fullOutputPath?: string;
	/** Why the full output could not be saved to a temp file, when it could not. */
	fullOutputError?: string;
}

/**
 * Pluggable operations for the bash tool.
 * Override these to delegate command execution to remote systems (for example SSH).
 */
export interface BashOperations {
	/**
	 * Execute a command and stream output.
	 * @param command The command to execute
	 * @param cwd Working directory
	 * @param options Execution options
	 * @returns Promise resolving to the exit code. Report signal terminations as 128 + signal number;
	 * a null exit code is treated as a failed command.
	 */
	exec: (
		command: string,
		cwd: string,
		options: {
			onData: (data: Buffer) => void;
			signal?: AbortSignal;
			timeout?: number;
			env?: NodeJS.ProcessEnv;
			onTimeoutAdopt?: (child: ChildProcess) => AdoptedBackgroundProcess | undefined;
		},
	) => Promise<{ exitCode: number | null; hasStderr?: boolean; adopted?: AdoptedBackgroundProcess }>;
}

/**
 * Timeout of the local shell backend. Its message keeps the `timeout:<seconds>` form custom operations throw.
 * `shellExit` is set when the shell itself exited before the deadline, so the tool was only still waiting
 * because background processes kept writing to the inherited stdout/stderr pipes (#11613).
 */
class ShellTimeoutError extends Error {
	readonly shellExit: { exitCode: number; afterSeconds: number } | undefined;

	constructor(timeout: number | undefined, shellExit: { exitCode: number; afterSeconds: number } | undefined) {
		super(`timeout:${timeout}`);
		this.shellExit = shellExit;
	}
}

/** Shared process execution used by the built-in shell tools. */
export function createLocalShellOperations(
	shellName: string,
	resolveShellConfig: () => ShellConfig,
	resolveSandbox?: () => OsSandboxSettings | undefined,
): BashOperations {
	return {
		exec: async (command, cwd, { onData, signal, timeout, env, onTimeoutAdopt }) => {
			const timeoutMs = resolveTimeoutMs(timeout);
			if (signal?.aborted) {
				throw new Error("aborted");
			}
			const baseShellConfig = resolveShellConfig();
			try {
				await fsAccess(cwd, constants.F_OK);
			} catch {
				throw new Error(`Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`);
			}
			const shellConfig = wrapShellConfigWithOsSandbox(baseShellConfig, cwd, resolveSandbox?.());

			const transport = shellConfig.commandTransport ?? "argv";
			const commandFromStdin = transport === "stdin";
			const shellEnv = env ?? getShellEnv();
			const spawnEnv = transport === "env" ? { ...shellEnv, [SHELL_COMMAND_ENV_VAR]: command } : shellEnv;
			const rawArgs = transport === "argv" ? [...shellConfig.args, command] : shellConfig.args;
			const wrapped = wrapSpawnWithMemoryLimit(shellConfig.shell, rawArgs, spawnEnv, { commandText: command });
			// nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- the bash tool runs the model's command by contract; the permission gate and hooks judge it before execute
			const child = spawn(wrapped.command, wrapped.args, {
				cwd,
				detached: process.platform !== "win32",
				env: spawnEnv,
				stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
				windowsHide: true,
			});
			if (commandFromStdin) {
				child.stdin?.on("error", () => {
					// Ignore broken pipe when child exits before consuming stdin.
				});
				child.stdin?.end(command);
			}
			if (child.pid) trackDetachedChildPid(child.pid);
			const startedAt = performance.now();
			let shellExitedAfterMs: number | undefined;
			child.once("exit", () => {
				shellExitedAfterMs = performance.now() - startedAt;
			});
			let timedOut = false;
			let hasStderr = false;
			let adoptedResult: AdoptedBackgroundProcess | undefined;
			let resolveAdopted: ((adopted: AdoptedBackgroundProcess) => void) | undefined;
			const adoptedPromise = onTimeoutAdopt
				? new Promise<AdoptedBackgroundProcess>((resolve) => {
						resolveAdopted = resolve;
					})
				: undefined;
			let exitedBeforeDeadlineAfterMs: number | undefined;
			let timeoutHandle: NodeJS.Timeout | undefined;
			const onStderr = (chunk: Buffer) => {
				if (chunk.length > 0) hasStderr = true;
				onData(chunk);
			};
			const onAbort = () => {
				if (child.pid && !adoptedResult) void killProcessTreeGraceful(child.pid);
			};

			try {
				// Set timeout if provided.
				if (timeoutMs !== undefined) {
					timeoutHandle = setTimeout(() => {
						if (
							onTimeoutAdopt &&
							child.exitCode === null &&
							child.signalCode === null &&
							shellExitedAfterMs === undefined
						) {
							const adopted = onTimeoutAdopt(child);
							if (adopted) {
								adoptedResult = adopted;
								child.stdout?.removeListener("data", onData);
								child.stderr?.removeListener("data", onStderr);
								if (child.pid) untrackDetachedChildPid(child.pid);
								resolveAdopted?.(adopted);
								return;
							}
						}
						timedOut = true;
						exitedBeforeDeadlineAfterMs = shellExitedAfterMs;
						// Also when the shell already exited: on Unix the group kill still reaches background
						// processes holding the pipes. Windows cannot find them once the shell pid is gone.
						if (child.pid) void killProcessTreeGraceful(child.pid);
					}, timeoutMs);
				}
				// Stream stdout and stderr while tracking whether stderr produced any bytes.
				child.stdout?.on("data", onData);
				child.stderr?.on("data", onStderr);
				// Handle abort signal by gracefully terminating the process tree.
				if (signal) {
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}
				// Handle shell spawn errors and wait for the process to terminate without hanging
				// on inherited stdio handles held by detached descendants.
				const waitPromise = waitForChildProcess(child);
				waitPromise.catch(() => {});
				const outcome:
					| { kind: "exited"; exitCode: number | null }
					| { kind: "adopted"; adopted: AdoptedBackgroundProcess } = adoptedPromise
					? await Promise.race([
							waitPromise.then((exitCode) => ({ kind: "exited" as const, exitCode })),
							adoptedPromise.then((adopted) => ({ kind: "adopted" as const, adopted })),
						])
					: { kind: "exited", exitCode: await waitPromise };
				if (outcome.kind === "adopted") {
					return { exitCode: 0, hasStderr, adopted: outcome.adopted };
				}
				const exitCode = outcome.exitCode;
				if (signal?.aborted) {
					throw new Error("aborted");
				}
				// A signal-killed shell has no exit code. Use the standard shell convention so
				// callers do not mistake the termination for a successful command.
				const signalCode = child.signalCode;
				const resolvedExitCode = exitCode ?? (signalCode ? 128 + (osConstants.signals[signalCode] ?? 0) : 1);
				if (timedOut) {
					throw new ShellTimeoutError(
						timeout,
						exitedBeforeDeadlineAfterMs !== undefined
							? { exitCode: resolvedExitCode, afterSeconds: Math.round(exitedBeforeDeadlineAfterMs / 100) / 10 }
							: undefined,
					);
				}
				return { exitCode: resolvedExitCode, hasStderr };
			} finally {
				if (child.pid && !adoptedResult) untrackDetachedChildPid(child.pid);
				if (timeoutHandle) clearTimeout(timeoutHandle);
				if (signal) signal.removeEventListener("abort", onAbort);
			}
		},
	};
}

/**
 * Create bash operations using Nycode's built-in local shell execution backend.
 *
 * This is useful for extensions that intercept user_bash and still want Nycode's
 * standard local shell behavior while wrapping or rewriting commands.
 */
export function createLocalBashOperations(options?: {
	shellPath?: string;
	sandbox?: OsSandboxSettings | (() => OsSandboxSettings | undefined);
}): BashOperations {
	const sandbox = options?.sandbox;
	const resolveSandbox: () => OsSandboxSettings | undefined = typeof sandbox === "function" ? sandbox : () => sandbox;
	return createLocalShellOperations("bash", () => getShellConfig(options?.shellPath), resolveSandbox);
}

export interface BashSpawnContext {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
}

export type BashSpawnHook = (context: BashSpawnContext) => BashSpawnContext;

function resolveSpawnContext(
	command: string,
	cwd: string,
	spawnHook: BashSpawnHook | undefined,
	exposeSessionEnvironment: boolean,
	ctx: ExtensionContext | undefined,
): BashSpawnContext {
	const env = { ...getShellEnv() };
	applySessionEnvDelta(env);
	delete env.NYCODE_SESSION_ID;
	delete env.NYCODE_SESSION_FILE;
	delete env.NYCODE_PROVIDER;
	delete env.NYCODE_MODEL;
	delete env.NYCODE_REASONING_LEVEL;
	delete env.NYCODE_CWD;
	if (exposeSessionEnvironment && ctx) {
		const model = ctx.model;
		const sessionId = ctx.sessionManager?.getSessionId?.();
		if (sessionId) env.NYCODE_SESSION_ID = sessionId;
		env.NYCODE_CWD = cwd;
		const sessionFile = ctx.sessionManager?.getSessionFile?.();
		if (sessionFile) env.NYCODE_SESSION_FILE = sessionFile;
		if (model) {
			env.NYCODE_PROVIDER = model.provider;
			env.NYCODE_MODEL = model.id;
		}
		if (ctx.thinkingLevel) env.NYCODE_REASONING_LEVEL = ctx.thinkingLevel;
	}
	const baseContext: BashSpawnContext = { command, cwd, env };
	return spawnHook ? spawnHook(baseContext) : baseContext;
}

export interface BashToolOptions {
	/** Custom operations for command execution. Default: local shell */
	operations?: BashOperations;
	/** Command prefix prepended to every command (for example shell setup commands) */
	commandPrefix?: string;
	/** Optional explicit shell path from settings */
	shellPath?: string;
	/** Expose current Nycode session metadata as NYCODE_* environment variables. Default: true */
	exposeSessionEnvironment?: boolean;
	/** Hook to adjust command, cwd, or env before execution */
	spawnHook?: BashSpawnHook;
	/** Keep a command that hits its timeout running in the background (`tools.bash.backgroundOnTimeout`). Default: false */
	backgroundOnTimeout?: boolean;
	/** Optional OS kernel sandbox policy (`settings.sandbox`). Default: `{ mode: "off" }` */
	sandbox?: OsSandboxSettings | (() => OsSandboxSettings | undefined);
	/**
	 * Report exit code 1 of a final grep, rg, git grep, diff, git diff, test or `[` as a result, not an error
	 * (ZCode audit finding 24). Bash only. Default: `NYCODE_BASH_SEMANTIC_EXIT=1`, off until evaluated.
	 */
	semanticExitCodes?: boolean;
	/** Timeout in ms of a call that sets none (`tools.timeouts.bash`). Default: 600 s */
	defaultTimeoutMs?: number;
}

export type BashRenderState = {
	startedAt: number | undefined;
	endedAt: number | undefined;
	interval: NodeJS.Timeout | undefined;
};

export interface ShellToolConfig {
	name: string;
	label: string;
	shellName: string;
	prompt: string;
	promptSnippet: string;
	promptGuidelines?: readonly string[];
	tempFilePrefix: string;
}

export function createShellToolDefinition(
	cwd: string,
	config: ShellToolConfig,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	const shellPath = options?.shellPath;
	const sandbox = options?.sandbox;
	const ops =
		options?.operations ??
		createLocalBashOperations({
			...(shellPath === undefined ? {} : { shellPath }),
			...(sandbox === undefined ? {} : { sandbox }),
		});
	const commandPrefix = options?.commandPrefix;
	const exposeSessionEnvironment = options?.exposeSessionEnvironment ?? true;
	const spawnHook = options?.spawnHook;
	const backgroundOnTimeout = options?.backgroundOnTimeout ?? false;
	const semanticExitCodes =
		config.name === "bash" && (options?.semanticExitCodes ?? process.env.NYCODE_BASH_SEMANTIC_EXIT === "1");
	const defaultTimeoutSeconds = (options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_S * 1000) / 1000;
	return {
		name: config.name,
		label: config.label,
		description: `Execute a ${config.shellName} command in the current working directory. Returns stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.`,
		promptSnippet: config.promptSnippet,
		...(exposeSessionEnvironment && config.promptGuidelines
			? { promptGuidelines: [...config.promptGuidelines] }
			: {}),
		parameters: bashSchema,
		outputSchema: bashOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			toolCallId,
			{
				command: requestedCommand,
				timeout: requestedTimeout,
				run_in_background,
			}: { command: string; timeout?: number; run_in_background?: boolean },
			signal?: AbortSignal,
			onUpdate?,
			ctx?: ExtensionContext,
		) {
			const shellKind: "bash" | "powershell" = config.name === "powershell" ? "powershell" : "bash";
			// Any command may change files, so reads recorded before it no longer prove a file unchanged.
			if (ctx) forgetReads(ctx.sessionManager);
			if (run_in_background === true) {
				const start = backgroundShell.get();
				// Running it in the foreground instead would block the turn on a command that may never exit.
				if (!start || !backgroundAllowed(ctx?.hasUI))
					throw new Error(
						"Background commands are not available in this session. Run the command in the foreground, with a timeout if it may not exit.",
					);
				const bgCommand = commandPrefix ? `${commandPrefix}\n${requestedCommand}` : requestedCommand;
				const bgSpawn = resolveSpawnContext(bgCommand, ctx?.cwd || cwd, spawnHook, exposeSessionEnvironment, ctx);
				const run = start(bgSpawn.command, bgSpawn.cwd, { shell: shellKind, env: bgSpawn.env });
				const output = `Command running in background with ID: ${run.id}. Output is being written to: ${run.logPath}. You will be notified when it completes; use task_stop to stop it.`;
				const structuredContent: BashToolOutput = { output, truncated: false, exit_code: 0, wall_time_seconds: 0 };
				return { content: [{ type: "text", text: output }], details: undefined, structuredContent };
			}
			// Auto-background adopt is interactive-only (ctx?.hasUI === true) and never runs in top-level `-p`.
			const eligibleForBg =
				backgroundOnTimeout &&
				requestedCommand.trim().length > 0 &&
				!/&\s*$/.test(requestedCommand) &&
				!/^\s*sleep /.test(requestedCommand);
			const adoptHook = eligibleForBg && backgroundAllowed(ctx?.hasUI) ? getBackgroundShellAdopt() : undefined;
			const useShellTrapFallback =
				eligibleForBg && (ctx === undefined || backgroundAllowed(ctx.hasUI)) && !adoptHook && shellKind === "bash";
			// nycode: K8 default 600 s / cap 1800 s timeout policy applied to both bash and powershell
			const { command, timeout } = applyBashTimeout(
				requestedCommand,
				requestedTimeout,
				toolCallId,
				useShellTrapFallback,
				defaultTimeoutSeconds,
			);
			const resolvedCommand = commandPrefix ? `${commandPrefix}\n${command}` : command;
			const spawnContext = resolveSpawnContext(
				resolvedCommand,
				ctx?.cwd || cwd,
				spawnHook,
				exposeSessionEnvironment,
				ctx,
			);
			const output = new OutputAccumulator({ tempFilePrefix: config.tempFilePrefix });
			let acceptingOutput = true;
			let updateTimer: NodeJS.Timeout | undefined;
			let updateDirty = false;
			let lastUpdateAt = 0;

			const emitOutputUpdate = () => {
				if (!onUpdate || !updateDirty) return;
				updateDirty = false;
				lastUpdateAt = Date.now();
				const snapshot = output.snapshot({ persistIfTruncated: true });
				onUpdate({
					content: [{ type: "text", text: snapshot.content || "" }],
					details: {
						...(snapshot.truncation.truncated ? { truncation: snapshot.truncation } : {}),
						...outputFileDetails(snapshot),
					},
				});
			};

			const clearUpdateTimer = () => {
				if (updateTimer) {
					clearTimeout(updateTimer);
					updateTimer = undefined;
				}
			};

			const scheduleOutputUpdate = () => {
				if (!onUpdate) return;
				updateDirty = true;
				const delay = BASH_UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
				if (delay <= 0) {
					clearUpdateTimer();
					emitOutputUpdate();
					return;
				}
				updateTimer ??= setTimeout(() => {
					updateTimer = undefined;
					emitOutputUpdate();
				}, delay);
			};

			if (onUpdate) {
				onUpdate({ content: [], details: undefined });
			}

			const handleData = (data: Buffer) => {
				if (!acceptingOutput) return;
				output.append(data);
				scheduleOutputUpdate();
			};

			const finishOutput = async () => {
				acceptingOutput = false;
				output.finish();
				clearUpdateTimer();
				emitOutputUpdate();
				// The file path is only final after closing: a write can still fail while the file flushes.
				await output.closeTempFile();
				return output.snapshot({ persistIfTruncated: true });
			};

			const formatOutput = (snapshot: OutputSnapshot, emptyText = "(no output)") => {
				const truncation = snapshot.truncation;
				let text = snapshot.content || emptyText;
				let details: BashToolDetails | undefined;
				if (truncation.truncated) {
					details = { truncation, ...outputFileDetails(snapshot) };
					const file = snapshot.fullOutputFile;
					const fullOutput =
						file?.kind === "failed"
							? `Could not save the full output: ${file.error}`
							: `Full output: ${file?.path}`;
					const startLine = truncation.totalLines - truncation.outputLines + 1;
					const endLine = truncation.totalLines;
					if (truncation.lastLinePartial) {
						const lastLineSize = formatSize(output.getLastLineBytes());
						text += `\n\n[Showing last ${formatSize(truncation.outputBytes)} of line ${startLine} (line is ${lastLineSize}). ${fullOutput}]`;
					} else if (truncation.truncatedBy === "lines") {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. ${fullOutput}]`;
					} else {
						text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). ${fullOutput}]`;
					}
				}
				return { text, details };
			};

			const appendStatus = (text: string, status: string) => `${text ? `${text}\n\n` : ""}${status}`;
			const startedAt = performance.now();

			try {
				let exitCode: number | null;
				let hasStderr = false;
				let adopted: AdoptedBackgroundProcess | undefined;
				try {
					const result = await ops.exec(spawnContext.command, spawnContext.cwd, {
						onData: handleData,
						...(signal === undefined ? {} : { signal }),
						...(timeout === undefined ? {} : { timeout }),
						env: spawnContext.env,
						...(adoptHook
							? {
									onTimeoutAdopt: (child: ChildProcess) => {
										const initialSnapshot = output.snapshot({ persistIfTruncated: false });
										return adoptHook({
											child,
											command: requestedCommand,
											cwd: spawnContext.cwd,
											shell: shellKind,
											...(initialSnapshot.content ? { initialOutput: initialSnapshot.content } : {}),
										});
									},
								}
							: {}),
					});
					exitCode = result.exitCode;
					hasStderr = result.hasStderr === true;
					adopted = result.adopted;
				} catch (err) {
					const snapshot = await finishOutput();
					const { text } = formatOutput(snapshot, "");
					if (err instanceof Error && err.message === "aborted") {
						throw new Error(appendStatus(text, "Command aborted"));
					}
					if (err instanceof Error && err.message.startsWith("timeout:")) {
						const timeoutSecs = err.message.split(":")[1];
						let status = `Command timed out after ${timeoutSecs} seconds`;
						if (err instanceof ShellTimeoutError && err.shellExit) {
							// Both facts matter: the command's real result, and that its background processes
							// were still writing output when the timeout hit (#11613).
							status += `. The shell exited with code ${err.shellExit.exitCode} after ${err.shellExit.afterSeconds} seconds, but background processes it started kept writing output until the timeout.`;
						}
						throw new Error(appendStatus(text, status));
					}
					throw err;
				}

				const snapshot = await finishOutput();
				const formatted = formatOutput(snapshot);
				const { details } = formatted;
				if (adopted) {
					const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
					const adoptedNotice = `[bash-timeout] Still running after ${timeout}s: moved to background with ID: ${adopted.id}. Output is being written to: ${adopted.logPath}. You will be notified when it completes; use task_stop to stop it.`;
					const combined = appendStatus(adopted.tail ?? (snapshot.content ? formatted.text : ""), adoptedNotice);
					const structuredContent: BashToolOutput = {
						output: combined,
						truncated: false,
						exit_code: 0,
						wall_time_seconds: wallTimeSeconds,
					};
					return { content: [{ type: "text", text: combined }], details, structuredContent };
				}
				if (exitCode === null) {
					throw new Error(appendStatus(formatted.text, "Command terminated without an exit code"));
				}
				const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
				const fullOutput = await output.readFullOutput(STRUCTURED_OUTPUT_MAX_BYTES);
				const savedPath = snapshot.fullOutputFile?.kind === "saved" ? snapshot.fullOutputFile.path : undefined;
				// structuredContent keeps the raw output; only the model-facing text is condensed.
				const outputText =
					process.env.NYCODE_BASH_MINIMIZE === "1" &&
					!fullOutput.truncated &&
					snapshot.fullOutputFile?.kind !== "failed"
						? ((await condenseShellOutput(command, fullOutput.content, savedPath)) ?? formatted.text)
						: formatted.text;
				const structuredContent: BashToolOutput = {
					output: fullOutput.content,
					truncated: fullOutput.truncated,
					...(fullOutput.truncated && snapshot.fullOutputFile?.kind === "saved"
						? { full_output_path: snapshot.fullOutputFile.path }
						: {}),
					...(fullOutput.truncated && snapshot.fullOutputFile?.kind === "failed"
						? { full_output_error: snapshot.fullOutputFile.error }
						: {}),
					exit_code: exitCode,
					wall_time_seconds: wallTimeSeconds,
				};
				// The prefix may set options such as pipefail, so only a lone command counts then; the always-on
				// classifier below reads the prefix for the same reason.
				const exitOne =
					semanticExitCodes && exitCode === 1 ? exitOneMeaning(requestedCommand, !commandPrefix) : undefined;
				if (exitOne) {
					return {
						content: [
							{ type: "text", text: appendStatus(outputText, `Command exited with code 1 (${exitOne})`) },
						],
						details,
						structuredContent,
					};
				}
				if (exitCode !== 0) {
					const classification =
						shellKind === "bash"
							? classifyBashExit(
									commandPrefix ? `${commandPrefix}\n${requestedCommand}` : requestedCommand,
									exitCode,
									hasStderr,
								)
							: { isError: true };
					if (!classification.isError) {
						const benignText = snapshot.content
							? classification.semanticNote
								? appendStatus(outputText, classification.semanticNote)
								: outputText
							: (classification.semanticNote ?? outputText);
						return { content: [{ type: "text", text: benignText }], details, structuredContent };
					}
					const sandboxDiag = classifySandboxRunnerFailure(outputText, exitCode);
					const statusMsg = sandboxDiag
						? `Command exited with code ${exitCode} (${sandboxDiag})`
						: `Command exited with code ${exitCode}`;
					return {
						content: [{ type: "text", text: appendStatus(outputText, statusMsg) }],
						details,
						structuredContent,
						isError: true,
					};
				}
				return { content: [{ type: "text", text: outputText }], details, structuredContent };
			} finally {
				clearUpdateTimer();
				if (ctx) forgetReads(ctx.sessionManager);
			}
		},
		...createShellRenderers(config.prompt),
	};
}

/** Where a snapshot's full output went: its file, or why it could not be saved. */
function outputFileDetails(snapshot: OutputSnapshot): Pick<BashToolDetails, "fullOutputPath" | "fullOutputError"> {
	const file = snapshot.fullOutputFile;
	if (file === undefined) return {};
	return file.kind === "saved" ? { fullOutputPath: file.path } : { fullOutputError: file.error };
}

const bashToolConfig: ShellToolConfig = {
	name: "bash",
	label: "bash",
	shellName: "bash",
	prompt: "$",
	promptSnippet: bashToolSystemPromptContribution.snippet,
	promptGuidelines: bashToolSystemPromptContribution.guidelines,
	tempFilePrefix: "nycode-bash",
};

export function createBashToolDefinition(
	cwd: string,
	options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined, BashRenderState> {
	return createShellToolDefinition(cwd, bashToolConfig, options);
}

export function createBashTool(cwd: string, options?: BashToolOptions): TypeBoxAgentTool<typeof bashSchema> {
	const definition = createBashToolDefinition(cwd, options);
	const tool = wrapToolDefinition(definition);
	Object.assign(tool, {
		promptSnippet: definition.promptSnippet,
		promptGuidelines: definition.promptGuidelines,
	});
	return tool;
}
