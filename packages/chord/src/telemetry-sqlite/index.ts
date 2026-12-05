// The SQLite telemetry store (`@nycode/chord/telemetry-sqlite`, decision "Telemetry store", §29): a recorder
// (`TelemetryRecorder`) whose batches are written every second, settled spans one row each (events and links inline,
// times in microseconds) and metrics per series per 10 s, bounded by retention and physical byte budget with incremental
// vacuum and passive WAL checkpoints; spans and metrics other processes recorded join the same batches (`ingest`, never
// overwriting a stored span); and the `TelemetryStore` reads over it.

import type {
	StoredMetric,
	StoredSpan,
	TelemetryContext,
	TelemetryMetrics,
	TelemetryPropagation,
	TelemetryStore,
} from "@nycode/telemetry";
import type { SqliteDatabase, SqliteExecutor } from "../sqlite/index.ts";
import { seriesKey, sortedAttributes, type TelemetryBatch, TelemetryRecorder } from "../telemetry-ingest/recorder.ts";
import { migrateTelemetryStore } from "./schema.ts";
import { findMetrics, findTraces, getTrace } from "./store.ts";

export type { TelemetryBatch } from "../telemetry-ingest/recorder.ts";

/** Configuration options for `createSqliteTelemetry`. */
export interface SqliteTelemetryOptions {
	/** Retain seven days by default. Cleanup runs in the flush transaction. */
	readonly retentionMs?: number;
	/** Settled spans awaiting commit, including the in-flight batch. Defaults to 10,000.
	 * Also bounds pending metric interval/series pairs independently. */
	readonly maxQueuedSpans?: number;
	/** Physical database budget in bytes (`(page_count - freelist_count) * page_size`). Defaults to 64 MiB. */
	readonly maxBytes?: number;
}

/** Buffered SQLite telemetry recorder and queryable trace/metric store. */
export interface SqliteTelemetry extends TelemetryContext, TelemetryStore {
	readonly metrics: TelemetryMetrics;
	readonly propagation: TelemetryPropagation;
	readonly droppedSpans: number;
	readonly droppedMeasurements: number;
	/**
	 * Queues finished spans and metric rows another process recorded, written with the next flush (a span whose id is
	 * stored already is kept as it was); within the queue's bound, the rest dropped and counted. Returns how many
	 * spans it queued. Callers check what they pass: the store writes it as it is.
	 */
	ingest(batch: TelemetryBatch): number;
	/** Persist settled spans and completed ten-second metric intervals. */
	flush(): Promise<void>;
	/** Stop recording and drain, including partial metric intervals. Does not close the database. */
	close(): Promise<void>;
}

type JournalKind = "wal" | "other";

type DrainMode = "settled" | "closing";

type StoreConfig = {
	readonly retention: number;
	readonly capacity: number;
	readonly maxBytes: number;
	readonly journal: JournalKind;
};

const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CAPACITY = 10_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

/** Portable, buffered SQLite recorder. Recording never performs SQL; flush runs every second.
 * Only settled spans are stored, their times in microseconds (`telemetryNow`). Metrics aggregate count/sum/min/max per
 * ten-second interval. A store of an older version in `db` is migrated (version 2: span times from milliseconds to
 * microseconds, rows kept). A write failure permanently stops recording and is reported by flush and close. */
export async function createSqliteTelemetry(
	db: SqliteDatabase,
	options: SqliteTelemetryOptions = {},
): Promise<SqliteTelemetry> {
	const retention = options.retentionMs ?? DEFAULT_RETENTION_MS;
	const capacity = options.maxQueuedSpans ?? DEFAULT_CAPACITY;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	await migrateTelemetryStore(db);
	const journal = await detectJournalKind(db);
	return new Store(db, { retention, capacity, maxBytes, journal });
}

async function detectJournalKind(db: SqliteDatabase): Promise<JournalKind> {
	const row = await db.get<{ readonly journal_mode?: string }>("PRAGMA journal_mode").catch(() => undefined);
	return row?.journal_mode?.toLowerCase() === "wal" ? "wal" : "other";
}

const MAX_VACUUM_PAGES = 1_024;

class Store implements SqliteTelemetry {
	readonly #recorder: TelemetryRecorder;
	readonly #db: SqliteDatabase;
	readonly #retention: number;
	readonly #maxBytes: number;
	readonly #journal: JournalKind;
	readonly #timer: ReturnType<typeof setInterval>;
	#failed = false;
	#failure: unknown;
	#writing: Promise<void> | undefined;
	#closing: Promise<void> | undefined;

	constructor(db: SqliteDatabase, config: StoreConfig) {
		this.#db = db;
		this.#retention = config.retention;
		this.#maxBytes = config.maxBytes;
		this.#journal = config.journal;
		const scope = crypto.randomUUID();
		this.#recorder = new TelemetryRecorder(() => scope, config.capacity);
		this.#timer = setInterval(() => {
			if (!this.#writing) void this.flush().catch(() => {});
		}, 1000);
		this.#timer.unref?.();
	}

	get metrics(): TelemetryMetrics {
		return this.#recorder.metrics;
	}

	get propagation(): TelemetryPropagation {
		return this.#recorder;
	}

	get droppedSpans(): number {
		return this.#recorder.droppedSpans;
	}

	get droppedMeasurements(): number {
		return this.#recorder.droppedMeasurements;
	}

	readonly startSpan: TelemetryContext["startSpan"] = (options, callback) =>
		this.#recorder.startSpan(options, callback);

	ingest(batch: TelemetryBatch): number {
		return this.#recorder.ingest(batch);
	}

	/** Readers use committed rows only; flush first to include newly settled spans. */
	readonly getTrace: TelemetryStore["getTrace"] = (traceId) => getTrace(this.#db, traceId);
	readonly findTraces: TelemetryStore["findTraces"] = (query) => findTraces(this.#db, query);
	readonly findMetrics: TelemetryStore["findMetrics"] = (query) => findMetrics(this.#db, query);

	flush(): Promise<void> {
		return this.#closing ?? this.#drain("settled");
	}

	close(): Promise<void> {
		if (!this.#closing) {
			this.#recorder.stop("keep");
			clearInterval(this.#timer);
			this.#closing = this.#drain("closing");
		}
		return this.#closing;
	}

	async #drain(mode: DrainMode): Promise<void> {
		while (this.#writing) await this.#writing;
		if (this.#failed) throw this.#failure;
		const batch = this.#recorder.take(mode === "closing");
		this.#writing = Promise.resolve()
			.then(async () => {
				await this.#db.transaction(async (tx) => {
					for (const span of batch.spans) await writeSpan(tx, span);
					for (const metric of batch.metrics) await writeMetric(tx, metric);
					const cutoff = Date.now() - this.#retention;
					await tx.run("DELETE FROM telemetry_spans WHERE ended_us < ?", cutoff * 1000);
					await tx.run("DELETE FROM telemetry_metrics WHERE interval_ms < ?", cutoff);
					const freelistPages = await enforceByteBudget(tx, this.#maxBytes);
					if (freelistPages > 0) {
						await tx.exec(`PRAGMA incremental_vacuum(${Math.min(freelistPages, MAX_VACUUM_PAGES)})`);
					}
				});
				// SQLite forbids `wal_checkpoint` inside an open transaction; passive checkpointing never blocks readers.
				if (this.#journal === "wal") await this.#db.exec("PRAGMA wal_checkpoint(PASSIVE)");
			})
			.catch((error: unknown) => {
				this.#failed = true;
				this.#failure = error;
				this.#recorder.stop("discard");
				clearInterval(this.#timer);
				throw error;
			})
			.finally(() => {
				this.#writing = undefined;
				this.#recorder.release();
			});
		await this.#writing;
	}
}

/** `ms` in whole microseconds, as the store keeps span times. */
function micros(ms: number): number {
	return Math.round(ms * 1000);
}

/** Writes `span`, unless a span of its id is stored already (an ingested span never replaces one). */
function writeSpan(tx: SqliteExecutor, span: StoredSpan): Promise<void> {
	return tx.run(
		"INSERT OR IGNORE INTO telemetry_spans VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		span.id,
		span.traceId,
		span.parentId ?? null,
		span.name,
		micros(span.startedMs),
		micros(span.endedMs),
		JSON.stringify(span.attributes),
		JSON.stringify(span.events.map(({ name, timeMs, attributes }) => ({ name, time_ms: timeMs, attributes }))),
		JSON.stringify(
			span.links.map(({ traceId, spanId, attributes }) => ({ trace_id: traceId, span_id: spanId, attributes })),
		),
		JSON.stringify(span.status),
	);
}

/** Adds `metric` to its series' row of its interval. */
function writeMetric(tx: SqliteExecutor, metric: StoredMetric): Promise<void> {
	return tx.run(
		`INSERT INTO telemetry_metrics VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(interval_ms, series_key) DO UPDATE SET count = count + excluded.count,
		sum = sum + excluded.sum, min = min(min, excluded.min), max = max(max, excluded.max)`,
		metric.intervalMs,
		seriesKey(metric),
		metric.name,
		metric.kind,
		metric.unit ?? null,
		JSON.stringify(sortedAttributes(metric.attributes)),
		metric.count,
		metric.sum,
		metric.min,
		metric.max,
	);
}

const PRUNE_BATCH_ROWS = 16;

async function enforceByteBudget(tx: SqliteExecutor, maxBytes: number): Promise<number> {
	let usage = await databaseUsage(tx);
	while (usage.usedBytes > maxBytes) {
		const deleted = await deleteOldestBatch(tx);
		if (deleted === 0) break;
		usage = await databaseUsage(tx);
	}
	return usage.freelistPages;
}

async function deleteOldestBatch(tx: SqliteExecutor): Promise<number> {
	const oldestSpan = await tx.get<{ readonly ended_us: number }>(
		"SELECT ended_us FROM telemetry_spans ORDER BY ended_us ASC LIMIT 1",
	);
	const oldestMetric = await tx.get<{ readonly interval_ms: number }>(
		"SELECT interval_ms FROM telemetry_metrics ORDER BY interval_ms ASC LIMIT 1",
	);
	if (oldestSpan === undefined && oldestMetric === undefined) return 0;
	if (
		oldestSpan !== undefined &&
		(oldestMetric === undefined || oldestSpan.ended_us <= oldestMetric.interval_ms * 1000)
	) {
		return tx.runCounted(
			"DELETE FROM telemetry_spans WHERE id IN (SELECT id FROM telemetry_spans ORDER BY ended_us ASC LIMIT ?)",
			PRUNE_BATCH_ROWS,
		);
	}
	return tx.runCounted(
		"DELETE FROM telemetry_metrics WHERE rowid IN (SELECT rowid FROM telemetry_metrics ORDER BY interval_ms ASC, series_key ASC LIMIT ?)",
		PRUNE_BATCH_ROWS,
	);
}

async function databaseUsage(
	tx: SqliteExecutor,
): Promise<{ readonly usedBytes: number; readonly freelistPages: number }> {
	const pageCount = (await tx.get<{ readonly page_count: number }>("PRAGMA page_count"))?.page_count ?? 0;
	const freelistPages =
		(await tx.get<{ readonly freelist_count: number }>("PRAGMA freelist_count"))?.freelist_count ?? 0;
	const pageSize = (await tx.get<{ readonly page_size: number }>("PRAGMA page_size"))?.page_size ?? 4096;
	return {
		usedBytes: Math.max(0, pageCount - freelistPages) * pageSize,
		freelistPages,
	};
}
