// Read-only SQLite inspection for `read` (audit finding 23), through Node's built-in node:sqlite.

/** Rows shown per page when the read has no limit. */
export const SQLITE_PAGE_ROWS = 50;
const MAX_CELL_CHARS = 200;

type Row = Record<string, unknown>;
type Statement = { all(...params: unknown[]): Row[]; get(...params: unknown[]): Row | undefined };
type Database = { prepare(sql: string): Statement; close(): void };
type SqliteModule = { DatabaseSync: new (path: string, options: { readOnly: boolean }) => Database };

/**
 * Schema and row counts of `file`, or a page of `table` (1-based `offset`, `limit` rows). The
 * database is opened read-only; node:sqlite is loaded on first use, so sessions that never read a
 * database never load it (Node 22 prints an experimental warning when it loads).
 */
export function readSqlite(file: string, table: string | undefined, offset = 1, limit = SQLITE_PAGE_ROWS): string {
	const sqlite = process.getBuiltinModule("node:sqlite") as SqliteModule | undefined;
	if (!sqlite) throw new Error("node:sqlite is not available in this Node version");
	const db = new sqlite.DatabaseSync(file, { readOnly: true });
	try {
		const tables = db
			.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
			.all() as Array<{ name: string; sql: string | null }>;
		if (table === undefined) {
			const lines = tables.map(
				(t) => `${t.name} (${count(db, t.name)} rows)\n  ${(t.sql ?? "").replace(/\s+/g, " ")}`,
			);
			return `SQLite database ${file}: ${tables.length} table(s)\n${lines.join("\n")}\n\nRead <file>:<table> for rows.`;
		}
		if (!tables.some((t) => t.name === table)) {
			throw new Error(`No table "${table}" in ${file}. Tables: ${tables.map((t) => t.name).join(", ") || "none"}`);
		}
		const total = count(db, table);
		const startRow = Math.max(1, Math.trunc(offset));
		const pageLimit = Math.max(0, Math.trunc(limit));
		const rows = db.prepare(`SELECT * FROM ${quote(table)} LIMIT ? OFFSET ?`).all(pageLimit, startRow - 1);
		const header =
			rows.length === 0
				? `${table}: 0 rows (of ${total})`
				: `${table}: rows ${startRow}-${startRow + rows.length - 1} of ${total}`;
		const body = rows.map((row) =>
			JSON.stringify(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, cell(v)]))),
		);
		const more =
			rows.length > 0 && startRow - 1 + rows.length < total
				? `\n[Use offset=${startRow + rows.length} to continue.]`
				: "";
		return body.length > 0 ? `${header}\n${body.join("\n")}${more}` : `${header}${more}`;
	} finally {
		db.close();
	}
}

function count(db: Database, table: string): number {
	return Number(db.prepare(`SELECT count(*) AS n FROM ${quote(table)}`).get()?.n ?? 0);
}

// The table name comes from sqlite_schema, but it is still quoted as an identifier.
function quote(identifier: string): string {
	return `"${identifier.replace(/"/g, '""')}"`;
}

function cell(value: unknown): unknown {
	if (value instanceof Uint8Array) return `<blob ${value.length} bytes>`;
	if (typeof value === "bigint") return value.toString();
	if (typeof value === "string" && value.length > MAX_CELL_CHARS) return `${value.slice(0, MAX_CELL_CHARS)}…`;
	return value;
}
