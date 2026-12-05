import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "../../config.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import type { BgSessionStatus } from "./protocol.ts";

export interface BgSessionWorktree {
	dir: string;
	branch: string;
	repoRoot: string;
	baseSha?: string;
}

export interface BgSessionMeta {
	id: string;
	name?: string;
	sessionId: string;
	sessionFile: string;
	pid: number;
	version: string;
	cwd: string;
	worktree?: BgSessionWorktree;
	socketPath: string;
	logPath: string;
	startedAt: number;
	status: BgSessionStatus;
}

export interface BgSessionLock {
	pid: number;
	bgId: string;
	socketPath: string;
	sessionFile: string;
	acquiredAt: number;
}

export type AcquireLockResult = { kind: "acquired"; lockPath: string } | { kind: "locked"; owner: BgSessionLock };

export function bgSessionsRoot(agentDir: string = getAgentDir()): string {
	return path.join(agentDir, "bg-sessions");
}

function validateSessionId(id: string): string {
	const trimmed = id.trim();
	if (!trimmed || !/^[A-Za-z0-9._-]+$/.test(trimmed) || trimmed === "." || trimmed === "..") {
		throw new Error(`Invalid background session id: "${id}"`);
	}
	return trimmed;
}

/**
 * Ensures `dirPath` exists as a private (`0o700`), non-symlink directory owned by the current user.
 * Fails closed if a pre-planted symlink, non-directory, wrong owner, or loose permissions exist.
 */
export function ensurePrivateBgDir(dirPath: string): void {
	const existing = fs.lstatSync(dirPath, { throwIfNoEntry: false });
	if (existing) {
		if (existing.isSymbolicLink() || !existing.isDirectory()) {
			throw new Error(`Security violation: "${dirPath}" must be a real directory, not a symlink`);
		}
		if (process.platform !== "win32") {
			const uid = process.getuid?.();
			if (uid !== undefined && existing.uid !== uid) {
				throw new Error(`Security violation: "${dirPath}" is not owned by uid ${uid}`);
			}
			if ((existing.mode & 0o077) !== 0) {
				throw new Error(
					`Security violation: "${dirPath}" has overly broad permissions (${(existing.mode & 0o777).toString(8)})`,
				);
			}
		}
		return;
	}
	fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
	if (process.platform !== "win32") {
		fs.chmodSync(dirPath, 0o700);
	}
	const created = fs.lstatSync(dirPath);
	if (created.isSymbolicLink() || !created.isDirectory()) {
		throw new Error(`Security violation: "${dirPath}" became a symlink during creation`);
	}
}

export interface BgSessionPaths {
	dir: string;
	metaPath: string;
	logPath: string;
	socketPath: string;
	tokenPath: string;
}

export function bgSessionPaths(agentDir: string, id: string): BgSessionPaths {
	const safeId = validateSessionId(id);
	const root = bgSessionsRoot(agentDir);
	const dir = path.join(root, safeId);
	return {
		dir,
		metaPath: path.join(dir, "meta.json"),
		logPath: path.join(dir, "terminal.log"),
		socketPath: path.join(dir, "control.sock"),
		tokenPath: path.join(dir, "token"),
	};
}

/** Creates `<agentDir>/bg-sessions/<id>/` (`0o700`) with `0o600` auth token and empty log file. */
export function initBgSessionDir(agentDir: string, id: string): { paths: BgSessionPaths; token: string } {
	ensurePrivateBgDir(bgSessionsRoot(agentDir));
	const paths = bgSessionPaths(agentDir, id);
	ensurePrivateBgDir(paths.dir);

	let token: string;
	const tokenStat = fs.lstatSync(paths.tokenPath, { throwIfNoEntry: false });
	if (tokenStat) {
		if (tokenStat.isSymbolicLink() || !tokenStat.isFile()) {
			throw new Error(`Security violation: "${paths.tokenPath}" must be a regular file`);
		}
		if (process.platform !== "win32" && (tokenStat.mode & 0o077) !== 0) {
			throw new Error(
				`Security violation: "${paths.tokenPath}" has overly broad permissions (${(tokenStat.mode & 0o777).toString(8)})`,
			);
		}
		token = fs.readFileSync(paths.tokenPath, "utf8").trim();
		if (token.length === 0) {
			throw new Error(`Security violation: "${paths.tokenPath}" is empty`);
		}
	} else {
		token = randomBytes(32).toString("hex");
		fs.writeFileSync(paths.tokenPath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
		if (process.platform !== "win32") fs.chmodSync(paths.tokenPath, 0o600);
	}

	const logStat = fs.lstatSync(paths.logPath, { throwIfNoEntry: false });
	if (logStat && (logStat.isSymbolicLink() || !logStat.isFile())) {
		throw new Error(`Security violation: "${paths.logPath}" must be a regular file`);
	}
	if (!logStat) {
		fs.writeFileSync(paths.logPath, "", { encoding: "utf8", mode: 0o600 });
		if (process.platform !== "win32") fs.chmodSync(paths.logPath, 0o600);
	}

	return { paths, token };
}

export function readBgToken(agentDir: string, id: string): string | undefined {
	const { tokenPath } = bgSessionPaths(agentDir, id);
	const st = fs.lstatSync(tokenPath, { throwIfNoEntry: false });
	if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
	return fs.readFileSync(tokenPath, "utf8").trim() || undefined;
}

export function writeBgMeta(agentDir: string, meta: BgSessionMeta): void {
	ensurePrivateBgDir(bgSessionsRoot(agentDir));
	const paths = bgSessionPaths(agentDir, meta.id);
	ensurePrivateBgDir(paths.dir);
	if (fs.lstatSync(paths.metaPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
		throw new Error(`Security violation: "${paths.metaPath}" cannot be a symlink`);
	}
	atomicWriteFileSync(paths.metaPath, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
}

export function readBgMeta(agentDir: string, id: string): BgSessionMeta | undefined {
	try {
		const { metaPath } = bgSessionPaths(agentDir, id);
		const st = fs.lstatSync(metaPath, { throwIfNoEntry: false });
		if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
		const parsed: unknown = JSON.parse(fs.readFileSync(metaPath, "utf8"));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
		const rec = parsed as Record<string, unknown>;
		if (
			typeof rec.id !== "string" ||
			typeof rec.sessionId !== "string" ||
			typeof rec.sessionFile !== "string" ||
			typeof rec.pid !== "number" ||
			typeof rec.version !== "string" ||
			typeof rec.cwd !== "string" ||
			typeof rec.socketPath !== "string" ||
			typeof rec.logPath !== "string" ||
			typeof rec.startedAt !== "number" ||
			(rec.status !== "running" && rec.status !== "stopped" && rec.status !== "exited")
		) {
			return undefined;
		}
		return rec as unknown as BgSessionMeta;
	} catch {
		return undefined;
	}
}

export function listBgMetas(agentDir: string = getAgentDir()): BgSessionMeta[] {
	const root = bgSessionsRoot(agentDir);
	const st = fs.lstatSync(root, { throwIfNoEntry: false });
	if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
	const out: BgSessionMeta[] = [];
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const meta = readBgMeta(agentDir, entry.name);
		if (meta) out.push(meta);
	}
	out.sort((a, b) => b.startedAt - a.startedAt);
	return out;
}

export function resolveBgSession(agentDir: string, idOrName: string): BgSessionMeta | undefined {
	const target = idOrName.trim();
	if (!target) return undefined;
	const all = listBgMetas(agentDir);
	return (
		all.find((m) => m.id === target) ??
		all.find((m) => m.name === target) ??
		all.find((m) => m.sessionId === target) ??
		all.find((m) => m.id.startsWith(target))
	);
}

export function deleteBgSessionDir(agentDir: string, id: string): void {
	const { dir } = bgSessionPaths(agentDir, id);
	fs.rmSync(dir, { recursive: true, force: true });
}

export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "EPERM";
	}
}

export function sessionLockPath(sessionFile: string): string {
	return `${sessionFile}.lock`;
}

export function readSessionLock(sessionFile: string): BgSessionLock | undefined {
	const lockPath = sessionLockPath(sessionFile);
	const st = fs.lstatSync(lockPath, { throwIfNoEntry: false });
	if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
	try {
		const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<BgSessionLock>;
		if (typeof parsed.pid === "number" && typeof parsed.bgId === "string" && typeof parsed.socketPath === "string") {
			return parsed as BgSessionLock;
		}
	} catch {
		// Corrupted lock treated as absent
	}
	return undefined;
}

/** Acquires a non-blocking exclusive `.lock` alongside `sessionFile`, automatically clearing dead-PID locks. */
export function acquireSessionLock(sessionFile: string, lock: BgSessionLock): AcquireLockResult {
	const lockPath = sessionLockPath(sessionFile);
	fs.mkdirSync(path.dirname(lockPath), { recursive: true });
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			fs.writeFileSync(lockPath, `${JSON.stringify(lock)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
			if (process.platform !== "win32") fs.chmodSync(lockPath, 0o600);
			return { kind: "acquired", lockPath };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const existing = readSessionLock(sessionFile);
			if (existing && isPidAlive(existing.pid)) {
				return { kind: "locked", owner: existing };
			}
			fs.rmSync(lockPath, { force: true });
		}
	}
	const owner = readSessionLock(sessionFile);
	if (owner) return { kind: "locked", owner };
	throw new Error(`Failed to acquire session lock at ${lockPath}`);
}

export function releaseSessionLock(sessionFile: string, expectedPid?: number): void {
	const lockPath = sessionLockPath(sessionFile);
	if (expectedPid !== undefined) {
		const existing = readSessionLock(sessionFile);
		if (existing && existing.pid !== expectedPid) return;
	}
	fs.rmSync(lockPath, { force: true });
}

/**
 * Checks if `sessionFile` is currently owned by a live `--bg` daemon so `--session` / `--resume`
 * can redirect to `attach` instead of opening a duplicate process that corrupts the JSONL transcript.
 */
export function findLiveBgSessionForSessionFile(agentDir: string, sessionFile: string): BgSessionMeta | undefined {
	const lock = readSessionLock(sessionFile);
	if (lock && isPidAlive(lock.pid)) {
		const meta = readBgMeta(agentDir, lock.bgId);
		if (meta && meta.status === "running" && isPidAlive(meta.pid)) return meta;
	}
	const resolvedTarget = path.resolve(sessionFile);
	for (const meta of listBgMetas(agentDir)) {
		if (path.resolve(meta.sessionFile) === resolvedTarget && meta.status === "running" && isPidAlive(meta.pid)) {
			return meta;
		}
	}
	return undefined;
}
