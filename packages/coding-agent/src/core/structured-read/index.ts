// Structured readers behind `read` (audit finding 23, `NYCODE_STRUCTURED_READ=1`): SQLite, JSON
// dot-path queries and zip/tar archives, with no new tool and no prompt text.
//
//   db.sqlite            schema and row counts        db.sqlite:users   rows (offset/limit page)
//   data.json?q=.a[0].b  the value at that path        data.json         outline when the file is large
//   pkg.zip / x.tar.gz   member listing                pkg.zip:dir/f.ts  that member's text

import { readFile, stat } from "node:fs/promises";
import { DEFAULT_MAX_BYTES } from "../tools/truncate.ts";
import { readArchive } from "./archive.ts";
import { queryJson } from "./json-query.ts";
import { readSqlite, SQLITE_PAGE_ROWS } from "./sqlite.ts";

/** Archives are read whole into memory, so larger ones are left to bash. */
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

/** True when `read` dispatches to the structured readers. */
export function structuredReadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.NYCODE_STRUCTURED_READ === "1";
}

type Target =
	| { kind: "sqlite"; file: string; table?: string }
	| { kind: "json"; file: string; query?: string }
	| { kind: "archive"; file: string; member?: string };

/** The structured target a read path names, or undefined for an ordinary file. */
export function parseStructuredPath(path: string): Target | undefined {
	const sqlite = /^(.+\.(?:sqlite3?|db))(?::([A-Za-z_][\w$]*))?$/i.exec(path);
	if (sqlite?.[1]) {
		return { kind: "sqlite", file: sqlite[1], ...(sqlite[2] === undefined ? {} : { table: sqlite[2] }) };
	}
	const json = /^(.+\.json)(?:\?q=(.*))?$/i.exec(path);
	if (json?.[1]) {
		return { kind: "json", file: json[1], ...(json[2] === undefined ? {} : { query: json[2] }) };
	}
	const archive = /^(.+\.(?:zip|tar|tgz|tar\.gz))(?::(.+))?$/i.exec(path);
	if (archive?.[1]) {
		return { kind: "archive", file: archive[1], ...(archive[2] === undefined ? {} : { member: archive[2] }) };
	}
	return undefined;
}

/**
 * The structured reading of `path`, or undefined when the plain text read should run instead
 * (an ordinary file, or a small JSON file read without a query). `resolve` maps the file part to an
 * absolute path the way `read` does.
 */
export async function readStructured(
	path: string,
	resolve: (file: string) => Promise<string>,
	page: { offset?: number; limit?: number },
): Promise<string | undefined> {
	const target = parseStructuredPath(path);
	if (!target) return undefined;
	const file = await resolve(target.file);
	switch (target.kind) {
		case "sqlite":
			return readSqlite(file, target.table, page.offset ?? 1, page.limit ?? SQLITE_PAGE_ROWS);
		case "json": {
			// A small file reads fine as text; the outline is for files read would truncate.
			if (target.query === undefined && (await stat(file)).size <= DEFAULT_MAX_BYTES) return undefined;
			return queryJson(await readFile(file, "utf8"), target.query);
		}
		case "archive": {
			const size = (await stat(file)).size;
			if (size > MAX_ARCHIVE_BYTES)
				throw new Error(
					`${target.file} is ${size} bytes; archives over ${MAX_ARCHIVE_BYTES} bytes are read with bash`,
				);
			return readArchive(file, await readFile(file), target.member);
		}
	}
}
