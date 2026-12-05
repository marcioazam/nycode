// The session example's `say` under concurrent calls: each call numbers its message inside the transaction that
// writes it, so two calls made together cannot both read the same count and overwrite each other's row.
// Run from packages/chord:
//   node ../../node_modules/vitest/dist/cli.js --run test/examples/60-session-sync/session.test.ts
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { openStore, sqliteBackend } from "../../../src/store/index.ts";
import { withSession } from "./session.ts";

describe("the session example's say", () => {
	it("keeps every message of concurrent calls", async () => {
		const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context);
		try {
			await withSession(store, async (session) => {
				await Promise.all(
					Array.from({ length: 10 }, (_, n) => session.say({ role: "user", text: `message ${n}` }, context)),
				);
				// Ten concurrent calls, ten rows: a number taken outside the transaction is the same for every call,
				// and each put overwrites the row before it.
				expect(await session.transcript({}, context)).toHaveLength(10);
			});
		} finally {
			await store.close(context);
		}
	});
});
