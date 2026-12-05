/**
 * Cross-session search (Achado 15; eval-gated by `experimental.sessionSearch`): a derived SQLite FTS5 index
 * over the user and assistant text of the session JSONL files of one session directory. Nothing is opened
 * at startup: the database and the `node:sqlite` module load on the first search, and each search re-indexes
 * only the files whose size or mtime changed. The index is a cache; deleting it loses nothing.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface SessionSearchHit {
	sessionFile: string;
	entryId: string;
	role: string;
	snippet: string;
}

const MAX_TEXT_PER_ENTRY = 8000;

/** FTS5 query from free text: every word quoted (inner quotes doubled), so punctuation is never syntax. */
export function toFtsQuery(text: string): string {
	return text
		.split(/\s+/)
		.map((word) => word.trim())
		.filter(Boolean)
		.slice(0, 16)
		.map((word) => `"${word.replaceAll('"', '""')}"`)
		.join(" ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** Session files are read back from disk: any line or content block may be null, a number or another shape. */
function entryText(entry: unknown): { id: string; role: string; text: string } | undefined {
	if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) return undefined;
	const { role, content } = entry.message;
	if (role !== "user" && role !== "assistant") return undefined;
	let text = "";
	if (typeof content === "string") text = content;
	else if (Array.isArray(content)) {
		text = content
			.map((block: unknown) =>
				isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "",
			)
			.filter(Boolean)
			.join("\n");
	}
	return text.trim()
		? { id: typeof entry.id === "string" ? entry.id : "", role, text: text.slice(0, MAX_TEXT_PER_ENTRY) }
		: undefined;
}

/** Path prefix of the files directly in `dir`, normalized the way `join` builds their paths. */
function dirPrefix(dir: string): string {
	return join(dir, sep);
}

// Exact, case-sensitive prefix match (LIKE folds ASCII case and needs escaping of % and _).
const UNDER_PREFIX = "substr(path, 1, length($prefix)) = $prefix";

export class SessionSearchIndex {
	private readonly dbPath: string;
	private db: DatabaseSync | undefined;

	constructor(dbPath: string) {
		this.dbPath = dbPath;
	}

	/** Whether the database has been opened (it opens on the first search). */
	get isOpen(): boolean {
		return this.db !== undefined;
	}

	private open(): DatabaseSync {
		if (this.db) return this.db;
		mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });
		// Loaded here, not at module load: the first search pays for it, startup does not.
		const sqlite = process.getBuiltinModule("node:sqlite");
		// Feature detection: runtimes without node:sqlite (the Bun standalone binary) return undefined.
		if (!sqlite) throw new Error("session_search needs the node:sqlite module (Node 22.13 or later)");
		const db = new sqlite.DatabaseSync(this.dbPath);
		// One index file serves every project and process: wait for another writer instead of failing.
		db.exec(`
			PRAGMA busy_timeout = 5000;
			CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL);
			CREATE VIRTUAL TABLE IF NOT EXISTS entries USING fts5(
				text, path UNINDEXED, entry_id UNINDEXED, role UNINDEXED, tokenize = 'unicode61 remove_diacritics 2'
			);
		`);
		this.db = db;
		return db;
	}

	/** Re-index the `.jsonl` files of `sessionDir` that changed since the last call; drop vanished ones. */
	refresh(sessionDir: string): number {
		const db = this.open();
		if (!existsSync(sessionDir)) return 0;
		const files = readdirSync(sessionDir)
			.filter((name) => name.endsWith(".jsonl"))
			.map((name) => join(sessionDir, name));
		// Only this directory's rows: the index is shared, and rows of other projects are not "removed files".
		const prefix = dirPrefix(sessionDir);
		const known = new Map(
			(
				db.prepare(`SELECT path, mtime, size FROM files WHERE ${UNDER_PREFIX}`).all({ prefix }) as Array<{
					path: string;
					mtime: number;
					size: number;
				}>
			)
				.filter((row) => !row.path.slice(prefix.length).includes(sep))
				.map((row) => [row.path, row]),
		);
		const insert = db.prepare("INSERT INTO entries (text, path, entry_id, role) VALUES (?, ?, ?, ?)");
		const dropEntries = db.prepare("DELETE FROM entries WHERE path = ?");
		const upsertFile = db.prepare("INSERT OR REPLACE INTO files (path, mtime, size) VALUES (?, ?, ?)");
		let indexed = 0;
		db.exec("BEGIN");
		try {
			for (const file of files) {
				let stats: { mtimeMs: number; size: number };
				try {
					stats = statSync(file);
				} catch {
					continue; // removed while listing
				}
				const row = known.get(file);
				known.delete(file);
				if (row && row.mtime === stats.mtimeMs && row.size === stats.size) continue;
				dropEntries.run(file);
				for (const line of readFileSync(file, "utf8").split("\n")) {
					if (!line.trim()) continue;
					let entry: unknown;
					try {
						entry = JSON.parse(line);
					} catch {
						continue; // a torn last line
					}
					const found = entryText(entry);
					if (found) insert.run(found.text, file, found.id, found.role);
				}
				upsertFile.run(file, stats.mtimeMs, stats.size);
				indexed++;
			}
			for (const gone of known.keys()) {
				dropEntries.run(gone);
				db.prepare("DELETE FROM files WHERE path = ?").run(gone);
			}
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		return indexed;
	}

	search(sessionDir: string, query: string, limit = 10): SessionSearchHit[] {
		const fts = toFtsQuery(query);
		if (!fts) return [];
		this.refresh(sessionDir);
		const rows = this.open()
			.prepare(
				`SELECT path, entry_id, role, snippet(entries, 0, '[', ']', ' … ', 24) AS snippet FROM entries WHERE entries MATCH $fts AND ${UNDER_PREFIX} ORDER BY bm25(entries) LIMIT $limit`,
			)
			.all({ fts, prefix: dirPrefix(sessionDir), limit: Math.max(1, Math.min(50, Math.floor(limit))) }) as Array<{
			path: string;
			entry_id: string;
			role: string;
			snippet: string;
		}>;
		return rows.map((row) => ({
			sessionFile: row.path,
			entryId: row.entry_id,
			role: row.role,
			snippet: row.snippet,
		}));
	}

	close(): void {
		this.db?.close();
		this.db = undefined;
	}
}
