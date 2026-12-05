import { randomUUID } from "crypto";
import {
	closeSync,
	fstatSync,
	linkSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "fs";
import { resolvePath } from "../../../fs/paths.ts";
import { readProcessStartMarker } from "../../../process/shell.ts";

export class SessionLockError extends Error {
	readonly sessionFile: string;
	readonly ownerPid: number;

	constructor(sessionFile: string, ownerPid: number) {
		super(`Session file is already open for writing by pid ${ownerPid}: ${sessionFile}`);
		this.name = "SessionLockError";
		this.sessionFile = sessionFile;
		this.ownerPid = ownerPid;
	}
}

interface SessionLockPayload {
	pid: number;
	started: string | null;
	sessionId: string;
}

// One lock file per session file and process; every handle of this process that writes the file shares it,
// and the file is removed only when the last of them releases.
const activeSessionLockOwners = new Map<string, Set<SessionLockHandle>>();
let exitCleanupRegistered = false;

/** A lock file younger than this with no payload is a writer between create and write, not a corrupt file. */
const FRESH_LOCK_GRACE_MS = 2_000;

function sessionLockPath(sessionFile: string): string {
	return `${sessionFile}.lock`;
}

function isFreshLockFile(lockPath: string): boolean {
	try {
		return Date.now() - statSync(lockPath).mtimeMs < FRESH_LOCK_GRACE_MS;
	} catch {
		return false;
	}
}

function isLockPayloadAlive(payload: SessionLockPayload): boolean {
	if (!Number.isInteger(payload.pid) || payload.pid <= 0) return false;
	try {
		process.kill(payload.pid, 0);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
	}
	if (payload.started) {
		const currentStarted = readProcessStartMarker(payload.pid);
		if (currentStarted !== null && currentStarted !== payload.started) {
			return false;
		}
	}
	return true;
}

/** Remove the lock at `lockPath` only while it is still the file `staleIno` names; false when a writer replaced it. */
export function removeStaleSessionLock(lockPath: string, staleIno: number): boolean {
	// Rename is atomic: of two processes that judged the same stale lock, only one takes that file. The other
	// takes whatever lock is there now, sees a different inode and links it back.
	const claimed = `${lockPath}.stale-${process.pid}-${randomUUID().slice(0, 8)}`;
	try {
		renameSync(lockPath, claimed);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return true;
		throw err;
	}
	if (statSync(claimed).ino === staleIno) {
		rmSync(claimed, { force: true });
		return true;
	}
	try {
		// shortcut: a third process that created a lock in the instant the path was empty keeps it and this one is
		// dropped (two writers); needs three simultaneous openers of one abandoned session, so not handled further.
		linkSync(claimed, lockPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
	} finally {
		rmSync(claimed, { force: true });
	}
	return false;
}

/** The lock file's payload (null when empty or corrupt) and the inode it was read from; undefined when it is gone. */
function readLockSnapshot(lockPath: string): { payload: SessionLockPayload | null; ino: number } | undefined {
	let fd: number;
	try {
		fd = openSync(lockPath, "r");
	} catch {
		return undefined;
	}
	try {
		return { payload: parseLockPayload(readFileSync(fd, "utf8")), ino: fstatSync(fd).ino };
	} finally {
		closeSync(fd);
	}
}

function readLockPayload(lockPath: string): SessionLockPayload | null {
	try {
		return parseLockPayload(readFileSync(lockPath, "utf8"));
	} catch {
		return null;
	}
}

function parseLockPayload(text: string): SessionLockPayload | null {
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null || !("pid" in parsed)) return null;
		const rec = parsed as Record<string, unknown>;
		if (typeof rec.pid !== "number") return null;
		return {
			pid: rec.pid,
			started: typeof rec.started === "string" ? rec.started : null,
			sessionId: typeof rec.sessionId === "string" ? rec.sessionId : "",
		};
	} catch {
		return null;
	}
}

function ensureProcessExitLockCleanup(): void {
	if (exitCleanupRegistered) return;
	exitCleanupRegistered = true;
	process.once("exit", () => {
		for (const [file] of activeSessionLockOwners) {
			const lockPath = sessionLockPath(file);
			const holder = readLockPayload(lockPath);
			if (!holder || holder.pid === process.pid) {
				try {
					rmSync(lockPath, { force: true });
				} catch {
					// Best-effort process exit cleanup
				}
			}
		}
		activeSessionLockOwners.clear();
	});
}

/**
 * One session writer's share of a session file's lock. Handles of one process share the lock file; a handle created
 * `exclusive` refuses to share, and so does a file already held by an exclusive handle.
 */
export class SessionLockHandle {
	readonly exclusive: boolean;
	#file: string | undefined;

	constructor(exclusive: boolean) {
		this.exclusive = exclusive;
	}

	/** The resolved session file this handle currently holds the lock for. */
	get file(): string | undefined {
		return this.#file;
	}

	acquire(targetFile: string, sessionId: string, ignorePermissionError = false): void {
		const resolvedTarget = resolvePath(targetFile);
		if (this.#file === resolvedTarget) return;
		if (this.#file) this.release();

		const inProcessOwners = activeSessionLockOwners.get(resolvedTarget);
		if (inProcessOwners) {
			// Another handle of this process already holds the file lock (resume of the open session, fork,
			// selector rename): share it, so the file stays locked until the last of them releases.
			if (this.exclusive || [...inProcessOwners].some((owner) => owner.exclusive)) {
				throw new SessionLockError(resolvedTarget, process.pid);
			}
			inProcessOwners.add(this);
			this.#file = resolvedTarget;
			return;
		}

		const lockPath = sessionLockPath(resolvedTarget);
		const payload: SessionLockPayload = { pid: process.pid, started: readProcessStartMarker(process.pid), sessionId };

		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const fd = openSync(lockPath, "wx", 0o600);
				try {
					writeFileSync(fd, `${JSON.stringify(payload)}\n`);
				} finally {
					closeSync(fd);
				}
				ensureProcessExitLockCleanup();
				activeSessionLockOwners.set(resolvedTarget, new Set([this]));
				this.#file = resolvedTarget;
				return;
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "ENOENT") {
					if (ignorePermissionError) return;
					throw err;
				}
				if (code !== "EEXIST") throw err;

				// No handle of this process holds the file, so a lock carrying our own pid was left by an earlier
				// process that had the same pid (pid numbering restarts in containers) and is stale.
				const snapshot = readLockSnapshot(lockPath);
				if (!snapshot) continue; // released between our create and our read
				const holder = snapshot.payload;
				if (holder && holder.pid !== process.pid && isLockPayloadAlive(holder)) {
					throw new SessionLockError(resolvedTarget, holder.pid);
				}
				if (!holder && isFreshLockFile(lockPath)) {
					throw new SessionLockError(resolvedTarget, 0);
				}
				let removed: boolean;
				try {
					removed = removeStaleSessionLock(lockPath, snapshot.ino);
				} catch {
					throw new SessionLockError(resolvedTarget, holder?.pid ?? 0);
				}
				// Another process reclaimed the same stale lock first and now holds a fresh one.
				if (!removed) throw new SessionLockError(resolvedTarget, readLockPayload(lockPath)?.pid ?? 0);
			}
		}
		// Another process recreated the lock between our reclaim and retry.
		throw new SessionLockError(resolvedTarget, readLockPayload(lockPath)?.pid ?? 0);
	}

	/** Release this handle's share; the lock file goes when the last sharer releases. */
	release(): void {
		const target = this.#file;
		if (!target) return;
		this.#file = undefined;
		const owners = activeSessionLockOwners.get(target);
		if (!owners?.delete(this) || owners.size > 0) return;
		activeSessionLockOwners.delete(target);
		const lockPath = sessionLockPath(target);
		const holder = readLockPayload(lockPath);
		if (!holder || holder.pid === process.pid) {
			try {
				rmSync(lockPath, { force: true });
			} catch {
				// Best-effort lock removal
			}
		}
	}
}
