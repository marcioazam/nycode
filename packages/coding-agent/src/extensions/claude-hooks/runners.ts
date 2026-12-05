/**
 * The hook runners: one per hook type (shell command incl. exec-form, http POST,
 * in-process prompt, mcp_tool call, agent subagent), plus the timeout budget and
 * the process-group kill used by the shell runner.
 */

import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import type { Api, Model, Usage } from "@nycode/ai";
import { type CompletionRegistry, completeText, modelOutputLimit } from "../_shared/model/model-complete.ts";
import { runAgent } from "../_shared/seams/agent-run.ts";
import { callMcpTool } from "../_shared/seams/mcp-call.ts";
import { killProcessTree } from "../_shared/shell/process-tree.ts";
import { resolveShell } from "../_shared/shell/shell-resolve.ts";
import { errorMessage, isRecord } from "../_shared/util/values.ts";
import { type HookCommand, httpUrlAllowed, isBackgroundHook } from "./config.ts";
import { internalHook } from "./internal/registry.ts";

// Flat 60s default (unlike Claude's 600s) because timed-out gated hooks fail closed here.
const DEFAULT_TIMEOUT_S = 60;

/** Per-type defaults: 30s for `prompt`, 60s for `agent`; others use DEFAULT_TIMEOUT_S. */
const TYPE_DEFAULT_TIMEOUT_S: Record<string, number> = { prompt: 30, agent: 60 };

export interface HookRunResult {
	code: number;
	stdout: string;
	stderr: string;
	/** The hook was killed at its timeout, so its exit code carries no verdict. */
	timedOut: boolean;
	/** The process errored before delivering a verdict (spawn failure, EIO). */
	spawnFailed?: boolean;
	/** Output exceeded MAX_HOOK_OUTPUT_BYTES and was truncated. */
	stdoutTruncated?: boolean;
	stderrTruncated?: boolean;
	/** Process exceeded MAX_HOOK_FLOOD_BYTES and was killed to prevent host DoS. */
	flooded?: boolean;
}
/** Runs one configured hook entry, whatever its type; boundRunner dispatches. */
export type HookRunner = (hook: HookCommand, payload: unknown, timeoutMs: number) => Promise<HookRunResult>;
/** How one command hook is spawned, beyond the payload and its budget. Grouped rather
 * than trailing off the parameter list: the exec form, the shell choice and the
 * declaring plugin are all per-hook fields that arrive together from one HookCommand. */
export interface HookSpawnOptions {
	projectDir?: string;
	/** exec-form argv; shell-form when absent. */
	args?: string[];
	onChild?: (kill: () => void) => void;
	shell?: string;
	/** The declaring plugin's paths, exported to the child. */
	plugin?: { root: string; dataDir: string };
	/** Claude: "set automatically to the current session ID in ... hook command
	 * subprocesses ... this matches the session_id field in the hook JSON input and
	 * is updated on /clear." Absent in a stub context with no session manager. */
	sessionId?: string;
	/** Override flood kill threshold in bytes (defaults to MAX_HOOK_FLOOD_BYTES). */
	maxFloodBytes?: number;
	/** Temp env file path exposed via CLAUDE_ENV_FILE and NYCODE_ENV_FILE. */
	envFile?: string;
}

export type HookCommandRunner = (
	command: string,
	payload: unknown,
	timeoutMs: number,
	options?: HookSpawnOptions,
) => Promise<HookRunResult>;

/** Above 2^31-1 ms Node clamps a timer to 1ms, which would kill the hook instantly. */
const MAX_TIMEOUT_S = 2_147_483;

export function timeoutMs(command: HookCommand): number {
	// Claude does not enforce `timeout` on an `async` command hook (it does on
	// `asyncRewake`), so the budget is the Node timer ceiling: the timer exists only
	// so the delay never clamps, not as a deadline. Background hooks still running when
	// a headless run ends are killed instead.
	if (isBackgroundHook(command) && command.asyncRewake !== true) return MAX_TIMEOUT_S * 1000;
	// Non-positive values fall back to the default: a 0ms timer would fire before the
	// hook runs, and a timed-out PreToolUse hook fails closed, bricking the tool.
	const declared = command.timeout;
	const fallback = TYPE_DEFAULT_TIMEOUT_S[command.type ?? "command"] ?? DEFAULT_TIMEOUT_S;
	const seconds =
		typeof declared === "number" && Number.isFinite(declared) && declared > 0
			? Math.min(declared, MAX_TIMEOUT_S)
			: fallback;
	return seconds * 1000;
}

/** Claude's SessionEnd budget: hooks share 1.5 seconds so session exit (and /new,
 * /resume) cannot stall on a slow hook; a declared per-hook `timeout` raises the
 * budget to match, up to 60 seconds. An `async` command hook is the exception Claude
 * names ("apart from a command hook you run with async: true"): it runs in the
 * background, holds up nothing, and gets timeoutMs's no-deadline ceiling. */
export function sessionEndTimeoutMs(command: HookCommand): number {
	if (isBackgroundHook(command) && command.asyncRewake !== true) return timeoutMs(command);
	const declared = command.timeout;
	if (typeof declared === "number" && Number.isFinite(declared) && declared > 0) return Math.min(declared, 60) * 1000;
	return 1500;
}

/** Memory backstop per stream for a runaway hook (1 MiB). */
export const MAX_HOOK_OUTPUT_BYTES = 1_048_576;
/** Hard flood limit across stdout + stderr (4 MiB): kills flooding subprocesses even when async. */
export const MAX_HOOK_FLOOD_BYTES = 4 * 1024 * 1024;
/** Maximum characters of hook error/block feedback forwarded to model or UI. */
export const HOOK_FEEDBACK_MAX_CHARS = 50_000;
/** Maximum characters of hook additionalContext injected into model context. */
export const MAX_HOOK_CONTEXT_CHARS = 10_000;

/** Conventional exit code for a killed-on-timeout command, as `timeout(1)` reports it. */
const TIMEOUT_EXIT_CODE = 124;

/** Kill the shell and everything it spawned; see internal/process-tree. */
function killTree(child: ChildProcess): void {
	killProcessTree(child, "SIGKILL");
}

/** Create the plugin data directory the moment its path is handed to a child. Claude
 * describes it as "created on first reference"; a best-effort mkdir, since a hook whose
 * data dir cannot be created should still run. */
function ensureDir(dir: string): void {
	try {
		fs.mkdirSync(dir, { recursive: true });
	} catch {
		// The hook runs anyway; a script that needs the directory reports its own failure.
	}
}

/** The shell invocation for a shell-form command, or undefined when this machine has no
 * shell for it (Windows with neither Git Bash nor PowerShell). */
function shellInvocation(
	command: string,
	shell: string | undefined,
): { file: string; spawnArgs: string[] } | undefined {
	const resolved = resolveShell(shell);
	return resolved ? { file: resolved.file, spawnArgs: resolved.argsFor(command) } : undefined;
}

/** The environment a command hook's child runs with. */
function hookEnv(
	projectDir: string | undefined,
	sessionId: string | undefined,
	plugin: HookSpawnOptions["plugin"],
	envFile?: string,
): NodeJS.ProcessEnv {
	// CLAUDE_CODE_CHILD_SESSION marks per-call children (hook and status line
	// commands), never long-lived stdio MCP servers, as Claude documents; COLUMNS
	// and LINES carry the terminal dimensions since the script's own width
	// detection cannot see the captured terminal.
	const env: NodeJS.ProcessEnv = { ...process.env, CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1" };
	if (projectDir) env.CLAUDE_PROJECT_DIR = projectDir;
	// Claude: "Claude Code sets this to its own process ID in the subprocesses it
	// spawns: Bash and PowerShell tool commands and hook commands." Set unconditionally,
	// since every hook child qualifies.
	env.CLAUDE_PID = String(process.pid);
	if (sessionId) env.CLAUDE_CODE_SESSION_ID = sessionId;
	if (envFile) {
		env.CLAUDE_ENV_FILE = envFile;
		env.NYCODE_ENV_FILE = envFile;
	}
	// Claude: "All three are exported as environment variables to hook processes and to
	// MCP and LSP server subprocesses", so a plugin script can read them rather than
	// depend on inline substitution. The data directory is "created on first reference",
	// and exporting the path is that reference: a script should not have to mkdir it.
	if (plugin) {
		env.CLAUDE_PLUGIN_ROOT = plugin.root;
		env.CLAUDE_PLUGIN_DATA = plugin.dataDir;
		ensureDir(plugin.dataDir);
	}
	if (process.stdout.columns) env.COLUMNS = String(process.stdout.columns);
	if (process.stdout.rows) env.LINES = String(process.stdout.rows);
	return env;
}

/** Um registro por execução no sink de diagnóstico do harness (ausente: não faz nada). Nunca lança. */
function reportHook(command: string, payload: unknown, t0: number, r: HookRunResult): void {
	try {
		const sink: unknown = Reflect.get(globalThis, Symbol.for("nycode:diag"));
		if (typeof sink !== "function") return;
		const ev = isRecord(payload) ? payload.hook_event_name : undefined;
		const evento = typeof ev === "string" && ev ? ev : "hook";
		const durMs = Math.round(Date.now() - t0);
		const timedOut = r.timedOut === true;
		const spawnFailed = r.spawnFailed === true;
		const estado = spawnFailed
			? "não iniciou"
			: timedOut
				? "timeout"
				: r.code === 0
					? "ok"
					: r.code === 2
						? "bloqueou (2)"
						: `saiu ${r.code}`;
		const curto = (command.trim().split(/\s+/)[0] ?? "").split(/[\\/]/).pop() || command.slice(0, 40);
		const quieto = r.code === 0 && !timedOut && !spawnFailed;
		sink({
			sev: quieto ? 9 : r.code === 2 && !timedOut ? 13 : 17,
			fonte: "hook",
			tipo: "hook",
			msg: `${evento} · ${curto} · ${estado} · ${durMs} ms`,
			detalhe: r.stderr ? r.stderr.slice(0, 2048) : undefined,
			quieto,
			dados: { evento, comando: command.slice(0, 200), code: r.code, durMs, timedOut, spawnFailed },
		});
	} catch {}
}

/** The shell path specifically; the statusline reuses it for its own command. With an
 * `args` array it becomes the exec path: `command` is spawned directly with those args.
 * `onChild` hands the caller a kill for the spawned tree, so a background hook that is
 * still running at session end can be reaped (Claude kills async hooks at teardown). */
export const runHookCommand: HookCommandRunner = (
	command,
	payload,
	timeoutMs,
	{ projectDir, args, onChild, shell, plugin, sessionId, maxFloodBytes, envFile } = {},
) =>
	new Promise((resolve0) => {
		const t0 = Date.now();
		const resolve = (r: HookRunResult): void => {
			reportHook(command, payload, t0, r);
			resolve0(r);
		};
		// /bin/sh by absolute path off Windows, so the shell can't be resolved through an
		// attacker-controlled PATH; on Windows the resolver follows Claude's documented Git
		// Bash lookup. `detached` makes the shell its own process group leader so the
		// timeout can kill the descendants too. CLAUDE_PROJECT_DIR is Claude's documented way for a hook to
		// reference project files regardless of the shell's cwd. CLAUDECODE=1 marks every
		// subprocess Claude spawns, so it is set on the child unconditionally.
		const env = hookEnv(projectDir, sessionId, plugin, envFile);
		// An exec-form hook (an `args` array) spawns the executable directly with those args
		// and no shell, so shell metacharacters in the args arrive literally; $ARGUMENTS in
		// each arg is replaced with the event JSON by a replacer function (so $$/$& in the
		// payload survive verbatim). Without args the command string goes to the platform's
		// shell, or to PowerShell when the hook says `shell: "powershell"`. Both share the
		// same detached process group, so killTree reaches the descendants either way.
		const target = Array.isArray(args)
			? { file: command, spawnArgs: args.map((arg) => substituteArguments(arg, payload)) }
			: shellInvocation(command, shell);
		if (!target) {
			// Marked like a spawn failure so a gated event fails closed rather than reading as an allow.
			resolve({
				code: 0,
				stdout: "",
				stderr: "no shell found: install Git for Windows or PowerShell",
				timedOut: false,
				spawnFailed: true,
			});
			return;
		}
		// On Windows `detached` means DETACHED_PROCESS, which gives a console child its own
		// window; windowsHide keeps every hook invisible (a no-op elsewhere).
		// node defers only a few spawn errors to the 'error' event; the rest (E2BIG from a
		// payload past the argv limit) throw here, inside the promise executor, which would
		// reject the runner and lose every sibling hook's verdict for the event.
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(target.file, target.spawnArgs, {
				stdio: ["pipe", "pipe", "pipe"],
				detached: true,
				windowsHide: true,
				env,
			});
		} catch (error) {
			resolve({ code: 0, stdout: "", stderr: errorMessage(error), timedOut: false, spawnFailed: true });
			return;
		}
		onChild?.(() => killTree(child));
		let stdout = "";
		let stderr = "";
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let totalBytesSeen = 0;
		let stdoutTruncated = false;
		let stderrTruncated = false;
		const floodLimit = maxFloodBytes ?? MAX_HOOK_FLOOD_BYTES;
		let settled = false;
		const finish = (result: HookRunResult): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const appendBounded = (
			current: string,
			currentBytes: number,
			chunk: string,
		): { next: string; bytes: number; truncated: boolean } => {
			const chunkBytes = Buffer.byteLength(chunk, "utf8");
			if (currentBytes >= MAX_HOOK_OUTPUT_BYTES) {
				return { next: current, bytes: currentBytes, truncated: true };
			}
			const remaining = MAX_HOOK_OUTPUT_BYTES - currentBytes;
			if (chunkBytes <= remaining) {
				return { next: current + chunk, bytes: currentBytes + chunkBytes, truncated: false };
			}
			const clipped = Buffer.from(chunk, "utf8").subarray(0, remaining).toString("utf8");
			return { next: current + clipped, bytes: MAX_HOOK_OUTPUT_BYTES, truncated: true };
		};
		const abortOnFlood = (): void => {
			killTree(child);
			child.stdout?.destroy();
			child.stderr?.destroy();
			const floodNotice = `Hook output exceeded flood limit (${floodLimit} bytes) and was terminated.`;
			finish({
				code: 1,
				stdout,
				stderr: stderr ? `${stderr}\n${floodNotice}` : floodNotice,
				timedOut: false,
				stdoutTruncated: true,
				stderrTruncated,
				flooded: true,
			});
		};
		// Resolve from the timer itself rather than waiting for `close`: `close` fires only
		// once every stdio pipe is closed, and a grandchild that inherited them can hold the
		// promise pending long past the timeout, stalling the tool call that awaits it.
		const timer = setTimeout(() => {
			killTree(child);
			finish({ code: TIMEOUT_EXIT_CODE, stdout, stderr, timedOut: true });
		}, timeoutMs);
		// Decode on the stream: concatenating Buffers as strings mangles a multi-byte
		// character split across chunks, and a mangled byte in a hook's deny decision makes
		// it unparseable, which reads as an allow.
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			if (settled) return;
			totalBytesSeen += Buffer.byteLength(chunk, "utf8");
			const updated = appendBounded(stdout, stdoutBytes, chunk);
			stdout = updated.next;
			stdoutBytes = updated.bytes;
			if (updated.truncated) stdoutTruncated = true;
			if (totalBytesSeen > floodLimit) abortOnFlood();
		});
		child.stderr?.on("data", (chunk: string) => {
			if (settled) return;
			totalBytesSeen += Buffer.byteLength(chunk, "utf8");
			const updated = appendBounded(stderr, stderrBytes, chunk);
			stderr = updated.next;
			stderrBytes = updated.bytes;
			if (updated.truncated) stderrTruncated = true;
			if (totalBytesSeen > floodLimit) abortOnFlood();
		});
		child.on("close", (code, signal) =>
			finish({
				// A child killed externally by signal has code === null; never report it as exit 0 (clean allow).
				code: code ?? (signal ? 1 : 0),
				stdout,
				stderr,
				timedOut: false,
				...(stdoutTruncated ? { stdoutTruncated: true } : {}),
				...(stderrTruncated ? { stderrTruncated: true } : {}),
			}),
		);
		// Marked rather than silently read as a clean run: under fd exhaustion a
		// deny-list guard that never spawned would otherwise pass as an allow.
		child.on("error", (error) =>
			finish({ code: 0, stdout, stderr: stderr || error.message, timedOut: false, spawnFailed: true }),
		);
		// A hook that exits without reading stdin (e.g. `exit 2`) closes the pipe first,
		// so ignore EPIPE on this write rather than crashing the host process.
		child.stdin?.on("error", () => {});
		child.stdin?.end(JSON.stringify(payload) ?? "");
	});

/** `$VAR` / `${VAR}` in header values, from allowlisted env vars only; a reference
 * to an unlisted variable becomes an empty string, as Claude documents. */
function interpolateHeaders(
	headers: Record<string, string> | undefined,
	allowed: string[] | undefined,
): Record<string, string> {
	const allowedSet = new Set(allowed ?? []);
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers ?? {})) {
		out[key] = value.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (_token, braced?: string, bare?: string) => {
			const name = braced ?? bare ?? "";
			return allowedSet.has(name) ? (process.env[name] ?? "") : "";
		});
	}
	return out;
}

type CappedBody = { kind: "ok"; text: string } | { kind: "too-large" };

/** Read a response body up to `maxBytes`, cancelling the stream as soon as the cap
 * is exceeded so a runaway or hostile hook endpoint cannot buffer unbounded memory. */
async function readCappedBody(response: Response, maxBytes: number): Promise<CappedBody> {
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		await response.body?.cancel().catch(() => {});
		return { kind: "too-large" };
	}
	const reader = response.body?.getReader();
	if (!reader) {
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.byteLength > maxBytes) return { kind: "too-large" };
		return { kind: "ok", text: new TextDecoder("utf-8").decode(bytes) };
	}
	const decoder = new TextDecoder("utf-8");
	let text = "";
	let read = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (read + value.byteLength > maxBytes) {
				await reader.cancel().catch(() => {});
				return { kind: "too-large" };
			}
			text += decoder.decode(value, { stream: true });
			read += value.byteLength;
		}
		text += decoder.decode();
		return { kind: "ok", text };
	} finally {
		reader.releaseLock();
	}
}

/**
 * Claude's `type: "http"` hook: the payload POSTs as JSON and only a 2xx response
 * with a valid JSON body renders a decision, read like command stdout. Non-2xx and
 * connection failures are non-blocking; timeout reports `timedOut` so gated events
 * fail closed. `allowedHttpHookUrls` gates the fetch itself.
 */
export async function runHttpHook(
	hook: { type?: string; command: string; url?: string; headers?: Record<string, string>; allowedEnvVars?: string[] },
	payload: unknown,
	timeoutMs: number,
	allowedUrls?: string[],
	globalAllowedEnvVars?: string[],
): Promise<HookRunResult> {
	const url = hook.url ?? hook.command;
	if (!httpUrlAllowed(url, allowedUrls))
		return {
			code: 1,
			stdout: "",
			stderr: `${url} does not match allowedHttpHookUrls; the hook was not called`,
			timedOut: false,
		};
	const globalSet = globalAllowedEnvVars === undefined ? undefined : new Set(globalAllowedEnvVars);
	const effectiveAllowedEnvVars =
		globalSet === undefined ? hook.allowedEnvVars : (hook.allowedEnvVars ?? []).filter((name) => globalSet.has(name));
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...interpolateHeaders(hook.headers, effectiveAllowedEnvVars),
			},
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			return { code: 1, stdout: "", stderr: `HTTP ${response.status} from ${url}`, timedOut: false };
		}
		const capped = await readCappedBody(response, MAX_HOOK_OUTPUT_BYTES);
		if (capped.kind === "too-large")
			return {
				code: 1,
				stdout: "",
				stderr: `HTTP response from ${url} exceeded ${MAX_HOOK_OUTPUT_BYTES} bytes`,
				timedOut: false,
				stdoutTruncated: true,
			};
		const body = capped.text;
		if (body.trim().length === 0) return { code: 0, stdout: "", stderr: "", timedOut: false };
		try {
			JSON.parse(body);
		} catch {
			return { code: 1, stdout: "", stderr: `non-JSON response from ${url}`, timedOut: false };
		}
		return { code: 0, stdout: body, stderr: "", timedOut: false };
	} catch (error) {
		// A timeout is the abort that AbortSignal.timeout raises. Mark it as one so a gated
		// event fails closed on it, exactly as a command hook that ran out of time does: the
		// hook never answered, whichever transport it used.
		const name = error instanceof Error ? error.name : "";
		return {
			code: 1,
			stdout: "",
			stderr: errorMessage(error),
			timedOut: name === "TimeoutError" || name === "AbortError",
		};
	}
}

/** System prompt turning a prompt hook into a structured decision, so its reply
 * flows through interpretHookResult exactly like a command hook's stdout. */
const PROMPT_HOOK_SYSTEM = [
	"You are a Claude Code hook evaluating whether an action should proceed.",
	"Respond with ONLY a JSON object and nothing else:",
	'{"hookSpecificOutput":{"permissionDecision":"allow"|"deny"|"ask","permissionDecisionReason":"<short reason>"}}',
	'Use "allow" to let the action proceed, "deny" to block it, "ask" to require the user to confirm.',
].join("\n");

/** Replace `$ARGUMENTS` with the event JSON via a replacer function so `$`-sequences stay literal. */
function substituteArguments(prompt: string | undefined, payload: unknown): string {
	const json = JSON.stringify(payload) ?? "";
	return (prompt ?? "").replaceAll("$ARGUMENTS", () => json);
}

/** Classify a model/agent failure: the deadline is authoritative via the signal (the
 * subagent runner rejects with a plain Error on abort, so an error-name check alone
 * fails open), so a fired signal is a timeout (PreToolUse fails closed); anything else
 * produced no verdict and is non-blocking. */
function abortAwareFailure(signal: AbortSignal, error: unknown): HookRunResult {
	const aborted =
		signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
	return { code: aborted ? TIMEOUT_EXIT_CODE : 1, stdout: "", stderr: errorMessage(error), timedOut: aborted };
}

export type HookUsageSink = (provider: string, model: string, usage: Usage) => void;

/** Maximum concurrent LLM-backed (`prompt` and `agent`) hooks in flight. */
export const MAX_LLM_HOOK_CONCURRENCY = 12;

export interface Semaphore {
	acquire(signal?: AbortSignal): Promise<() => void>;
	readonly active: number;
	readonly pending: number;
}

/** Abort-aware counting semaphore bounding concurrent async operations. */
export function createSemaphore(limit: number): Semaphore {
	const cap = Math.max(1, Math.floor(limit));
	let inFlight = 0;
	const queue: Array<{
		resolve: (release: () => void) => void;
		reject: (err: Error) => void;
		signal?: AbortSignal;
		onAbort?: () => void;
	}> = [];
	const release = (): void => {
		inFlight = Math.max(0, inFlight - 1);
		while (queue.length > 0 && inFlight < cap) {
			const next = queue.shift();
			if (!next) break;
			if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
			if (next.signal?.aborted) continue;
			inFlight++;
			let released = false;
			next.resolve(() => {
				if (released) return;
				released = true;
				release();
			});
		}
	};
	return {
		acquire(signal?: AbortSignal): Promise<() => void> {
			if (signal?.aborted) {
				const err = new Error("Aborted while waiting for LLM hook semaphore");
				err.name = "AbortError";
				return Promise.reject(err);
			}
			if (inFlight < cap) {
				inFlight++;
				let released = false;
				return Promise.resolve(() => {
					if (released) return;
					released = true;
					release();
				});
			}
			return new Promise<() => void>((resolve, reject) => {
				const entry: (typeof queue)[number] = { resolve, reject, ...(signal ? { signal } : {}) };
				if (signal) {
					entry.onAbort = () => {
						const idx = queue.indexOf(entry);
						if (idx >= 0) queue.splice(idx, 1);
						const err = new Error("Aborted while waiting for LLM hook semaphore");
						err.name = "AbortError";
						reject(err);
					};
					signal.addEventListener("abort", entry.onAbort, { once: true });
				}
				queue.push(entry);
			});
		},
		get active() {
			return inFlight;
		},
		get pending() {
			return queue.length;
		},
	};
}

export const llmHookSemaphore = createSemaphore(MAX_LLM_HOOK_CONCURRENCY);

export async function runPromptHook(
	hook: HookCommand,
	payload: unknown,
	model: Model<Api> | undefined,
	timeoutMs: number,
	registry?: CompletionRegistry,
	onUsage?: HookUsageSink,
): Promise<HookRunResult> {
	if (!model) return { code: 1, stdout: "", stderr: "no model available for prompt hook", timedOut: false };
	// A replacer function, so `$$`/`$&`/`` $` ``/`$'` inside the payload JSON are inserted
	// verbatim rather than read as replacement patterns (a Bash `echo $$` is a common trigger).
	// Claude: when $ARGUMENTS is not present, the input JSON is appended to the
	// prompt, so the model never evaluates blind.
	const template = hook.prompt ?? "";
	const withInput = template.includes("$ARGUMENTS") ? template : `${template}\n\n$ARGUMENTS`;
	const prompt = substituteArguments(withInput, payload);
	const signal = AbortSignal.timeout(timeoutMs);
	let release: (() => void) | undefined;
	try {
		release = await llmHookSemaphore.acquire(signal);
		const maxTokens = modelOutputLimit(model);
		const { text: answer, usage } = await completeText(model, prompt, {
			system: PROMPT_HOOK_SYSTEM,
			// Claude Code sets no output cap here: the model's own limit applies, so a long reason is never
			// cut off mid-JSON.
			...(maxTokens !== undefined ? { maxTokens } : {}),
			signal,
			...(registry !== undefined ? { registry } : {}),
		});
		if (usage) onUsage?.(model.provider, model.id, usage);
		return { code: 0, stdout: answer, stderr: "", timedOut: false };
	} catch (error) {
		return abortAwareFailure(signal, error);
	} finally {
		release?.();
	}
}

/** A dotted path into the hook's JSON input, or undefined when any step is missing. */
function lookupPath(payload: unknown, dotted: string): unknown {
	let current: unknown = payload;
	for (const key of dotted.split(".")) {
		if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) return undefined;
		current = Reflect.get(current, key);
	}
	return current;
}

/** Claude's ${path} substitution for mcp_tool input: string values may reference the
 * hook's JSON input, such as ${tool_input.file_path}. Arrays and nested objects are
 * walked; an unresolvable path stays literal; non-string looked-up values are
 * JSON-encoded into the string. */
/** A gate running at most `max` tasks at once; later ones wait in arrival order. */
export function createConcurrencyLimit(max: number): <T>(task: () => Promise<T>) => Promise<T> {
	const cap = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : 1;
	let running = 0;
	const waiting: Array<() => void> = [];
	return async (task) => {
		if (running >= cap) await new Promise<void>((resolve) => waiting.push(resolve));
		running++;
		try {
			return await task();
		} finally {
			running--;
			waiting.shift()?.();
		}
	};
}

/** Fill `${dotted.path}` references from the event payload; a value that is exactly one reference keeps its type. */
export function substituteInputPaths(value: unknown, payload: unknown): unknown {
	if (typeof value === "string") {
		const whole = /^\$\{([\w.]+)\}$/.exec(value);
		if (whole) {
			const found = lookupPath(payload, whole[1] ?? "");
			if (found !== undefined) return found;
		}
		return value.replace(/\$\{([\w.]+)\}/g, (matchText, dotted: string) => {
			const found = lookupPath(payload, dotted);
			if (found === undefined) return matchText;
			return typeof found === "string" ? found : JSON.stringify(found);
		});
	}
	if (Array.isArray(value)) return value.map((entry) => substituteInputPaths(entry, payload));
	if (value !== null && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [key, substituteInputPaths(entry, payload)]),
		);
	return value;
}

/**
 * Claude's `type: "mcp_tool"` hook: call a tool on an already-connected MCP server
 * and treat its text output like command stdout. Nycode reaches the server through the
 * mcp-call seam the mcp extension registers. Like http, a missing server or a tool
 * error is non-blocking, and the deadline reports `timedOut`, so a gated event fails
 * closed on it.
 */
export async function runMcpToolHook(hook: HookCommand, payload: unknown, timeoutMs: number): Promise<HookRunResult> {
	if (!hook.server || !hook.tool)
		return { code: 1, stdout: "", stderr: "mcp_tool hook needs server and tool", timedOut: false };
	// Claude: `input` is the arguments passed to the tool; without it the tool is
	// called with no arguments, never handed the whole event payload.
	const substituted = hook.input && typeof hook.input === "object" ? substituteInputPaths(hook.input, payload) : {};
	const input = isRecord(substituted) ? substituted : {};
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<HookRunResult>((resolve) => {
		// Marked as a timeout so a gated event fails closed on it, like a command hook.
		timer = setTimeout(
			() => resolve({ code: 1, stdout: "", stderr: `mcp_tool hook timed out after ${timeoutMs}ms`, timedOut: true }),
			timeoutMs,
		);
	});
	const call = callMcpTool(hook.server, hook.tool, input)
		.then(
			(result): HookRunResult => ({
				code: result.isError ? 1 : 0,
				stdout: result.text,
				stderr: "",
				timedOut: false,
			}),
		)
		.catch((error): HookRunResult => ({ code: 1, stdout: "", stderr: errorMessage(error), timedOut: false }));
	try {
		return await Promise.race([call, deadline]);
	} finally {
		// Left running, the deadline timer pins the event loop for the full timeout
		// after the call resolves, delaying exit in a one-shot headless run.
		clearTimeout(timer);
	}
}

/**
 * Claude's experimental `type: "agent"` hook: spawn a subagent (Read/Grep/Glob) to
 * verify a condition, then return its final text as a JSON decision, parsed by the
 * same interpreter as a command hook. Nycode reaches the subagent through the agent-run
 * seam the subagent extension registers. Like the prompt hook, only an abort at the
 * deadline fails closed; a missing runner or a crashed agent is non-blocking.
 */
export async function runAgentHook(
	hook: HookCommand,
	payload: unknown,
	timeoutMs: number,
	sessionModelId: string | undefined,
): Promise<HookRunResult> {
	const prompt = substituteArguments(hook.prompt, payload);
	const signal = AbortSignal.timeout(timeoutMs);
	let release: (() => void) | undefined;
	try {
		release = await llmHookSemaphore.acquire(signal);
		const model = hook.model ?? sessionModelId;
		const answer = await runAgent({
			prompt,
			...(model !== undefined ? { model } : {}),
			...(hook.systemPrompt !== undefined ? { systemPrompt: hook.systemPrompt } : {}),
			signal,
		});
		return { code: 0, stdout: answer, stderr: "", timedOut: false };
	} catch (error) {
		return abortAwareFailure(signal, error);
	} finally {
		release?.();
	}
}

/**
 * `type: "internal"`: run the core's in-process hook of that name. It reports like a command hook (exit code, stdout,
 * stderr); the deadline reports `timedOut`, so a gated event fails closed on it, and a throw is a failed hook (exit 1).
 */
export async function runInternalHook(hook: HookCommand, payload: unknown, timeoutMs: number): Promise<HookRunResult> {
	const run = internalHook(hook.name);
	if (!run)
		return { code: 1, stderr: `internal hook ${String(hook.name)} is not registered`, stdout: "", timedOut: false };
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<HookRunResult>((resolve) => {
		timer = setTimeout(
			() =>
				resolve({
					code: 1,
					stdout: "",
					stderr: `internal hook ${hook.name} timed out after ${timeoutMs}ms`,
					timedOut: true,
				}),
			timeoutMs,
		);
	});
	const call = run(isRecord(payload) ? payload : {})
		.then((result): HookRunResult => ({ ...result, timedOut: false }))
		.catch((error): HookRunResult => ({ code: 1, stdout: "", stderr: errorMessage(error), timedOut: false }));
	try {
		return await Promise.race([call, deadline]);
	} finally {
		clearTimeout(timer);
	}
}
