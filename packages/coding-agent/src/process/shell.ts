import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, join, posix, resolve, sep, win32 } from "node:path";
import { spawn, spawnSync } from "child_process";
import { getBinDir } from "../config.ts";

export interface ShellConfig {
	shell: string;
	args: string[];
	/** How the command reaches the shell: appended to `args` (default), written to stdin, or set in `SHELL_COMMAND_ENV_VAR`. */
	commandTransport?: "argv" | "stdin" | "env";
}

/** Environment variable that carries the command when `commandTransport` is `"env"`. */
export const SHELL_COMMAND_ENV_VAR = "NYCODE_BASH_COMMAND";

// Keep in sync with packages/durable/src/env/node.ts.
function isLegacyWslBashPath(path: string): boolean {
	const normalized = win32.normalize(path).toLowerCase();
	const systemRoot = process.env.SystemRoot;
	if (systemRoot) {
		if (!/^[a-z]:[\\/]/i.test(systemRoot)) return false;
		return ["System32", "Sysnative"].some(
			(directory) => normalized === win32.join(systemRoot, directory, "bash.exe").toLowerCase(),
		);
	}
	// Fall back to conventional launcher paths only when the Windows directory is unknown.
	return /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized);
}

// Keep in sync with packages/durable/src/env/node.ts.
// Bash builds for Windows (Git Bash, MSYS2, Cygwin) parse their command line with the Cygwin
// runtime, which silently cuts quoted arguments after about 8 KB and splits unquoted ones at
// newlines (#12340), so `bash -c <command>` can run only part of a command. The command goes in
// an environment variable instead, which arrives whole or not at all. The runner drops the
// variable before the command runs so child processes do not inherit it, and fails if it is
// missing, for callers that still append the command to `args`. The `unset` shares the
// command's first line, so `$LINENO` and error line numbers match `bash -c`; `--` keeps a
// command that starts with `-` from being read as an option of `eval`.
const WINDOWS_ENV_COMMAND_RUNNER = `: "\${${SHELL_COMMAND_ENV_VAR}?nycode: the command was not passed in ${SHELL_COMMAND_ENV_VAR}}"; eval -- "unset ${SHELL_COMMAND_ENV_VAR}; $${SHELL_COMMAND_ENV_VAR}"`;

function getBashShellConfig(shell: string): ShellConfig {
	if (isLegacyWslBashPath(shell)) return { shell, args: ["-s"], commandTransport: "stdin" };
	if (process.platform === "win32" && isWindowsBashPath(shell)) {
		return { shell, args: ["-c", WINDOWS_ENV_COMMAND_RUNNER], commandTransport: "env" };
	}
	return { shell, args: ["-c"] };
}

// Other custom shells keep argv. Launchers under WindowsApps (the `bash.exe` alias and its
// package directories) start WSL, which does not receive Windows environment variables.
function isWindowsBashPath(path: string): boolean {
	const segments = win32.normalize(path).toLowerCase().split("\\");
	const name = segments.pop();
	return (name === "bash.exe" || name === "bash") && !segments.includes("windowsapps");
}

// Matches harness-v2's pathExists (packages/durable/src/env/node.ts).
// On Unix this is identical to existsSync() (both are access(F_OK)), just
// spelled with try/catch. On Windows we explicitly avoid existsSync(): its
// extra stat check rejects runnable Store aliases (nodejs/node#36790).
function shellPathExists(path: string): boolean {
	try {
		accessSync(path, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

function canonicalPathForPlatform(targetPath: string, plat: NodeJS.Platform): string {
	if (plat === "win32") {
		return win32
			.resolve(targetPath)
			.replace(/[\\/]+$/, "")
			.toLowerCase();
	}
	try {
		return realpathSync(targetPath);
	} catch {
		return resolve(targetPath);
	}
}

function isPathInsideOrEqual(candidateDir: string, blockedRoot: string, plat: NodeJS.Platform): boolean {
	if (candidateDir === blockedRoot) return true;
	const separator = plat === "win32" ? "\\" : sep;
	const prefix = blockedRoot.endsWith(separator) ? blockedRoot : `${blockedRoot}${separator}`;
	return candidateDir.startsWith(prefix);
}

/**
 * Search `PATH` directly in Node without spawning `where`/`which`, skipping empty, relative,
 * or inside-`cwd` entries so an untrusted repository on `PATH` cannot hijack shell lookup.
 */
export function findExecutableOnPath(
	executable: string,
	options?: { env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform },
): string | null {
	const env = options?.env ?? process.env;
	const plat = options?.platform ?? process.platform;
	const cwd = options?.cwd ?? process.cwd();
	const pathMod = plat === "win32" ? win32 : posix;
	const pathDelimiter = plat === "win32" ? ";" : delimiter;
	const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const rawPath = env[pathKey];
	if (!rawPath) return null;

	const blockedCwd = canonicalPathForPlatform(cwd, plat);
	const rawEntries = rawPath.split(pathDelimiter);

	for (const rawEntry of rawEntries) {
		const trimmed = plat === "win32" ? rawEntry.trim().replace(/^"+|"+$/g, "") : rawEntry.trim();
		if (!trimmed || trimmed === "." || !pathMod.isAbsolute(trimmed)) {
			continue;
		}
		const canonicalDir = canonicalPathForPlatform(trimmed, plat);
		if (isPathInsideOrEqual(canonicalDir, blockedCwd, plat)) {
			continue;
		}

		if (plat === "win32") {
			const hasExt = pathMod.extname(executable).length > 0;
			const exts = hasExt
				? [""]
				: (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
						.split(";")
						.map((ext) => ext.trim())
						.filter(Boolean);
			for (const ext of exts) {
				const candidate = pathMod.join(trimmed, `${executable}${ext}`);
				if (!shellPathExists(candidate)) continue;
				try {
					if (statSync(candidate).isDirectory()) continue;
				} catch {
					// Keep Windows Store execution aliases whose stat reparse may fail while F_OK succeeds.
				}
				return candidate;
			}
			continue;
		}

		const candidate = join(trimmed, executable);
		try {
			accessSync(candidate, constants.X_OK);
			if (!statSync(candidate).isDirectory()) {
				return candidate;
			}
		} catch {
			// Ignore missing or non-executable candidates.
		}
	}

	return null;
}

// Keep in sync with packages/durable/src/env/node.ts.
// Git for Windows reports its POSIX shell as `<root>/usr/bin/sh.exe`.
const GIT_FOR_WINDOWS_SHELL_SUFFIX = win32.join("usr", "bin", "sh.exe");

/**
 * Find Git Bash of the Git for Windows installation whose git.exe is on PATH. Git itself reports
 * where it is installed (`git var GIT_SHELL_PATH`, Git 2.47+), so this works for any install
 * directory and any PATH layout (`cmd`, `bin`, `mingw64\bin`, `ucrt64\bin`, package-manager shims).
 * It returns `<root>\bin\bash.exe`, not the shell Git reports: that launcher sets up MSYSTEM and
 * PATH, without which `usr\bin\bash.exe` cannot find tools like `ls`.
 */
function findGitBashOfGitOnPath(): string | null {
	const git = findExecutableOnPath("git.exe");
	if (!git) return null;
	const result = spawnSync(git, ["var", "GIT_SHELL_PATH"], { encoding: "utf-8", timeout: 5000, windowsHide: true });
	if (result.status !== 0) return null;
	const gitShell = win32.normalize(result.stdout.trim());
	if (!gitShell.toLowerCase().endsWith(`\\${GIT_FOR_WINDOWS_SHELL_SUFFIX}`)) return null;
	const bash = win32.join(gitShell.slice(0, -GIT_FOR_WINDOWS_SHELL_SUFFIX.length), "bin", "bash.exe");
	return shellPathExists(bash) ? bash : null;
}

/**
 * Resolve shell configuration based on platform and an optional explicit shell path.
 * Resolution order:
 * 1. User-specified shellPath
 * 2. On Windows: Git Bash in known locations, then Git Bash of git on PATH, then bash on PATH
 * 3. On Unix: /bin/bash, then bash on PATH, then fallback to sh
 */
export function getShellConfig(customShellPath?: string): ShellConfig {
	// 1. Check user-specified shell path
	if (customShellPath) {
		if (shellPathExists(customShellPath)) {
			return getBashShellConfig(customShellPath);
		}
		throw new Error(`Custom shell path not found: ${customShellPath}`);
	}

	if (process.platform === "win32") {
		// 2. Try Git Bash in known locations
		const paths: string[] = [];
		const programFiles = process.env.ProgramFiles;
		if (programFiles) {
			paths.push(`${programFiles}\\Git\\bin\\bash.exe`);
		}
		const programFilesX86 = process.env["ProgramFiles(x86)"];
		if (programFilesX86) {
			paths.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
		}

		for (const path of paths) {
			if (shellPathExists(path)) {
				return getBashShellConfig(path);
			}
		}

		// 3. Git Bash installed elsewhere, found through git on PATH. This must precede the generic
		// bash.exe lookup, which usually finds the WSL launcher in System32 first.
		const gitBash = findGitBashOfGitOnPath();
		if (gitBash) {
			return getBashShellConfig(gitBash);
		}

		// 4. Fallback: search bash.exe on PATH (Cygwin, MSYS2, WSL, etc.)
		const bashOnPath = findExecutableOnPath("bash.exe");
		if (bashOnPath) {
			return getBashShellConfig(bashOnPath);
		}

		throw new Error(
			`No bash shell found. Options:\n` +
				`  1. Install Git for Windows: https://git-scm.com/download/win\n` +
				`  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n` +
				"  3. Set shellPath in settings.json\n\n" +
				`Searched Git Bash in:\n${paths.map((p) => `  ${p}`).join("\n")}\n` +
				"  the Git for Windows installation of git.exe on PATH",
		);
	}

	// Unix: try /bin/bash, then bash on PATH, then fallback to sh
	if (shellPathExists("/bin/bash")) {
		return getBashShellConfig("/bin/bash");
	}

	const bashOnPath = findExecutableOnPath("bash");
	if (bashOnPath) {
		return getBashShellConfig(bashOnPath);
	}

	return { shell: "sh", args: ["-c"] };
}

export const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] as const;

/** Resolve PowerShell on Windows, preferring PowerShell 7 when available. */
export function getPowerShellConfig(): ShellConfig {
	if (process.platform !== "win32") {
		throw new Error("The powershell tool is only available on Windows.");
	}

	let shell = findExecutableOnPath("pwsh.exe");
	// Installation directories may be on any drive and need not be on PATH.
	const programFiles = process.env.ProgramFiles;
	if (!shell && programFiles) {
		const pwsh7 = win32.join(programFiles, "PowerShell", "7", "pwsh.exe");
		if (shellPathExists(pwsh7)) shell = pwsh7;
	}

	shell ??= findExecutableOnPath("powershell.exe");
	const systemRoot = process.env.SystemRoot;
	if (!shell && systemRoot) {
		const windowsPowerShell = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		if (shellPathExists(windowsPowerShell)) shell = windowsPowerShell;
	}

	if (!shell) {
		throw new Error("No PowerShell executable found. Install PowerShell or add powershell.exe/pwsh.exe to PATH.");
	}

	return { shell, args: [...POWERSHELL_ARGS] };
}

export const NON_INTERACTIVE_ENV_DEFAULTS: Readonly<Record<string, string>> = {
	PAGER: "cat",
	GIT_PAGER: "cat",
};

export function getShellEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const binDir = getBinDir();
	const pathKey = Object.keys(baseEnv).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const currentPath = baseEnv[pathKey] ?? "";
	const pathEntries = currentPath.split(delimiter).filter(Boolean);
	const hasBinDir = pathEntries.includes(binDir);
	const updatedPath = hasBinDir ? currentPath : [binDir, currentPath].filter(Boolean).join(delimiter);

	const env = process.env.NYCODE_SHELL_ENV_FILTER === "1" ? withoutSecretEnv(baseEnv) : baseEnv;
	const merged: NodeJS.ProcessEnv = {
		...NON_INTERACTIVE_ENV_DEFAULTS,
		...env,
		[pathKey]: updatedPath,
	};
	if (baseEnv.PAGER === undefined) merged.PAGER = NON_INTERACTIVE_ENV_DEFAULTS.PAGER;
	if (baseEnv.GIT_PAGER === undefined) merged.GIT_PAGER = NON_INTERACTIVE_ENV_DEFAULTS.GIT_PAGER;
	return merged;
}

// Names that carry credentials (Codex's default shell_environment_policy excludes the same patterns).
// Not AUTH: SSH_AUTH_SOCK and XAUTHORITY are sockets and paths the shell needs.
const SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

/**
 * `env` without credential-looking variables (`*KEY*`, `*TOKEN*`, `*SECRET*`, ...), so commands the model runs cannot
 * read the provider keys Nycode itself uses. Opt-in through NYCODE_SHELL_ENV_FILTER=1: many workflows (gh, cloud
 * CLIs, scripts calling APIs) need those variables.
 */
export function withoutSecretEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_ENV_NAME.test(name)));
}

/**
 * Parse field 22 (`starttime` in clock ticks) from Linux `/proc/<pid>/stat` content.
 * `comm` is enclosed in `(...)` and may itself contain spaces or parentheses, so split after the last `)`.
 */
export function parseLinuxProcStatStartTime(statText: string): string | null {
	const closeParen = statText.lastIndexOf(")");
	if (closeParen === -1) return null;
	const fieldsAfterComm = statText
		.slice(closeParen + 1)
		.trim()
		.split(/\s+/);
	// Field 3 is state (index 0), so field 22 (`starttime`) is index 19.
	const startTime = fieldsAfterComm[19];
	return startTime && /^\d+$/.test(startTime) ? startTime : null;
}

export function readProcessStartMarker(pid: number): string | null {
	if (pid <= 0) return null;
	if (process.platform === "linux") {
		try {
			return parseLinuxProcStatStartTime(readFileSync(`/proc/${pid}/stat`, "utf-8"));
		} catch {
			return null;
		}
	}
	if (process.platform === "darwin") {
		try {
			const res = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
				encoding: "utf-8",
				timeout: 1000,
			});
			const marker = res.status === 0 ? res.stdout.trim() : "";
			return marker || null;
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * Detached child processes are tracked alongside their kernel start-time marker (`{ pid, started }`)
 * so shutdown cleanup never signals an unrelated process if the OS recycled `pid`.
 */
const trackedDetachedChildPids = new Map<number, string | null>();
let processStartReader: (pid: number) => string | null = readProcessStartMarker;

export function setProcessStartReaderForTests(reader?: (pid: number) => string | null): void {
	processStartReader = reader ?? readProcessStartMarker;
}

export function trackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.set(pid, processStartReader(pid));
}

export function untrackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.delete(pid);
}

function isSameTrackedProcess(pid: number, recordedStart: string | null): boolean {
	if (recordedStart === null) return true;
	const currentStart = processStartReader(pid);
	return currentStart === recordedStart;
}

/** Kill every tracked shell process tree whose start-time marker still matches. */
export function killTrackedDetachedChildren(): void {
	if (trackedDetachedChildPids.size === 0) return;
	const verifiedPids: number[] = [];
	for (const [pid, recordedStart] of trackedDetachedChildPids.entries()) {
		if (isSameTrackedProcess(pid, recordedStart)) {
			verifiedPids.push(pid);
		}
	}
	trackedDetachedChildPids.clear();
	if (verifiedPids.length === 0) return;

	if (process.platform === "win32") {
		// Callers exit right after this. Exiting kills the shell (libuv's job object), and taskkill /T
		// then no longer finds the shell's descendants, so wait for taskkill. windowsHide gives it its own
		// console, so a console close (SIGHUP) does not end it too.
		const pidArgs = verifiedPids.flatMap((pid) => ["/PID", String(pid)]);
		spawnSync(getTaskkillPath(), ["/F", "/T", ...pidArgs], {
			stdio: "ignore",
			timeout: 2000,
			windowsHide: true,
		});
	} else {
		for (const pid of verifiedPids) {
			killProcessTree(pid);
		}
	}
}

// Use the trusted System32 executable so cleanup does not depend on PATH.
function getTaskkillPath(): string {
	return join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

/** `kill(0)` and `kill(-0)` signal nycode's own process group, so only a real pid is ever signalled. */
function isSignalablePid(pid: number): boolean {
	return Number.isInteger(pid) && pid > 0;
}

/**
 * Kill a process and all its children (cross-platform)
 */
export function killProcessTree(pid: number): void {
	if (!isSignalablePid(pid)) return;
	if (process.platform === "win32") {
		try {
			const child = spawn(getTaskkillPath(), ["/F", "/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});
			// A failed spawn emits "error" asynchronously; consume it to avoid crashing Node.
			child.once("error", () => {});
		} catch {
			// Ignore errors if taskkill fails.
		}
	} else {
		if (process.platform === "darwin") {
			// macOS signals group members individually after releasing the group lock. A killed
			// child can wake its waiting shell before that shell is signalled, letting `a; b`
			// start b during cancellation (#11252). Stop the group first to reduce this race;
			// this is best-effort, not an atomic freeze. SIGKILL also kills stopped processes.
			// Linux holds tasklist_lock across group signalling; child exit notification needs
			// its write lock, so the shell is signalled before observing the killed child's exit.
			try {
				process.kill(-pid, "SIGSTOP");
			} catch {
				// A failed stop must not prevent the kill attempt or its single-process fallback.
			}
		}
		// Use SIGKILL on Unix/Linux/Mac
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			// Fallback to killing just the child if process group kill fails
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// Process already dead
			}
		}
	}
}

function isProcessGroupAlive(pid: number): boolean {
	try {
		process.kill(-pid, 0);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EPERM") return true;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Gracefully terminate a process tree: sends SIGTERM and waits up to `graceMs`
 * for the process group to exit cleanly (removing locks and flushing buffers),
 * then escalates to SIGKILL via `killProcessTree`. On Windows sends `taskkill /T`
 * before escalating to `taskkill /F /T`.
 */
export async function killProcessTreeGraceful(pid: number, graceMs = 2000): Promise<void> {
	if (!isSignalablePid(pid)) return;
	if (graceMs <= 0) {
		killProcessTree(pid);
		return;
	}
	if (process.platform === "win32") {
		try {
			const soft = spawn(getTaskkillPath(), ["/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});
			soft.once("error", () => {});
		} catch {
			// Fall through to forced kill.
		}
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, Math.min(graceMs, 500));
			timer.unref?.();
		});
		killProcessTree(pid);
		return;
	}

	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			// Already exited.
			return;
		}
	}

	const deadline = Date.now() + graceMs;
	const pollMs = 50;
	while (Date.now() < deadline) {
		if (!isProcessGroupAlive(pid)) return;
		const remaining = deadline - Date.now();
		if (remaining <= 0) break;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, Math.min(pollMs, remaining));
			timer.unref?.();
		});
	}

	if (isProcessGroupAlive(pid)) {
		killProcessTree(pid);
	}
}
