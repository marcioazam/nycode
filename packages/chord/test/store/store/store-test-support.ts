// The store (slice 6a §2, §3, slice 6b §1): opening, the commit step, refusals and unknown outcomes (D4), the id
// allocator (D3), one host per store (rule 7), close, a commit series, group commit.
//
// Addresses, tables, stores (files removed after each test) and writes shared by the ChordStore tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, str } from "../../../src/contracts/index.ts";
import { openNodeSqliteDatabase } from "../../../src/sqlite/node.ts";
import { sqliteBackend } from "../../../src/store/backend.ts";
import type { StagedWrite } from "../../../src/store/commit-step/step.ts";
import { createDocument } from "../../../src/store/engine.ts";
import { type ChordStore, openStore } from "../../../src/store/store.ts";
import { defineTable } from "../../../src/store/tables/table.ts";

export const ADDRESS = { namespace: "chord", owner: "app.store", kind: "notes", key: "" };
export const BASE = { version: 1, fingerprint: "0000000000000000", value: { n: 0 } };

/** A table a series creates. */
export const Edits = defineTable("edits", { version: 1, columns: { id: str(), at: int() }, key: ["id"] });
export const TABLE = "app.store:edits";

/** A store on a fresh `:memory:` database, as Chord's layers see it. */
export async function memoryStore(options?: { readonly outbox?: boolean }): Promise<ChordStore> {
	return await openStore(sqliteBackend(await openNodeSqliteDatabase(":memory:")), context, options);
}

/** A fence that admits and records what it adopted. */
export function recording(adopted: [number, readonly number[]][] = []) {
	return {
		adopted,
		fence: { admit: () => true, adopt: (seq: number, ids: readonly number[]) => void adopted.push([seq, ids]) },
	};
}

/** Creates the singleton at `ADDRESS` and resolves with its id. */
export async function created(store: ChordStore): Promise<number> {
	const { adopted, fence } = recording();
	await store.commit([createDocument(ADDRESS, BASE, JSON.stringify(BASE.value))], fence, context);
	return adopted[0]![1][0]!;
}

/** A staged write whose step fails in the backend: its own code throws, a refusal. */
export const BROKEN: StagedWrite = {
	order: "write",
	apply: (step) =>
		step.run("INSERT INTO no_such_table VALUES (1)").then(() => [{ kind: "document.retire", id: 0, revision: 0 }]),
};

let directory: string | undefined;

afterEach(async () => {
	if (directory !== undefined) await rm(directory, { recursive: true, force: true });
	directory = undefined;
});

/** A new store file in a temporary directory, removed after the test. */
export async function storePath(): Promise<string> {
	directory = await mkdtemp(join(tmpdir(), "chord-store-"));
	return join(directory, "store.sqlite");
}
