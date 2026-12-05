// Tests of the store's SQL schema (src/store/schema.ts): the DDL its migrations build, pinned to a committed baseline.

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { openNodeSqliteDatabase } from "../../src/sqlite/node.ts";
import { applyStoreSchema } from "../../src/store/schema.ts";
import { dumpSchemaDdl } from "../sqlite/fake-durable-object-storage.ts";

describe("store schema baseline", () => {
	it("builds exactly the committed DDL (schema-baseline.sql)", async () => {
		const db = await openNodeSqliteDatabase(":memory:");
		try {
			await applyStoreSchema(db);
			// A schema change must update the baseline in the same change (ZCode audit finding 21).
			const baseline = await readFile(new URL("./schema-baseline.sql", import.meta.url), "utf8");
			expect(await dumpSchemaDdl(db)).toBe(baseline.replace(/\r\n/g, "\n"));
		} finally {
			await db.close();
		}
	});
});
