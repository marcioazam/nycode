import type { ChildProcess, SpawnOptions, SpawnOptionsWithStdioTuple, StdioNull, StdioPipe } from "node:child_process";
import { readFileSync, renameSync } from "node:fs";
import type { Readable } from "node:stream";
import { SAFE_INTERNAL_GIT_CONFIG_ARGS, scrubRepoLocalGitEnv } from "../../../git/hardened-git.ts";
import { spawnProcess, spawnProcessSync, waitForChildProcess } from "../../../process/child-process.ts";
import { isStdoutTakenOver } from "../../lifecycle/output-guard.ts";
import type { PackageCommandOutput, PackageManagerState } from "./types.ts";

export const NETWORK_TIMEOUT_MS = 10000;
export const UPDATE_CHECK_CONCURRENCY = 4;
export const GIT_UPDATE_CONCURRENCY = 4;

/** End of a captured command's output kept for its error message. */
const CAPTURED_OUTPUT_TAIL_CHARS = 8000;

/** Output of git, or of ssh run by git, that failed because it could not ask for credentials. */
const GIT_PROMPT_FAILURE =
	/terminal prompts disabled|could not read (Username|Password)|Permission denied \(publickey|Host key verification failed|passphrase/i;

const GIT_CREDENTIALS_HINT =
	"git cannot ask for a password or passphrase while Nycode runs. Set up a git credential helper or an ssh agent, or install the package once from the shell with `nycode install <source>`.";

const SYNC_SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DEFAULT_RENAME_MAX_ATTEMPTS = 20;
const DEFAULT_RENAME_DELAY_MS = 25;

export interface RenameWithRetryOptions {
	maxAttempts?: number;
	delayMs?: number;
	renameImpl?: (oldPath: string, newPath: string) => void;
	sleepImpl?: (ms: number) => void;
}

function getEnv(): NodeJS.ProcessEnv {
	if (process.platform !== "linux" || Object.keys(process.env).length > 0) {
		return process.env;
	}
	try {
		const data = readFileSync("/proc/self/environ", "utf-8");
		const env: NodeJS.ProcessEnv = {};
		for (const entry of data.split("\0")) {
			const idx = entry.indexOf("=");
			if (idx > 0) {
				env[entry.slice(0, idx)] = entry.slice(idx + 1);
			}
		}
		return env;
	} catch {
		return process.env;
	}
}

/** Make git and ssh fail instead of prompting on the terminal, which a captured command cannot answer. */
function getNonInteractiveGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return {
		...scrubRepoLocalGitEnv(env),
		GIT_TERMINAL_PROMPT: "0",
		// A user-defined GIT_SSH_COMMAND is kept: it may be needed to reach the host at all.
		GIT_SSH_COMMAND: env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
	};
}

/** Package git commands run with hooks, fsmonitor and embedded bare repositories disabled. */
function internalCommandArgs(command: string, args: string[]): string[] {
	return command === "git" ? [...SAFE_INTERNAL_GIT_CONFIG_ARGS, ...args] : args;
}

function syncSleep(ms: number): void {
	if (ms > 0) {
		Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, ms);
	}
}

/** Rename a file or directory, retrying transient Windows lock errors (`EPERM`, `EBUSY`, `EACCES`). */
export function renameWithRetrySync(oldPath: string, newPath: string, options?: RenameWithRetryOptions): void {
	const maxAttempts = options?.maxAttempts ?? DEFAULT_RENAME_MAX_ATTEMPTS;
	const delayMs = options?.delayMs ?? DEFAULT_RENAME_DELAY_MS;
	const renameImpl = options?.renameImpl ?? renameSync;
	const sleepImpl = options?.sleepImpl ?? syncSleep;

	for (let attempt = 1; ; attempt++) {
		try {
			renameImpl(oldPath, newPath);
			return;
		} catch (error: unknown) {
			const retryable =
				error instanceof Error &&
				"code" in error &&
				typeof error.code === "string" &&
				RENAME_RETRY_CODES.has(error.code);
			if (!retryable || attempt >= maxAttempts) {
				throw error;
			}
			sleepImpl(delayMs);
		}
	}
}

export async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
	if (tasks.length === 0) {
		return [];
	}

	const results: T[] = new Array(tasks.length);
	let nextIndex = 0;
	const workerCount = Math.max(1, Math.min(limit, tasks.length));

	const worker = async () => {
		while (true) {
			const index = nextIndex;
			nextIndex += 1;
			if (index >= tasks.length) {
				return;
			}
			const task = tasks[index];
			if (task !== undefined) {
				results[index] = await task();
			}
		}
	};

	await Promise.all(Array.from({ length: workerCount }, () => worker()));
	return results;
}

export function spawnCommand(command: string, args: string[], options?: { cwd?: string }): ChildProcess {
	const env = scrubRepoLocalGitEnv(getEnv());
	const spawnOptions: SpawnOptions = {
		stdio: isStdoutTakenOver() ? ["ignore", 2, 2] : "inherit",
		env,
		...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
	};
	return spawnProcess(command, internalCommandArgs(command, args), spawnOptions);
}

export interface CapturedChildProcess {
	stdout: Readable;
	stderr: Readable;
	kill(): boolean;
	once(event: "error", listener: (error: Error) => void): unknown;
	once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

export function spawnCaptureCommand(
	command: string,
	args: string[],
	options?: { cwd?: string; env?: Record<string, string> },
): CapturedChildProcess {
	const baseEnv = scrubRepoLocalGitEnv(getEnv());
	const env = options?.env ? { ...baseEnv, ...options.env } : baseEnv;
	const spawnOptions: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe> = {
		stdio: ["ignore", "pipe", "pipe"],
		env,
		...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
	};
	return spawnProcess(command, internalCommandArgs(command, args), spawnOptions);
}

export function runCommandCapture(
	command: string,
	args: string[],
	options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		const child = commandOps.spawnCaptureCommand(command, args, options);
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timeout =
			typeof options?.timeoutMs === "number"
				? setTimeout(() => {
						timedOut = true;
						child.kill();
					}, options.timeoutMs)
				: undefined;

		child.stdout.on("data", (data: Buffer | string) => {
			stdout += data.toString();
		});
		child.stderr.on("data", (data: Buffer | string) => {
			stderr += data.toString();
		});
		child.once("error", (error) => {
			if (timeout) clearTimeout(timeout);
			reject(error);
		});
		child.once("close", (code, signal) => {
			if (timeout) clearTimeout(timeout);
			if (timedOut) {
				reject(new Error(`${command} ${args.join(" ")} timed out after ${options?.timeoutMs}ms`));
				return;
			}
			if (code === 0) {
				resolvePromise(stdout.trim());
				return;
			}
			const exitStatus = code === null ? `signal ${signal ?? "unknown"}` : `code ${code}`;
			reject(new Error(`${command} ${args.join(" ")} failed with ${exitStatus}: ${stderr || stdout}`));
		});
	});
}

/**
 * Run a command without touching the terminal: output is piped and git and ssh cannot prompt.
 * Only the end of the output is kept, for the error message.
 */
async function runCommandCaptured(command: string, args: string[], options?: { cwd?: string }): Promise<void> {
	const spawnOptions: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe> = {
		stdio: ["ignore", "pipe", "pipe"],
		env: getNonInteractiveGitEnv(getEnv()),
		...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
	};
	const child = spawnProcess(command, internalCommandArgs(command, args), spawnOptions);
	let output = "";
	const append = (chunk: Buffer) => {
		output = (output + chunk.toString()).slice(-CAPTURED_OUTPUT_TAIL_CHARS);
	};
	child.stdout.on("data", append);
	child.stderr.on("data", append);
	// Waits for the pipes too, but not for a background process an npm script left holding them.
	const code = await waitForChildProcess(child);
	if (code === 0) return;
	const tail = output.trim();
	const hint = command === "git" && GIT_PROMPT_FAILURE.test(tail) ? `\n${GIT_CREDENTIALS_HINT}` : "";
	throw new Error(`${command} ${args.join(" ")} failed with code ${code}${tail ? `:\n${tail}` : ""}${hint}`);
}

export function runCommand(
	command: string,
	args: string[],
	options?: { cwd?: string; commandOutput?: PackageCommandOutput },
): Promise<void> {
	if (options?.commandOutput === "capture") {
		return runCommandCaptured(command, args, options);
	}
	return new Promise((resolvePromise, reject) => {
		const child = commandOps.spawnCommand(command, args, options);
		child.on("error", reject);
		child.on("exit", (code) => {
			if (code === 0) {
				resolvePromise();
			} else {
				reject(new Error(`${command} ${args.join(" ")} failed with code ${code}`));
			}
		});
	});
}

export function runStateCommand(
	state: PackageManagerState,
	command: string,
	args: string[],
	options?: { cwd?: string },
): Promise<void> {
	if (state.commandOutput === "capture") {
		return commandOps.runCommand(command, args, { ...options, commandOutput: "capture" });
	}
	if (options !== undefined) {
		return commandOps.runCommand(command, args, options);
	}
	return commandOps.runCommand(command, args);
}

export function runCommandSync(command: string, args: string[]): string {
	const env = getEnv();
	const result = spawnProcessSync(command, args, {
		stdio: ["ignore", "pipe", "pipe"],
		encoding: "utf-8",
		env,
	});
	if (result.error || result.status !== 0) {
		throw new Error(
			`Failed to run ${command} ${args.join(" ")}: ${result.error?.message || result.stderr || result.stdout}`,
		);
	}
	return (result.stdout || result.stderr || "").trim();
}

export const commandOps = {
	spawnCommand,
	spawnCaptureCommand,
	runCommandCapture,
	runCommand,
	runCommandSync,
	renameGitDirectory: (oldPath: string, newPath: string): void => {
		renameWithRetrySync(oldPath, newPath);
	},
};
