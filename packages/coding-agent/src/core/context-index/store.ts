// The session's index of large tool output (experimental.contextIndex): each indexed output gets a handle, is cut into
// chunks of at most 4 KiB on line boundaries and stored in two SQLite FTS5 tables, one stemmed (porter) and one
// trigram (substrings, identifiers, typos), whose ranks are fused (RRF, 1 / (60 + rank)). In memory, per session:
// nothing is written to disk and closing the session drops it. node:sqlite loads on the first output indexed.
import type { DatabaseSync } from "node:sqlite";

export const CHUNK_BYTES = 4096;
const RRF_K = 60;

/** One ranked chunk. */
export interface ContextHit {
	readonly handle: string;
	readonly source: string;
	readonly chunk: number;
	readonly text: string;
}

function utf8CodePointBytes(codePoint: number): number {
	if (codePoint <= 0x7f) return 1;
	if (codePoint <= 0x7ff) return 2;
	if (codePoint <= 0xffff) return 3;
	return 4;
}

function splitLineByBytes(line: string, max: number): string[] {
	const parts: string[] = [];
	let start = 0;
	let bytes = 0;
	let i = 0;
	while (i < line.length) {
		const codePoint = line.codePointAt(i) ?? 0;
		const charUnits = codePoint > 0xffff ? 2 : 1;
		const charBytes = utf8CodePointBytes(codePoint);
		if (bytes > 0 && bytes + charBytes > max) {
			parts.push(line.slice(start, i));
			start = i;
			bytes = 0;
		}
		bytes += charBytes;
		i += charUnits;
		// Guarantee forward progress even when a single code point exceeds `max`.
		if (bytes >= max && i < line.length) {
			parts.push(line.slice(start, i));
			start = i;
			bytes = 0;
		}
	}
	if (start < line.length) parts.push(line.slice(start));
	return parts;
}

/** Chunks of at most `max` bytes, cut at line ends (a longer line is cut at code-point boundaries). */
export function chunkText(text: string, max = CHUNK_BYTES): string[] {
	const cap = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : CHUNK_BYTES;
	const chunks: string[] = [];
	let current = "";
	for (const line of text.split("\n")) {
		const piece = current ? `${current}\n${line}` : line;
		if (Buffer.byteLength(piece) <= cap) {
			current = piece;
			continue;
		}
		if (current) chunks.push(current);
		if (Buffer.byteLength(line) <= cap) {
			current = line;
			continue;
		}
		const parts = splitLineByBytes(line, cap);
		const last = parts.pop() ?? "";
		chunks.push(...parts);
		current = last;
	}
	if (current) chunks.push(current);
	return chunks;
}

/** An FTS5 OR query of the words (quoted, so punctuation is never syntax); the trigram one keeps words of 3+ chars. */
function ftsQuery(text: string, minLength: number): string {
	return text
		.split(/[^\p{L}\p{N}_]+/u)
		.filter((w) => w.length >= minLength)
		.slice(0, 24)
		.map((w) => `"${w.replaceAll('"', '""')}"`)
		.join(" OR ");
}

export class ContextIndex {
	private db: DatabaseSync | undefined;
	private handles = 0;

	/** How many outputs are indexed. */
	get size(): number {
		return this.handles;
	}

	private open(): DatabaseSync {
		if (this.db) return this.db;
		const sqlite = process.getBuiltinModule("node:sqlite");
		// Feature detection: runtimes without node:sqlite (the Bun standalone binary) return undefined.
		if (!sqlite) throw new Error("context index needs the node:sqlite module (Node 22.13 or later)");
		const db = new sqlite.DatabaseSync(":memory:");
		db.exec(`CREATE VIRTUAL TABLE chunks USING fts5(handle UNINDEXED, source UNINDEXED, idx UNINDEXED, body,
			tokenize = 'porter unicode61 remove_diacritics 2');
			CREATE VIRTUAL TABLE chunks_tri USING fts5(handle UNINDEXED, idx UNINDEXED, body, tokenize = 'trigram');`);
		this.db = db;
		return db;
	}

	/** Indexes `text` from `source` (the tool) and returns its handle. */
	add(source: string, text: string): string {
		const db = this.open();
		const handle = `ctx-${++this.handles}`;
		const insert = db.prepare("INSERT INTO chunks (handle, source, idx, body) VALUES (?, ?, ?, ?)");
		const insertTri = db.prepare("INSERT INTO chunks_tri (handle, idx, body) VALUES (?, ?, ?)");
		for (const [i, chunk] of chunkText(text).entries()) {
			insert.run(handle, source, i, chunk);
			insertTri.run(handle, i, chunk);
		}
		return handle;
	}

	/** The chunks best matching `query` (both tables, fused), within one handle when given. */
	search(query: string, options: { handle?: string; limit?: number } = {}): ContextHit[] {
		if (!this.db) return [];
		const limit = options.limit ?? 8;
		if (limit <= 0) return [];
		const scores = new Map<string, { score: number; handle: string; chunk: number }>();
		const rank = (table: "chunks" | "chunks_tri", match: string) => {
			if (!match) return;
			const where = options.handle ? "AND handle = ?" : "";
			const rows = this.db
				?.prepare(`SELECT handle, idx FROM ${table} WHERE ${table} MATCH ? ${where} ORDER BY rank LIMIT 50`)
				.all(...(options.handle ? [match, options.handle] : [match])) as Array<{ handle: string; idx: number }>;
			for (const [position, row] of (rows ?? []).entries()) {
				const key = `${row.handle}:${row.idx}`;
				const current = scores.get(key) ?? { score: 0, handle: row.handle, chunk: Number(row.idx) };
				current.score += 1 / (RRF_K + position + 1);
				scores.set(key, current);
			}
		};
		rank("chunks", ftsQuery(query, 1));
		rank("chunks_tri", ftsQuery(query, 3));
		const best = [...scores.values()].sort((a, b) => b.score - a.score).slice(0, limit);
		const get = this.db.prepare("SELECT source, body FROM chunks WHERE handle = ? AND idx = ?");
		return best.map(({ handle, chunk }) => {
			const row = get.get(handle, chunk) as { source: string; body: string };
			return { handle, source: row.source, chunk, text: row.body };
		});
	}

	/** Drops the index (session end). */
	close(): void {
		this.db?.close();
		this.db = undefined;
		this.handles = 0;
	}
}
