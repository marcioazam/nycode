import { existsSync } from "fs";
import { join } from "path";
import { normalizePath, pathsEqual, resolvePath } from "../../../fs/paths.ts";
import { sessionHeader } from "../entries/entry-builders.ts";
import { assertValidSessionId, createSessionId } from "../entries/entry-ids.ts";
import {
	migrateToCurrentVersion,
	retainIdentifiedEntries,
	validateSessionHeaderVersion,
} from "../entries/entry-parsing.ts";
import { findSessionHeader } from "../entries/entry-queries.ts";
import type { FileEntry, LoadedSessionFile, NewSessionOptions, SessionHeader } from "../entries/entry-types.ts";
import type { SessionKey, SessionStore } from "../store/types.ts";
import {
	findMostRecentSession,
	getSessionHeaderCwd,
	loadEntriesFromFile,
	loadEntriesFromFileWithLocations,
	readSessionHeader,
	SessionHeaderScanLimitError,
} from "./entry-file.ts";
import { writeForkedSessionFile } from "./entry-file-writer.ts";
import { ensureSessionDir, getDefaultSessionDir, getDefaultSessionDirPath } from "./session-dirs.ts";

/**
 * Write a new session file in `targetCwd` holding the full history of the session at `sourcePath` under a new id, its
 * header pointing back at the source. Returns where the file went.
 */
export function writeForkedSession(
	sourcePath: string,
	targetCwd: string,
	sessionDir: string | undefined,
	options: NewSessionOptions | undefined,
): { file: string; dir: string; cwd: string } {
	const resolvedSourcePath = resolvePath(sourcePath);
	const resolvedTargetCwd = resolvePath(targetCwd);
	const sourceEntries = loadEntriesFromFile(resolvedSourcePath);
	if (sourceEntries.length === 0) {
		throw new Error(`Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`);
	}

	const sourceHeader = findSessionHeader(sourceEntries);
	if (!sourceHeader) {
		throw new Error(`Cannot fork: source session has no header: ${resolvedSourcePath}`);
	}
	validateSessionHeaderVersion(sourceHeader, resolvedSourcePath);
	// The fork's header is written as the current version, so its entries must be current too.
	migrateToCurrentVersion(sourceEntries, resolvedSourcePath);

	const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(resolvedTargetCwd);
	ensureSessionDir(dir);

	if (options?.id !== undefined) {
		assertValidSessionId(options.id);
	}
	const newSessionId = options?.id ?? createSessionId();
	const timestamp = new Date().toISOString();
	const fileTimestamp = timestamp.replace(/[:.]/g, "-");
	const file = join(dir, `${fileTimestamp}_${newSessionId}.jsonl`);

	const newHeader = sessionHeader({
		id: newSessionId,
		timestamp,
		cwd: resolvedTargetCwd,
		parentSession: resolvedSourcePath,
	});
	writeForkedSessionFile(file, newHeader, retainIdentifiedEntries(sourceEntries));
	return { file, dir, cwd: resolvedTargetCwd };
}

/** Where `SessionManager.open` should read from: the cwd its header names (unless overridden) and, when the bounded header scan was not enough, the full load that replaces it. */
export function resolveSessionOpen(
	path: string,
	cwdOverride: string | undefined,
): { path: string; cwd: string; preloaded: LoadedSessionFile | undefined } {
	const resolvedPath = resolvePath(path);
	let header: SessionHeader | null = null;
	let preloaded: LoadedSessionFile | undefined;
	if (cwdOverride === undefined && existsSync(resolvedPath)) {
		try {
			header = readSessionHeader(resolvedPath);
		} catch (error) {
			if (!(error instanceof SessionHeaderScanLimitError)) throw error;
			// The bounded scan is only a discovery optimization. A full load remains
			// authoritative for legacy files with very large headers or prefixes.
			preloaded = loadEntriesFromFileWithLocations(resolvedPath);
			const firstEntry = preloaded.entries[0];
			header = firstEntry?.type === "session" ? firstEntry : null;
		}
	}
	const cwd = cwdOverride ?? (header ? getSessionHeaderCwd(header) : undefined) ?? process.cwd();
	return { path: resolvedPath, cwd, preloaded };
}

/** The entries, cwd and session dir for a session loaded from a `SessionStore` (empty entries: a new session). */
export async function loadStoreSession(
	store: SessionStore,
	key: SessionKey,
	options: { cwd?: string | undefined; sessionDir?: string | undefined } | undefined,
): Promise<{ entries: FileEntry[]; cwd: string; sessionDir: string | undefined }> {
	const entries = (await store.load(key)) ?? [];
	const header = entries.find((e): e is SessionHeader => e.type === "session");
	const cwd = options?.cwd ?? (header ? getSessionHeaderCwd(header) : undefined) ?? process.cwd();
	return { entries, cwd, sessionDir: options?.sessionDir };
}

/** Most recent session file for `cwd` inside `sessionDir` (or the default dir), filtering by cwd when custom. */
export function findRecentSessionFile(cwd: string, sessionDir: string | undefined): string | undefined {
	const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
	const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
	return findMostRecentSession(dir, filterCwd ? cwd : undefined) ?? undefined;
}
