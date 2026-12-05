// The `/goal --verify "<cmd>"` check: a command run before the LLM evaluator, so a goal whose tests still fail is
// sent back to work without an evaluator call. It runs only when the user trusted that exact command for that exact
// directory (a 0600 store of sha256(realpath(cwd) NUL command), written after an explicit confirmation), so a command
// written into a repository file never runs on its own. Output is capped, the run is timed out and killed as a group.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { atomicWriteFile } from "../../extensions/_shared/util/atomic-write.ts";
import { getShellConfig, killProcessTree, SHELL_COMMAND_ENV_VAR } from "../../process/shell.ts";
import { decide } from "../permissions/guard/decide.ts";

export type VerifyOutcome =
	| { kind: "skipped" }
	| { kind: "untrusted"; command: string }
	| { kind: "refused"; command: string; reason: string }
	| { kind: "passed"; durationMs: number; outputExcerpt: string }
	| { kind: "failed"; exitCode: number | null; timedOut: boolean; outputExcerpt: string };

export const VERIFY_TIMEOUT_MS = 5 * 60_000;
export const VERIFY_OUTPUT_CAP = 16 * 1024;
const STORE = "goal-verify-trust.json";

const storePath = (agentDir: string): string => join(agentDir, STORE);

/** The trust key of `command` in `cwd`: its real path, so a link to the directory is the same directory. */
export function verifyTrustKey(cwd: string, command: string): string {
	let real = cwd;
	try {
		real = realpathSync(cwd);
	} catch {
		// a missing directory keys on its path as given
	}
	return createHash("sha256").update(`${real}\0${command.trim()}`).digest("hex");
}

/** The trusted keys; an unreadable, linked or malformed store trusts nothing (fail closed). */
function readStore(agentDir: string): Set<string> {
	const file = storePath(agentDir);
	try {
		if (lstatSync(file).isSymbolicLink()) return new Set();
		const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
		const keys = typeof raw === "object" && raw !== null ? (raw as { trusted?: unknown }).trusted : undefined;
		return new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : []);
	} catch {
		return new Set();
	}
}

export function isVerifyTrusted(cwd: string, command: string, agentDir: string = getAgentDir()): boolean {
	return readStore(agentDir).has(verifyTrustKey(cwd, command));
}

/** Records the user's trust in `command` for `cwd` (0600, written atomically). */
export function trustVerifyCommand(cwd: string, command: string, agentDir: string = getAgentDir()): void {
	const keys = readStore(agentDir);
	keys.add(verifyTrustKey(cwd, command));
	mkdirSync(agentDir, { recursive: true, mode: 0o700 });
	atomicWriteFile(storePath(agentDir), `${JSON.stringify({ trusted: [...keys] }, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Runs the goal's verify command when it is trusted and the permission guard does not deny it. Exit 0 passes; any
 * other exit, a timeout or an abort fails, with the last 16 KiB of output for the model.
 */
export async function runVerifyCommand(
	command: string | undefined,
	cwd: string,
	options: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined; agentDir?: string | undefined } = {},
): Promise<VerifyOutcome> {
	if (!command?.trim()) return { kind: "skipped" };
	if (!isVerifyTrusted(cwd, command, options.agentDir)) return { kind: "untrusted", command };
	const verdict = decide({ tool: "Bash", input: { command }, cwd, project: cwd, bypass: false });
	if (verdict.kind === "deny") return { kind: "refused", command, reason: verdict.reason };
	if (options.signal?.aborted) return { kind: "failed", exitCode: null, timedOut: false, outputExcerpt: "" };
	const started = Date.now();
	return new Promise((resolve) => {
		// The platform shell of the bash tool: a fixed `sh` does not exist on Windows, `detached` there
		// would give the child its own console window, and killing a process group throws (S9/S12).
		const shellConfig = (() => {
			try {
				return getShellConfig();
			} catch (error) {
				resolve({
					kind: "failed",
					exitCode: null,
					timedOut: false,
					outputExcerpt: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			}
		})();
		if (!shellConfig) return;
		const transport = shellConfig.commandTransport ?? "argv";
		const commandFromStdin = transport === "stdin";
		const args = transport === "argv" ? [...shellConfig.args, command] : shellConfig.args;
		const child = spawn(shellConfig.shell, args, {
			cwd,
			detached: process.platform !== "win32",
			windowsHide: true,
			stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
			...(transport === "env" ? { env: { ...process.env, [SHELL_COMMAND_ENV_VAR]: command } } : {}),
		});
		if (commandFromStdin) {
			child.stdin?.on("error", () => {
				// broken pipe when the shell exits before consuming stdin
			});
			child.stdin?.end(`${command}\n`);
		}
		let output = "";
		let timedOut = false;
		const keep = (chunk: Buffer) => {
			output = (output + chunk.toString("utf8")).slice(-VERIFY_OUTPUT_CAP);
		};
		child.stdout?.on("data", keep);
		child.stderr?.on("data", keep);
		const killGroup = () => {
			// killProcessTree is the group SIGKILL off Windows and taskkill /F /T there.
			if (child.pid !== undefined) killProcessTree(child.pid);
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, options.timeoutMs ?? VERIFY_TIMEOUT_MS);
		const onAbort = () => killGroup();
		options.signal?.addEventListener("abort", onAbort, { once: true });
		const done = (exitCode: number | null) => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			const outputExcerpt = output.trim();
			resolve(
				exitCode === 0 && !timedOut && !options.signal?.aborted
					? { kind: "passed", durationMs: Date.now() - started, outputExcerpt }
					: { kind: "failed", exitCode, timedOut, outputExcerpt },
			);
		};
		child.on("error", (error) => {
			output += `\n${error.message}`;
			done(null);
		});
		child.on("close", (code) => done(code));
	});
}

/** What the model and the evaluator are told about a verify outcome. */
export function verifyReport(outcome: VerifyOutcome): string | undefined {
	switch (outcome.kind) {
		case "skipped":
			return undefined;
		case "untrusted":
			return `Verify command not run: "${outcome.command}" is not trusted for this directory (set it again with /goal --verify to confirm it).`;
		case "refused":
			return `Verify command not run: the permission guard denies it (${outcome.reason}).`;
		case "passed":
			return `Verify command passed in ${Math.round(outcome.durationMs / 1000)}s.`;
		case "failed":
			return `Verify command failed (${outcome.timedOut ? "timed out" : `exit ${outcome.exitCode ?? "signal"}`}). Fix this before the goal can be met:\n${outcome.outputExcerpt}`;
	}
}
