/**
 * Background shell execution: detached process group, output in a file under `~/.local/state/nycode-runs/<id>.log`,
 * incremental reader into the ring buffer, staged stop (SIGINT → SIGTERM → SIGKILL) and liveness polling of
 * detected processes. One process per run, no wrapper, so the shell can outlive nycode.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { readGlobalSettings } from "../../core/permissions/global-settings.ts";
import { getActiveSandboxRuntime } from "../../core/sandbox/runtime.ts";
import { NON_INTERACTIVE_SHELL_ENV } from "../../core/settings/settings-defaults.ts";
import { wrapSpawnWithMemoryLimit } from "../../process/cgroup-memory.ts";
import {
	getPowerShellConfig,
	getShellConfig,
	getShellEnv,
	killProcessTree,
	type ShellConfig,
} from "../../process/shell.ts";
import { cancelBackgroundRun } from "../subagent/fleet/background.ts";
import { MAX_LIVE, type RunRecord, type RunRegistry } from "./registry.ts";

export const TERM_AFTER_MS = 7500;
export const KILL_AFTER_MS = 2500;
export const DEFAULT_RUN_MAX_LOG_BYTES = 1024 * 1024 * 1024; // 1 GiB
const POLL_MS = 500;
const LIVENESS_EVERY = 4; // polls: 2 s
const MAX_READ = 1 << 20;

export const runsDir = (): string => process.env.NYCODE_RUNS_DIR ?? join(homedir(), ".local", "state", "nycode-runs");

/** Resolve max allowed log file size in bytes (`NYCODE_RUN_MAX_LOG_BYTES`; `"0"` disables). */
export function maxRunLogBytes(env: Record<string, string | undefined> = process.env): number {
	const raw = env.NYCODE_RUN_MAX_LOG_BYTES?.trim();
	if (raw === undefined || raw === "") return DEFAULT_RUN_MAX_LOG_BYTES;
	if (raw === "0") return 0;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_RUN_MAX_LOG_BYTES;
}

function flushDecoder(reg: RunRegistry, rec: RunRecord): void {
	if (!rec.decoder) return;
	const remainder = rec.decoder.end();
	if (remainder) reg.push(rec, remainder);
}

/** Reads what the log grew by since the last call (bounded per call) into the ring buffer. */
export function readNew(reg: RunRegistry, rec: RunRecord): void {
	if (!rec.logPath) return;
	let fd: number | undefined;
	try {
		const size = statSync(rec.logPath).size;
		let offset = rec.offset ?? 0;
		if (size < offset) offset = 0; // truncated by the process: start over
		if (size > offset) {
			fd = openSync(rec.logPath, "r");
			const buf = Buffer.alloc(Math.min(size - offset, MAX_READ));
			const n = readSync(fd, buf, 0, buf.length, offset);
			rec.offset = offset + n;
			rec.decoder ??= new StringDecoder("utf8");
			reg.push(rec, rec.decoder.write(buf.subarray(0, n)));
		}
		const cap = maxRunLogBytes();
		if (cap > 0 && size > cap && rec.state === "running" && !rec.stopRequested) {
			rec.stopReason = `log size (${size} bytes) exceeded NYCODE_RUN_MAX_LOG_BYTES (${cap} bytes)`;
			reg.push(rec, `\n[nycode] ${rec.stopReason}; stopping process.\n`);
			stopRun(reg, rec);
		}
	} catch {
		// file not there (yet) or unreadable: no output, no error
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** kill -0, treating a zombie as gone. */
export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (e) {
		return typeof e === "object" && e !== null && "code" in e && e.code === "EPERM";
	}
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		const rparen = stat.lastIndexOf(")");
		if (rparen < 0) return true;
		return stat.slice(rparen + 2, rparen + 3) !== "Z";
	} catch {
		return true;
	}
}

/** pid plus every descendant (via /proc ppid links). */
export function tree(pid: number): number[] {
	const kids = new Map<number, number[]>();
	try {
		for (const name of readdirSync("/proc")) {
			if (!/^\d+$/.test(name)) continue;
			try {
				const stat = readFileSync(`/proc/${name}/stat`, "utf8");
				const rparen = stat.lastIndexOf(")");
				if (rparen < 0) continue;
				const ppid = Number(stat.slice(rparen + 2).split(" ")[1]);
				if (!Number.isInteger(ppid)) continue;
				const list = kids.get(ppid);
				if (list) list.push(Number(name));
				else kids.set(ppid, [Number(name)]);
			} catch {
				// gone while scanning
			}
		}
	} catch {
		return [pid];
	}
	const out = [pid];
	const seen = new Set<number>([pid]);
	for (let i = 0; i < out.length && out.length < 4096; i++) {
		const current = out[i];
		if (current === undefined) break;
		for (const child of kids.get(current) ?? []) {
			if (!seen.has(child)) {
				seen.add(child);
				out.push(child);
				if (out.length >= 4096) break;
			}
		}
	}
	return out;
}

/** Descendants of `pid` (inclusive) parsed from `ps -A -o pid=,ppid=` output; macOS has no /proc for tree(). */
export function treeFromPsOutput(pid: number, psOutput: string): number[] {
	const kids = new Map<number, number[]>();
	for (const line of psOutput.split("\n")) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 2) continue;
		const child = Number(parts[0]);
		const parent = Number(parts[1]);
		if (!Number.isInteger(child) || !Number.isInteger(parent)) continue;
		const list = kids.get(parent);
		if (list) list.push(child);
		else kids.set(parent, [child]);
	}
	const out = [pid];
	const seen = new Set<number>([pid]);
	for (let i = 0; i < out.length && out.length < 4096; i++) {
		const current = out[i];
		if (current === undefined) break;
		for (const child of kids.get(current) ?? []) {
			if (!seen.has(child)) {
				seen.add(child);
				out.push(child);
				if (out.length >= 4096) break;
			}
		}
	}
	return out;
}

/** tree() reads /proc, which does not exist on macOS; scan descendants with ps instead. */
function scanDarwinTree(pid: number): Promise<number[]> {
	return new Promise((resolve) => {
		execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: 2000 }, (error, stdout) => {
			resolve(error ? [pid] : treeFromPsOutput(pid, stdout));
		});
	});
}

/** `known`: descendants seen at stop time; they are signalled again even after their parent died and orphaned them. */
function signal(rec: RunRecord, sig: NodeJS.Signals, known: Set<number> = new Set()): void {
	const send = (pid: number, target = pid): void => {
		try {
			process.kill(target, sig);
		} catch {
			// already gone
		}
	};
	if (process.platform === "win32") {
		// process.kill of a process group throws on Windows, and every signal there is TerminateProcess:
		// killing the root with it at the SIGINT stage would leave taskkill /F /T (by absolute path, in
		// killProcessTree) unable to walk the tree from a dead root, so every stage kills the tree instead.
		const pids = rec.pgid && !rec.detected ? [rec.pgid] : rec.pid ? [...new Set([...known, ...tree(rec.pid)])] : [];
		for (const pid of pids) killProcessTree(pid);
		return;
	}
	if (rec.pgid && !rec.detected) {
		send(rec.pgid, -rec.pgid);
		return;
	}
	if (rec.pid) for (const p of new Set([...known, ...tree(rec.pid)])) send(p);
}

export interface StopTimings {
	termMs?: number;
	killMs?: number;
}

/** Staged stop; every timer is unref'd and dies with the run. Subagents go through cancelBackgroundRun. */
export function stopRun(reg: RunRegistry, rec: RunRecord, timings: StopTimings = {}): "stopping" | "not-running" {
	if (rec.kind === "agent") return cancelBackgroundRun(rec.id) === "cancelled" ? "stopping" : "not-running";
	if (rec.state !== "running") return "not-running";
	if (rec.stopRequested) {
		signal(rec, "SIGINT");
		return "stopping";
	}
	rec.stopRequested = true;
	const known = new Set<number>();
	if (rec.detected && rec.pid) for (const p of tree(rec.pid)) known.add(p);
	if (rec.detected && rec.pid && process.platform === "darwin") {
		// tree() is empty off Linux: collect the descendants with ps before the staged timers fire.
		void scanDarwinTree(rec.pid).then((pids) => {
			for (const p of pids) known.add(p);
		});
	}
	signal(rec, "SIGINT", known);
	const timers: Array<ReturnType<typeof setTimeout>> = [];
	const stage = (ms: number, sig: NodeJS.Signals): void => {
		const t = setTimeout(() => {
			if (rec.state === "running" || [...known].some(alive)) signal(rec, sig, known);
		}, ms);
		t.unref?.();
		timers.push(t);
	};
	const term = timings.termMs ?? TERM_AFTER_MS;
	stage(term, "SIGTERM");
	stage(term + (timings.killMs ?? KILL_AFTER_MS), "SIGKILL");
	const off = reg.onFinish((r) => {
		// A detected root may die first and orphan its children: the staged timers keep going for them.
		if (r !== rec || (rec.detected && [...known].some(alive))) return;
		for (const t of timers) clearTimeout(t);
		off();
	});
	reg.emit();
	return "stopping";
}

const pollers = new Map<RunRegistry, { timer: ReturnType<typeof setInterval>; ticks: number }>();

/** One poll of every live shell: new log bytes, and the liveness of detected pids every 2 s. Exported for tests. */
export function pollOnce(reg: RunRegistry, checkLiveness: boolean): void {
	for (const rec of reg.liveShells()) {
		readNew(reg, rec);
		if (checkLiveness && rec.detected && rec.pid && !alive(rec.pid)) {
			readNew(reg, rec);
			flushDecoder(reg, rec);
			reg.finish(rec, {});
		}
	}
}

/** Starts the poll timer for `reg` while a shell is live (unref'd); it stops itself when none is. */
export function ensurePolling(reg: RunRegistry): void {
	if (pollers.has(reg)) return;
	const state = {
		ticks: 0,
		timer: setInterval(() => {
			state.ticks += 1;
			pollOnce(reg, state.ticks % LIVENESS_EVERY === 0);
			if (reg.liveShells().length === 0) {
				clearInterval(state.timer);
				pollers.delete(reg);
			}
		}, POLL_MS),
	};
	state.timer.unref?.();
	pollers.set(reg, state);
}

export interface StartOptions {
	command: string;
	cwd: string;
	name?: string;
	awaited?: boolean;
	shellPath?: string;
	shell?: "bash" | "powershell";
}

const label = (command: string): string => command.replace(/\s+/g, " ").trim().slice(0, 80);

function resolveStartShellConfig(opts: StartOptions): ShellConfig {
	if (opts.shell === "powershell") return getPowerShellConfig();
	return getShellConfig(opts.shellPath ?? readGlobalSettings().shellPath);
}

/** Starts a command via the configured shell detached in a new process group, stdout+stderr to the log. Throws on a bad cwd, bad shellPath, or at the live limit. */
export function startShell(reg: RunRegistry, opts: StartOptions): RunRecord {
	if (!existsSync(opts.cwd)) throw new Error(`cwd não existe: ${opts.cwd}`);
	const shellConfig = resolveStartShellConfig(opts);
	const commandFromStdin = shellConfig.commandTransport === "stdin";
	const base = {
		name: opts.name || label(opts.command),
		command: opts.command,
		cwd: opts.cwd,
		awaited: opts.awaited ?? false,
		repeatable: true,
	};
	if (reg.liveShells().length >= MAX_LIVE) return reg.add(base);
	const dir = runsDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const id = reg.newId();
	const logPath = join(dir, `${id}.log`);
	const fd = openSync(logPath, "a", 0o600);
	let rec: RunRecord | undefined;
	let fdClosed = false;
	const closeFdOnce = (): void => {
		if (fdClosed) return;
		fdClosed = true;
		closeSync(fd);
	};
	try {
		rec = reg.add({ ...base, id, logPath });
		const entry = rec;
		const attachChild = (child: ReturnType<typeof spawn>): void => {
			if (child.pid !== undefined) {
				entry.pid = child.pid;
				entry.pgid = child.pid;
			}
			child.on("error", (err) => {
				reg.push(entry, `${err.message}\n`);
				flushDecoder(reg, entry);
				reg.finish(entry, { exitCode: 127 });
			});
			child.on("exit", (code, sig) => {
				readNew(reg, entry);
				flushDecoder(reg, entry);
				reg.finish(entry, {
					...(code !== null ? { exitCode: code } : {}),
					...(sig !== null ? { signal: sig } : {}),
				});
			});
			child.unref();
			closeFdOnce();
		};
		const env: NodeJS.ProcessEnv = { ...getShellEnv(), ...NON_INTERACTIVE_SHELL_ENV };
		const sandbox = getActiveSandboxRuntime();
		if (sandbox?.getStatus().enabled) {
			void sandbox
				.prepareCommandSpawn(opts.command, opts.cwd, env)
				.then((prepared) => {
					// If the run was stopped while sandbox preparation was in flight, never spawn a detached orphan.
					if (entry.stopRequested || entry.state !== "running") {
						closeFdOnce();
						reg.finish(entry, {});
						return;
					}
					if (prepared.sandboxed) {
						const child = spawn(prepared.file, prepared.args, {
							cwd: prepared.cwd,
							detached: process.platform !== "win32",
							env: prepared.env,
							stdio: ["ignore", fd, fd],
							windowsHide: true,
						});
						attachChild(child);
					} else {
						const rawArgs = commandFromStdin ? shellConfig.args : [...shellConfig.args, opts.command];
						const wrapped = wrapSpawnWithMemoryLimit(shellConfig.shell, rawArgs, prepared.env, {
							commandText: opts.command,
						});
						const child = spawn(wrapped.command, wrapped.args, {
							cwd: opts.cwd,
							detached: process.platform !== "win32",
							env: prepared.env,
							stdio: [commandFromStdin ? "pipe" : "ignore", fd, fd],
							windowsHide: true,
						});
						if (commandFromStdin) {
							child.stdin?.on("error", () => {});
							child.stdin?.end(`${opts.command}\n`);
						}
						attachChild(child);
					}
				})
				.catch((err: unknown) => {
					closeFdOnce();
					reg.push(entry, `${err instanceof Error ? err.message : String(err)}\n`);
					reg.finish(entry, { exitCode: 127 });
				});
			ensurePolling(reg);
			return entry;
		}
		const rawArgs = commandFromStdin ? shellConfig.args : [...shellConfig.args, opts.command];
		const wrapped = wrapSpawnWithMemoryLimit(shellConfig.shell, rawArgs, env, { commandText: opts.command });
		const child = spawn(wrapped.command, wrapped.args, {
			cwd: opts.cwd,
			detached: process.platform !== "win32",
			env,
			stdio: [commandFromStdin ? "pipe" : "ignore", fd, fd],
			windowsHide: true,
		});
		if (commandFromStdin) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(`${opts.command}\n`);
		}
		attachChild(child);
	} catch (e) {
		if (rec) reg.finish(rec, { exitCode: 127 });
		closeFdOnce();
		throw e;
	}
	ensurePolling(reg);
	return rec;
}

export interface AdoptProcessMeta {
	command: string;
	cwd: string;
	name?: string;
	awaited?: boolean;
	logPath?: string;
	existingOutput?: string;
	pgid?: number;
}

/**
 * Adopts an already-running child process (e.g. a foreground command promoted to background)
 * into `RunRegistry`, persisting subsequent output to a log file under `NYCODE_RUN_MAX_LOG_BYTES`.
 */
export function adoptRunningProcess(reg: RunRegistry, child: ChildProcess, meta: AdoptProcessMeta): RunRecord {
	const dir = runsDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const pgid = meta.pgid ?? child.pid;
	const rec = reg.add({
		name: meta.name || label(meta.command),
		command: meta.command,
		cwd: meta.cwd,
		...(child.pid !== undefined ? { pid: child.pid } : {}),
		...(pgid !== undefined ? { pgid } : {}),
		awaited: meta.awaited ?? false,
		repeatable: false,
	});
	const logPath = meta.logPath ?? join(dir, `${rec.id}.log`);
	rec.logPath = logPath;
	let writtenBytes = 0;
	try {
		writtenBytes = statSync(logPath).size;
	} catch {
		writtenBytes = 0;
	}
	rec.offset = writtenBytes;

	const writeChunk = (chunk: Buffer | string): void => {
		const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
		if (buf.byteLength === 0) return;
		try {
			appendFileSync(logPath, buf, { mode: 0o600 });
			writtenBytes += buf.byteLength;
			rec.offset = writtenBytes;
		} catch {
			// A failed log write loses output for the log only; the process keeps running.
		}
		rec.decoder ??= new StringDecoder("utf8");
		reg.push(rec, rec.decoder.write(buf));
		const cap = maxRunLogBytes();
		if (cap > 0 && writtenBytes > cap && rec.state === "running" && !rec.stopRequested) {
			rec.stopReason = `log size (${writtenBytes} bytes) exceeded NYCODE_RUN_MAX_LOG_BYTES (${cap} bytes)`;
			reg.push(rec, `\n[nycode] ${rec.stopReason}; stopping process.\n`);
			stopRun(reg, rec);
		}
	};

	const finishAdopted = (code: number | null, sig: NodeJS.Signals | null): void => {
		readNew(reg, rec);
		flushDecoder(reg, rec);
		reg.finish(rec, {
			...(code !== null ? { exitCode: code } : {}),
			...(sig !== null ? { signal: sig } : {}),
		});
	};

	if (meta.existingOutput) writeChunk(meta.existingOutput);
	child.stdout?.on("data", writeChunk);
	child.stderr?.on("data", writeChunk);
	child.on("error", (err) => {
		reg.push(rec, `${err.message}\n`);
		flushDecoder(reg, rec);
		reg.finish(rec, { exitCode: 127 });
	});
	child.on("exit", finishAdopted);
	child.unref?.();
	if (child.exitCode !== null || child.signalCode !== null) {
		finishAdopted(child.exitCode, child.signalCode);
	} else {
		ensurePolling(reg);
	}
	return rec;
}

/** Registers a process found in a bash command (not our child: no group of its own, exit unknown). */
export function registerDetected(
	reg: RunRegistry,
	d: { pid: number; command: string; cwd: string; logPath?: string; repeatable: boolean },
): RunRecord {
	const rec = reg.add({
		name: label(d.command),
		command: d.command,
		cwd: d.cwd,
		pid: d.pid,
		detected: true,
		repeatable: d.repeatable,
	});
	if (d.logPath) rec.logPath = d.logPath;
	readNew(reg, rec);
	ensurePolling(reg);
	return rec;
}
