// Search ergonomics shared by grep and find (experimental.searchV2, eval-gated): refuse a pattern that matches every
// line, group grep matches under their file with a `[modified in git]` mark, page with an opaque cursor bound to the
// query, and cap find lists dominated by weak matches (generated or vendored paths) to a few samples.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { readOnlyGitEnv } from "../../../git/hardened-git.ts";
import { gitCommand } from "../../../management-http/tools-manager.ts";

export type GrepPatternCheck = { kind: "valid" } | { kind: "rejected_wildcard"; message: string };

/** What a cursor carries: the query it belongs to and where the next page starts. */
export interface SearchCursorPayload {
	readonly v: 1;
	readonly queryHash: string;
	readonly offset: number;
	readonly limit: number;
}

export type DecodedCursor =
	| { kind: "valid"; payload: SearchCursorPayload }
	| { kind: "invalid"; reason: "malformed" | "query_mismatch" };

/** One grep output row before formatting. */
export interface GrepRow {
	readonly file: string;
	readonly line: number;
	readonly text: string;
	readonly isMatch: boolean;
}

// Patterns made only of "any character" pieces: `.*`, `.+`, `*`, `^.*$`, `\s*`, `.`.
// Each alternative starts with a distinct character (`.`, `*`, `\`, `[`), avoiding exponential backtracking on `.*.*...`.
const WILDCARD_RE = /^\^?(?:\.\+?|\*|\\[sS]\*|\[\^?\]\*)+\$?$/;

/** Rejects a pattern that matches every line: listing files is find's job, and the rows would be noise. */
export function checkGrepPattern(pattern: string): GrepPatternCheck {
	if (pattern.trim() === "" || WILDCARD_RE.test(pattern.trim()))
		return {
			kind: "rejected_wildcard",
			message: `The pattern "${pattern}" matches every line. Use find to list files, or search a concrete term.`,
		};
	return { kind: "valid" };
}

/** A stable hash of the query (everything but the page), so a cursor only continues the search it came from. */
export function queryHash(query: Record<string, unknown>): string {
	const { cursor: _cursor, limit: _limit, ...rest } = query;
	const sorted = Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
	return createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 16);
}

export function encodeSearchCursor(payload: Omit<SearchCursorPayload, "v">): string {
	return Buffer.from(JSON.stringify({ v: 1, ...payload })).toString("base64url");
}

/** The cursor's page, or why it cannot continue this query (a cursor is model input: checked, not trusted). */
export function decodeSearchCursor(cursor: string, hash: string): DecodedCursor {
	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
	} catch {
		return { kind: "invalid", reason: "malformed" };
	}
	if (typeof raw !== "object" || raw === null) return { kind: "invalid", reason: "malformed" };
	const { v, queryHash: cursorHash, offset, limit } = Object.fromEntries(Object.entries(raw));
	if (
		v !== 1 ||
		typeof cursorHash !== "string" ||
		typeof offset !== "number" ||
		!Number.isSafeInteger(offset) ||
		typeof limit !== "number" ||
		!Number.isSafeInteger(limit)
	)
		return { kind: "invalid", reason: "malformed" };
	if (offset < 0 || limit < 1) return { kind: "invalid", reason: "malformed" };
	if (cursorHash !== hash) return { kind: "invalid", reason: "query_mismatch" };
	return { kind: "valid", payload: { v: 1, queryHash: cursorHash, offset, limit } };
}

const GIT_CACHE_MS = 2000;
const GIT_TIMEOUT_MS = 150;
const gitCache = new Map<string, { at: number; files: Set<string> }>();

/**
 * Absolute paths `git status` reports as changed under `cwd`, cached 2 s per directory. Fails open to an empty set
 * outside a repository, when git is slow (150 ms) or missing: the mark is a hint, never a requirement.
 */
export function gitModifiedFiles(cwd: string, now: number = Date.now()): Set<string> {
	const hit = gitCache.get(cwd);
	if (hit && now - hit.at < GIT_CACHE_MS) return hit.files;
	let files = new Set<string>();
	try {
		const root = execFileSync(gitCommand(), ["rev-parse", "--show-toplevel"], {
			cwd,
			env: readOnlyGitEnv(process.env),
			timeout: GIT_TIMEOUT_MS,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		}).trim();
		const out = execFileSync(gitCommand(), ["status", "--porcelain", "-z", "--untracked-files=all"], {
			cwd,
			env: readOnlyGitEnv(process.env),
			timeout: GIT_TIMEOUT_MS,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		});
		// each record is "XY path", a rename adds the old path as its own record
		files = new Set(
			out
				.split("\0")
				.filter((r) => r.length > 3 && r[2] === " ")
				.map((r) => path.resolve(root, r.slice(3))),
		);
	} catch {
		// not a repository, git missing or too slow: no marks
	}
	gitCache.set(cwd, { at: now, files });
	return files;
}

/** Grep rows grouped under each file (marked when git reports it changed), `line: text` for matches, `line- text` for context. */
export function formatGroupedGrep(rows: readonly GrepRow[], isModified: (file: string) => boolean): string {
	const out: string[] = [];
	let current: string | undefined;
	for (const row of rows) {
		if (row.file !== current) {
			current = row.file;
			if (out.length > 0) out.push("");
			out.push(isModified(row.file) ? `${row.file} [modified in git]` : row.file);
		}
		out.push(`  ${row.line}${row.isMatch ? ":" : "-"} ${row.text}`);
	}
	return out.join("\n");
}

/** How many weak find results are shown when weak ones dominate the list. */
export const FIND_WEAK_SAMPLE_SIZE = 5;
const WEAK_SEGMENTS = new Set([
	"node_modules",
	"dist",
	"build",
	"coverage",
	"vendor",
	".git",
	"__snapshots__",
	"out",
	".next",
	"target",
]);
const WEAK_DEPTH = 8;

/** A path inside a generated or vendored directory, or very deep: rarely the file the model looks for. */
export function isWeakFindResult(relativePath: string): boolean {
	const parts = relativePath.split("/").filter(Boolean);
	return parts.length > WEAK_DEPTH || parts.some((p) => WEAK_SEGMENTS.has(p));
}

/**
 * The results with weak ones cut to FIND_WEAK_SAMPLE_SIZE samples when they are most of the list (80% or more), and
 * the count left out; otherwise the list unchanged.
 */
export function capWeakFindResults(results: readonly string[]): { shown: string[]; omitted: number } {
	const weak = results.filter(isWeakFindResult);
	if (weak.length <= FIND_WEAK_SAMPLE_SIZE || weak.length < results.length * 0.8)
		return { shown: [...results], omitted: 0 };
	const strong = results.filter((r) => !isWeakFindResult(r));
	return { shown: [...strong, ...weak.slice(0, FIND_WEAK_SAMPLE_SIZE)], omitted: weak.length - FIND_WEAK_SAMPLE_SIZE };
}
