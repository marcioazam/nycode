/**
 * Defensive local file I/O guards for file tools, CLI @file arguments, and context imports:
 * - Blocks dangerous device/proc paths and sensitive credential files (including via symlinks).
 * - Guards POSIX named pipes (FIFOs) with a bounded 20s timeout in an isolated child process
 *   so writerless pipes never deadlock the event loop or libuv threadpool.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir } from "../config.ts";

/** Default wall-clock timeout for reading a POSIX named pipe (FIFO). */
export const FIFO_READ_TIMEOUT_MS = 20_000;

const DEFAULT_FIFO_MAX_BYTES = 10 * 1024 * 1024;
const WINDOWS_DEVICE_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const SENSITIVE_PROC_READ_RE =
	/^\/proc\/(?:kcore|kmsg|[^/]+\/(?:environ|mem|pagemap|fd(?:\/.*)?|task\/[^/]+\/(?:environ|mem|pagemap|fd(?:\/.*)?)))$/;

const FIFO_READER_SCRIPT =
	'const fs=require("node:fs");const s=fs.createReadStream(process.argv[1]);s.on("error",(e)=>{process.stderr.write(e.message);process.exit(1);});s.pipe(process.stdout);';

function normalizePosix(p: string): string {
	return p.replace(/\\/g, "/");
}

/**
 * Resolve symlinks for `targetPath`, or for its nearest existing ancestor when the leaf does not exist yet.
 */
export function resolveNearestRealPath(targetPath: string): string {
	const resolved = path.resolve(targetPath);
	const tail: string[] = [];
	let current = resolved;
	while (true) {
		try {
			const realBase = fs.realpathSync(current);
			return tail.length === 0 ? realBase : path.join(realBase, ...tail.reverse());
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return resolved;
			tail.push(path.basename(current));
			current = parent;
		}
	}
}

/** Whether `targetPath` targets a blocked device or `/proc` path for the requested mode. */
export function isBlockedDeviceOrProcPath(targetPath: string, mode: "read" | "write"): boolean {
	if (/^\\\\[.?]\\/.test(targetPath)) return true;
	const norm = normalizePosix(targetPath);
	if (norm.startsWith("//./") || norm.startsWith("//?/")) return true;
	if (process.platform === "win32" && WINDOWS_DEVICE_NAME_RE.test(path.basename(targetPath))) {
		return true;
	}
	if (norm === "/dev" || norm.startsWith("/dev/")) return true;
	if (mode === "write") {
		if (norm === "/proc" || norm.startsWith("/proc/")) return true;
		return false;
	}
	return SENSITIVE_PROC_READ_RE.test(norm);
}

/** Windows and macOS volumes are case-insensitive by default: `~/.SSH/ID_RSA` is `~/.ssh/id_rsa` there. */
function foldCase(value: string): string {
	return process.platform === "win32" || process.platform === "darwin" ? value.toLowerCase() : value;
}

function matchesAnyBase(candidate: string, bases: readonly string[], relSubpath: string): boolean {
	return bases.some((base) => foldCase(candidate) === foldCase(path.join(base, relSubpath)));
}

/** Whether `targetPath` points to a known sensitive credential file (auth tokens, cloud creds, SSH private keys). */
export function isCredentialFilePath(
	targetPath: string,
	homeDir: string = os.homedir(),
	agentDir: string = getAgentDir(),
): boolean {
	const candidates = [path.resolve(targetPath), resolveNearestRealPath(targetPath)];
	const agentBases = [...new Set([path.resolve(agentDir), resolveNearestRealPath(agentDir)])];
	const homeBases = [...new Set([path.resolve(homeDir), resolveNearestRealPath(homeDir)])];

	for (const candidate of candidates) {
		const base = foldCase(path.basename(candidate));
		if (base === ".credentials.json") return true;
		if (matchesAnyBase(candidate, agentBases, "auth.json")) return true;
		if (matchesAnyBase(candidate, agentBases, "mcp-auth.json")) return true;
		if (matchesAnyBase(candidate, homeBases, path.join(".aws", "credentials"))) return true;
		if (matchesAnyBase(candidate, homeBases, path.join(".config", "gcloud", "application_default_credentials.json")))
			return true;
		if (matchesAnyBase(candidate, homeBases, path.join(".kube", "config"))) return true;

		for (const homeBase of homeBases) {
			const sshDir = path.join(homeBase, ".ssh");
			if (
				foldCase(path.dirname(candidate)) === foldCase(sshDir) &&
				base.startsWith("id_") &&
				!base.endsWith(".pub")
			) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Throw if `targetPath` is unsafe for a local file tool (`read`, `write`, `edit`, `@file`, `@import`):
 * rejects blocked `/dev`/`/proc` paths, sensitive credential files, device/socket nodes, and FIFOs on write.
 */
export function assertSafeLocalFilePath(targetPath: string, mode: "read" | "write"): void {
	const abs = path.resolve(targetPath);
	const real = resolveNearestRealPath(abs);

	if (isBlockedDeviceOrProcPath(abs, mode) || isBlockedDeviceOrProcPath(real, mode)) {
		throw new Error(`Refusing to ${mode} device or process path: ${targetPath}`);
	}
	if (isCredentialFilePath(abs) || isCredentialFilePath(real)) {
		throw new Error(`Refusing to ${mode} sensitive credential file: ${targetPath}`);
	}

	let stats: fs.Stats | undefined;
	try {
		stats = fs.statSync(abs);
	} catch {
		return;
	}
	if (stats.isCharacterDevice() || stats.isBlockDevice() || stats.isSocket()) {
		throw new Error(`Refusing to ${mode} special file (device or socket): ${targetPath}`);
	}
	if (mode === "write" && stats.isFIFO()) {
		throw new Error(`Refusing to write to named pipe (FIFO): ${targetPath}`);
	}
}

/** Whether `filePath` exists and resolves to a POSIX named pipe (FIFO). */
export async function isFifoPath(filePath: string): Promise<boolean> {
	try {
		return (await fsPromises.stat(filePath)).isFIFO();
	} catch {
		return false;
	}
}

function formatTimeoutDuration(ms: number): string {
	return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}

export interface ReadFileWithFifoGuardOptions {
	signal?: AbortSignal;
	fifoTimeoutMs?: number;
	maxBytes?: number;
}

/**
 * Read a local file safely: validates path safety first, reads regular files directly,
 * and reads POSIX FIFOs with a bounded timeout in a killable child process.
 */
export async function readFileWithFifoGuard(filePath: string, options?: ReadFileWithFifoGuardOptions): Promise<Buffer> {
	assertSafeLocalFilePath(filePath, "read");
	if (options?.signal?.aborted) {
		throw new Error("Operation aborted");
	}
	const stats = await fsPromises.stat(filePath);
	if (!stats.isFIFO()) {
		return fsPromises.readFile(filePath, { signal: options?.signal });
	}

	const timeoutMs = options?.fifoTimeoutMs ?? FIFO_READ_TIMEOUT_MS;
	const maxBytes = options?.maxBytes ?? DEFAULT_FIFO_MAX_BYTES;
	const signal = options?.signal;

	return new Promise<Buffer>((resolve, reject) => {
		// Absolute, so a FIFO named `--inspect` is never read by node as one of its own options.
		const child = spawn(process.execPath, ["-e", FIFO_READER_SCRIPT, path.resolve(filePath)], {
			stdio: ["ignore", "pipe", "pipe"],
		});

		const chunks: Buffer[] = [];
		let totalBytes = 0;
		let stderr = "";
		let settled = false;

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		};

		const fail = (error: Error, killChild: boolean) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (killChild) {
				child.stdout?.destroy();
				child.stderr?.destroy();
				child.kill("SIGKILL");
			}
			reject(error);
		};

		const onAbort = () => {
			fail(new Error("Operation aborted"), true);
		};

		const timer = setTimeout(() => {
			fail(
				new Error(`Timed out after ${formatTimeoutDuration(timeoutMs)} reading named pipe (FIFO): ${filePath}`),
				true,
			);
		}, timeoutMs);

		if (signal) {
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener("abort", onAbort, { once: true });
		}

		child.stdout?.on("data", (chunk: Buffer) => {
			totalBytes += chunk.length;
			if (totalBytes > maxBytes) {
				fail(new Error(`Named pipe (FIFO) exceeded maximum size of ${maxBytes} bytes: ${filePath}`), true);
				return;
			}
			chunks.push(chunk);
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf-8");
		});

		child.once("error", (err) => {
			fail(err, false);
		});

		child.once("close", (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (code === 0) {
				resolve(Buffer.concat(chunks));
			} else {
				reject(new Error(stderr.trim() || `Failed to read named pipe (FIFO): ${filePath}`));
			}
		});
	});
}
