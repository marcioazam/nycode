import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { getAgentDir as getDefaultAgentDir } from "../../../config.ts";
import { normalizePath, pathsEqual, resolvePath } from "../../../fs/paths.ts";
import { encodeLegacySessionDirName, encodeSessionDirName } from "../../cwd-switch/finders.ts";

/** Session directories hold transcripts: owner-only, like the files in them. */
export const SESSION_DIR_MODE = 0o700;

export function ensureSessionDir(dir: string): void {
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: SESSION_DIR_MODE });
}

/**
 * Compute the default session directory for a cwd.
 * Encodes cwd into a safe directory name under ~/.nycode/agent/sessions/.
 */
export function getDefaultSessionDirPath(cwd: string, agentDir: string = getDefaultAgentDir()): string {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- resolvedAgentDir is the configured agent directory and encodeSessionDirName encodes separators into a single safe directory name
	return join(resolvedAgentDir, "sessions", encodeSessionDirName(resolvedCwd));
}

export function getDefaultSessionDir(cwd: string, agentDir: string = getDefaultAgentDir()): string {
	const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
	ensureSessionDir(sessionDir);
	return sessionDir;
}

/** The pre-encoding-change directory of `cwd`, still read for sessions created by older versions. */
export function getLegacySessionDirPath(cwd: string, agentDir: string = getDefaultAgentDir()): string {
	return join(resolvePath(agentDir), "sessions", encodeLegacySessionDirName(resolvePath(cwd)));
}

/** Normalize `customSessionDir`, or return `undefined` when it is absent or matches the cwd's default/legacy dir. */
export function resolveCustomSessionDir(cwd: string, customSessionDir: string | undefined): string | undefined {
	if (!customSessionDir) return undefined;
	const defaultDir = getDefaultSessionDirPath(cwd);
	const legacyDir = getLegacySessionDirPath(cwd);
	if (pathsEqual(customSessionDir, defaultDir) || pathsEqual(customSessionDir, legacyDir)) return undefined;
	return normalizePath(customSessionDir);
}

/** `<dir>/<timestamp with :. as ->_<id>.jsonl`: the name of a session file created at `timestamp`. */
export function sessionFilePath(dir: string, timestamp: string, sessionId: string): string {
	return join(dir, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
}
