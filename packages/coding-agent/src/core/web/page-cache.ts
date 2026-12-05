// web_fetch's disk cache under experimental.webV2: the whole extracted page is kept, so a long document is read in
// slices (offset/limit/find) instead of being cut at 30k chars. Files live in <agentDir>/cache/web (0700, entries 0600),
// are opened without following symlinks and checked against their path (dev/ino), and are bounded by TTL, 128 entries
// and 64 MiB.
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";

export const PAGE_CACHE_MAX_ENTRIES = 128;
export const PAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULT_SLICE_CHARS = 30_000;

interface Entry {
	url: string;
	expires: number;
	text: string;
}

/** One slice of a cached page; `slice` is empty when `find` matched nothing. */
export interface PageSlice {
	readonly slice: string;
	readonly totalChars: number;
	readonly nextOffset?: number;
}

/** The cache directory, created 0700; refuses one that is a symlink or not owned by this user. */
export function pageCacheDir(agentDir: string): string {
	const dir = path.join(agentDir, "cache", "web");
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = fs.lstatSync(dir);
	if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
		throw new Error(`refusing web cache directory ${dir}: not a directory owned by this user`);
	return dir;
}

const entryPath = (dir: string, url: string): string =>
	path.join(dir, `${createHash("sha256").update(url).digest("hex")}.json`);

/** The cached text of `url`, or undefined when missing, expired, unsafe or unreadable. */
export function readPage(dir: string, url: string, now = Date.now()): string | undefined {
	const file = entryPath(dir, url);
	let fd: number | undefined;
	try {
		fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		const opened = fs.fstatSync(fd);
		const named = fs.lstatSync(file);
		// The file read must be the one the path names now: a swap between open and check is refused.
		if (!opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino) return undefined;
		const parsed: unknown = JSON.parse(fs.readFileSync(fd, "utf8"));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
		const entry = parsed as Partial<Entry>;
		if (entry.url !== url || typeof entry.text !== "string" || typeof entry.expires !== "number") return undefined;
		return entry.expires > now ? entry.text : undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

/** Stores the page atomically (exclusive temp file, fsync, rename), then trims the cache to its bounds. */
export function writePage(dir: string, url: string, text: string, ttlMs: number, now = Date.now()): void {
	const file = entryPath(dir, url);
	const tmp = path.join(dir, `.tmp-${randomUUID()}`);
	const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW;
	const fd = fs.openSync(tmp, flags, 0o600);
	try {
		try {
			fs.writeSync(fd, JSON.stringify({ url, expires: now + ttlMs, text } satisfies Entry));
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(tmp, file);
	} catch (err) {
		fs.rmSync(tmp, { force: true });
		throw err;
	}
	trim(dir, ttlMs, now);
}

/** Drops expired entries (written more than `ttlMs` ago), then the oldest until the cache fits its bounds. */
function trim(dir: string, ttlMs: number, now: number): void {
	const entries: Array<{ file: string; size: number; mtime: number }> = [];
	for (const name of fs.readdirSync(dir)) {
		if (!name.endsWith(".json")) continue;
		const file = path.join(dir, name);
		const stat = fs.lstatSync(file, { throwIfNoEntry: false });
		if (!stat || !stat.isFile()) continue;
		entries.push({ file, size: stat.size, mtime: stat.mtimeMs });
	}
	entries.sort((a, b) => b.mtime - a.mtime);
	let bytes = 0;
	entries.forEach((entry, index) => {
		bytes += entry.size;
		if (now - entry.mtime > ttlMs || index >= PAGE_CACHE_MAX_ENTRIES || bytes > PAGE_CACHE_MAX_BYTES)
			fs.rmSync(entry.file, { force: true });
	});
}

/** A slice of `text`: from `offset`, or from the first match of `find` (case-insensitive), `limit` chars long. */
export function slicePage(text: string, options: { offset?: number; limit?: number; find?: string }): PageSlice {
	const rawLimit = options.limit ?? DEFAULT_SLICE_CHARS;
	const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.floor(rawLimit)) : DEFAULT_SLICE_CHARS;
	const rawOffset = options.offset ?? 0;
	let start = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
	if (options.find) {
		const at = text.toLowerCase().indexOf(options.find.toLowerCase(), start);
		if (at === -1) return { slice: "", totalChars: text.length };
		// A little context before the match, so it does not start mid-sentence.
		start = Math.max(0, at - 200);
	}
	const end = Math.min(text.length, start + limit);
	return {
		slice: text.slice(start, end),
		totalChars: text.length,
		...(end < text.length ? { nextOffset: end } : {}),
	};
}
