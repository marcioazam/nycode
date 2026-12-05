import { existsSync, readdirSync, type Stats } from "fs";
import { readdir, stat } from "fs/promises";
import { basename, join } from "path";
import { getSessionsDir } from "../../../config.ts";
import { normalizePath, pathsEqual, resolvePath } from "../../../fs/paths.ts";
import { matchesPrRef } from "../../worktree/pr-ref.ts";
import type { SessionInfo } from "../entries/entry-types.ts";
import { getSessionHeaderCwd, readSessionHeaderForDiscovery, sessionCwdMatches } from "../file/entry-file.ts";
import { getDefaultSessionDir, getDefaultSessionDirPath } from "../file/session-dirs.ts";
import { buildSessionInfo, withFdRetry } from "./session-info.ts";

export type SessionListProgress = (
	loaded: number,
	total: number,
	/** Sessions loaded so far, sorted by activity. Present on periodic updates. */
	partialSessions?: readonly SessionInfo[],
) => void;

const MAX_CONCURRENT_SESSION_INFO_LOADS = 10;
const MAX_CONCURRENT_SESSION_DISCOVERY_LOADS = 16;
const CURRENT_SESSION_LIST_PUBLISH_INTERVAL = 10;
const ALL_SESSION_LIST_PUBLISH_INTERVAL = 100;

interface SessionFileCandidate {
	path: string;
	stats?: Stats;
}

export async function mapWithConcurrency<T, R>(
	items: T[],
	limit: number,
	map: (item: T, index: number) => Promise<R>,
	signal?: AbortSignal,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	// One shared iterator: every worker takes the next unclaimed item.
	const pending = items.entries();
	const worker = async (): Promise<void> => {
		for (const [index, item] of pending) {
			signal?.throwIfAborted();
			results[index] = await map(item, index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
	return results;
}

export function sortSessionInfos(sessions: SessionInfo[]): SessionInfo[] {
	return sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

function buildSessionInfosWithConcurrency(
	files: SessionFileCandidate[],
	onLoaded: (info: SessionInfo | null, index: number) => void,
	signal?: AbortSignal,
): Promise<(SessionInfo | null)[]> {
	return mapWithConcurrency(
		files,
		MAX_CONCURRENT_SESSION_INFO_LOADS,
		async (file, index) => {
			const info = await buildSessionInfo(file.path, signal, file.stats);
			onLoaded(info, index);
			return info;
		},
		signal,
	);
}

async function listSessionsFromDir(
	dir: string,
	onProgress?: SessionListProgress,
	signal?: AbortSignal,
): Promise<SessionInfo[]> {
	signal?.throwIfAborted();
	if (!existsSync(dir)) return [];

	try {
		const dirEntries = await withFdRetry(() => readdir(dir), signal);
		const files = dirEntries
			.filter((file) => file.endsWith(".jsonl"))
			.sort((a, b) => b.localeCompare(a))
			.map((file) => ({ path: join(dir, file) }));
		const total = files.length;
		const partialSessions: SessionInfo[] = [];
		let loaded = 0;
		const results = await buildSessionInfosWithConcurrency(
			files,
			(info) => {
				loaded++;
				if (info) partialSessions.push(info);
				const publishPartial =
					loaded === 1 || loaded % CURRENT_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === files.length;
				onProgress?.(loaded, total, publishPartial ? sortSessionInfos([...partialSessions]) : undefined);
			},
			signal,
		);
		return results.filter((info): info is SessionInfo => info !== null);
	} catch {
		signal?.throwIfAborted();
		return [];
	}
}

/** Sessions of `cwd`. A custom `sessionDir` other than the default one may hold other projects, so it is filtered by cwd. */
export async function listSessionInfos(
	cwd: string,
	sessionDir?: string,
	onProgress?: SessionListProgress,
	signal?: AbortSignal,
): Promise<SessionInfo[]> {
	const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
	const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
	const resolvedCwd = resolvePath(cwd);
	const includeSession = (session: SessionInfo) => !filterCwd || sessionCwdMatches(session.cwd, resolvedCwd);
	const progress: SessionListProgress | undefined = onProgress
		? (loaded, total, partialSessions) => onProgress(loaded, total, partialSessions?.filter(includeSession))
		: undefined;
	const sessions = (await listSessionsFromDir(dir, progress, signal)).filter(includeSession);
	return sortSessionInfos(sessions);
}

/** Exact session id lookup by header only, without loading transcript bodies. */
export function findSessionFileById(cwd: string, id: string, sessionDir?: string): string | undefined {
	const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
	const filterCwd = sessionDir !== undefined && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
	const resolvedCwd = resolvePath(cwd);

	try {
		for (const file of readdirSync(dir)) {
			if (!file.endsWith(".jsonl")) continue;
			const path = join(dir, file);
			const header = readSessionHeaderForDiscovery(path);
			if (header?.id !== id) continue;
			if (filterCwd && !sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd)) continue;
			return path;
		}
	} catch {
		// Exact session discovery is best-effort, matching list().
	}
	return undefined;
}

/** Sessions of every project directory under the agent sessions dir, or of one custom directory. */
export async function listAllSessionInfos(
	sessionDirOrOnProgress: string | SessionListProgress | undefined,
	onProgressOrSignal: SessionListProgress | AbortSignal | undefined,
	signal: AbortSignal | undefined,
): Promise<SessionInfo[]> {
	const customSessionDir =
		typeof sessionDirOrOnProgress === "string" ? normalizePath(sessionDirOrOnProgress) : undefined;
	const progress =
		typeof sessionDirOrOnProgress === "function"
			? sessionDirOrOnProgress
			: typeof onProgressOrSignal === "function"
				? onProgressOrSignal
				: undefined;
	const abortSignal =
		typeof sessionDirOrOnProgress === "string" || typeof onProgressOrSignal === "function"
			? signal
			: (onProgressOrSignal ?? signal);
	abortSignal?.throwIfAborted();
	if (customSessionDir) {
		return sortSessionInfos(await listSessionsFromDir(customSessionDir, progress, abortSignal));
	}

	const sessionsDir = getSessionsDir();

	try {
		if (!existsSync(sessionsDir)) return [];
		const entries = await withFdRetry(() => readdir(sessionsDir, { withFileTypes: true }), abortSignal);
		const dirs = entries
			.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
			.map((entry) => join(sessionsDir, entry.name));

		const dirFiles = await mapWithConcurrency(
			dirs,
			MAX_CONCURRENT_SESSION_DISCOVERY_LOADS,
			async (dir) => {
				try {
					return (
						(await withFdRetry(() => readdir(dir), abortSignal))
							.filter((file) => file.endsWith(".jsonl"))
							// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- `file` is a readdir entry name of `dir` (no separators), so the join stays inside the sessions directory
							.map((file) => join(dir, file))
					);
				} catch {
					return [];
				}
			},
			abortSignal,
		);
		const allFiles = dirFiles.flat();
		const candidates = await mapWithConcurrency(
			allFiles,
			MAX_CONCURRENT_SESSION_DISCOVERY_LOADS,
			async (path): Promise<SessionFileCandidate> => {
				try {
					return { path, stats: await withFdRetry(() => stat(path), abortSignal) };
				} catch {
					return { path };
				}
			},
			abortSignal,
		);
		candidates.sort(
			(a, b) =>
				(b.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) - (a.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) ||
				basename(b.path).localeCompare(basename(a.path)),
		);

		const totalFiles = candidates.length;
		let loaded = 0;
		let firstCandidateLoaded = false;
		const partialSessions: SessionInfo[] = [];
		const results = await buildSessionInfosWithConcurrency(
			candidates,
			(info, index) => {
				loaded++;
				if (index === 0) firstCandidateLoaded = true;
				if (info) partialSessions.push(info);
				const publishPartial =
					firstCandidateLoaded &&
					(index === 0 || loaded % ALL_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === totalFiles);
				progress?.(loaded, totalFiles, publishPartial ? sortSessionInfos([...partialSessions]) : undefined);
			},
			abortSignal,
		);

		return sortSessionInfos(results.filter((info): info is SessionInfo => info !== null));
	} catch {
		abortSignal?.throwIfAborted();
		return [];
	}
}

/** Sessions linked to a PR/MR URL, number or branch query (`matchesPrRef`), of `cwd` or of every project. */
export async function findSessionInfosByPr(
	query: string | number,
	cwd: string | undefined,
	sessionDir: string | undefined,
): Promise<SessionInfo[]> {
	const queryStr = String(query);
	const sessions = cwd
		? await listSessionInfos(cwd, sessionDir)
		: await listAllSessionInfos(sessionDir, undefined, undefined);
	return sessions.filter((session) => matchesPrRef(session.prRef, queryStr));
}
