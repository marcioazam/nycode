// The storage conformance suite run against SqliteStorage, fresh and across reopen.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerStorageConformance } from "@nycode/durable/testing";
import { describe, expect, it } from "vitest";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { ReopeningStorage } from "../../reopening-storage.ts";
import { context, createSqliteStorage } from "./storage-test-support.ts";

registerStorageConformance({ describe, expect, it }, "SqliteStorage", async (use) =>
	use((await createSqliteStorage()).storage),
);

registerStorageConformance({ describe, expect, it }, "SqliteStorage across reopen", async (use) => {
	const directory = await mkdtemp(join(tmpdir(), "nycode-durable-sqlite-conformance-"));
	const path = join(directory, "storage.sqlite");
	const created = await openNodeSqliteStorage(path);
	await created.close(context);
	const storage = new ReopeningStorage(await openNodeSqliteStorage(path), () => openNodeSqliteStorage(path));
	try {
		await use(storage);
	} finally {
		await storage.close(context);
		await rm(directory, { recursive: true, force: true });
	}
});
