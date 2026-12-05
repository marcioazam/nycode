CREATE TABLE telemetry_metrics (interval_ms INTEGER, series_key TEXT, name TEXT, kind TEXT,
			unit TEXT, attributes TEXT, count INTEGER, sum REAL, min REAL, max REAL, PRIMARY KEY(interval_ms, series_key));

CREATE TABLE telemetry_schema (
			singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
			version INTEGER NOT NULL CHECK (version >= 0)
		) STRICT;

CREATE TABLE "telemetry_spans" (id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, parent_id TEXT, name TEXT,
			started_us INTEGER, ended_us INTEGER NOT NULL, attributes TEXT, events TEXT, links TEXT, status TEXT);

CREATE INDEX telemetry_spans_ended_us ON telemetry_spans(ended_us);

CREATE INDEX telemetry_spans_started_us ON telemetry_spans(started_us);

CREATE INDEX telemetry_spans_trace_started ON telemetry_spans(trace_id, started_us);
