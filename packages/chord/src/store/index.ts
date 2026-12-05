// The store for apps: opening it over a backend, tables with their queries, writes and migrations, export and
// import of archives (with their JSONL encoding), a host's data (export, import, delete), the outbox, text order;
// cached tables (their spec and read types, ERNDL-1354; the index forms are the contracts').

export type { ArchiveManifest, ArchivePart } from "./archive/archive.ts";
export {
	exportHostData,
	type HostArchive,
	type HostDataCounts,
	type HostImportOptions,
	readHostArchive,
} from "./archive/host-data.ts";
export { importStore } from "./archive/import.ts";
export { decodeJsonl, encodeJsonl } from "./archive/jsonl.ts";
export { type Backend, sqliteBackend } from "./backend.ts";
export type { CachedRow, RowKey } from "./cache/cache-index.ts";
export type { CachedChange, CachedIndex, CachedOrdered, CachedRead, CachedTable } from "./cache/handle.ts";
export type {
	CachedRowOf,
	CachedTableOf,
	CacheSpec,
	ExactlyTheSchema,
	FitsExactly,
	MappedSpec,
	MappedTableOf,
} from "./cache/spec.ts";
export type { CheckRead, CheckResult, FactRead } from "./cache-commits/cache-check.ts";
export type { CommitChanges } from "./cache-commits/cache-commit.ts";
export { type ColumnSet, type ColumnSetOptions, defineColumns } from "./columns/column-set.ts";
export type { Columns, PutRowOf, RowOf } from "./columns/columns.ts";
export { type HostColumnSchema, host } from "./columns/host-column.ts";
export { type JsonColumnOptions, type JsonColumnSchema, json } from "./columns/json-column.ts";
export { compareText } from "./columns/text.ts";
export type { Outbox, OutboxCommit } from "./commits/outbox.ts";
export type { StoreWrite } from "./commits/writes.ts";
export {
	add,
	and,
	type ColumnRef,
	type Condition,
	coalesce,
	compile,
	concat,
	type Expression,
	eq,
	exists,
	existsNode,
	gt,
	gte,
	inArray,
	isNull,
	lt,
	lte,
	type Match,
	max,
	min,
	ne,
	not,
	or,
	prefix,
	replacePrefix,
	type SetOf,
	sub,
	type WhereNode,
	when,
} from "./expression/expression.ts";
export { type ColumnRefs, type Query, query } from "./queries/query.ts";
export { openStore, type Store, type StoreOptions } from "./store.ts";
export { defineTable, type KeyOf, type TableDefinition, type TableOptions } from "./tables/table.ts";
export {
	type AddedColumn,
	type EvolveOptions,
	evolveTable,
	type PatchOf,
	type TableEditor,
	type TableTailEditor,
} from "./tables/table-evolve.ts";
export type { Page, PageOptions, Table, TableOf } from "./tables/table-handle.ts";
