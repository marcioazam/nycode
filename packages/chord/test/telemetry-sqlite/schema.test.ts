// Tests of the SQLite telemetry store's schema (src/telemetry-sqlite/schema.ts): the DDL its migrations build, pinned
// to a committed baseline.

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { openNodeSqliteDatabase } from "../../src/sqlite/node.ts";
import { migrateTelemetryStore } from "../../src/telemetry-sqlite/schema.ts";
import { dumpSchemaDdl } from "../sqlite/fake-durable-object-storage.ts";

describe("telemetry store schema baseline", () => {
	it("builds exactly the committed DDL (schema-baseline.sql)", async () => {
		const db = await openNodeSqliteDatabase(":memory:");
		try {
			await migrateTelemetryStore(db);
			// A schema change must update the baseline in the same change (ZCode audit finding 21).
			const baseline = await readFile(new URL("./schema-baseline.sql", import.meta.url), "utf8");
			expect(await dumpSchemaDdl(db)).toBe(baseline.replace(/\r\n/g, "\n"));
		} finally {
			await db.close();
		}
	});
});
