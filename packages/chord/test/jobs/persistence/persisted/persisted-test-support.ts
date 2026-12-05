// Tests of persisted jobs (slice 6b §4, D5-D8, R3): run records and state documents in the object's store, every
// transition of §4.2 across a crash (the store closed under a live host, reopened by a new one), the clean stop and
// the close writer, a seal and its retry, the restart limit and its reset, the finish failure count, a stored abort,
// deferred state.
//
// Jobs, documents, store files (removed after each test) and readers shared by the persisted job tests of this directory.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import { afterEach } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { int, local, num, obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { createHost, defineFacet, type HostError, type StoreSelf } from "../../../../src/host/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { defineJob, type JobHandle, type JobImplementation, type Outcome } from "../../../../src/jobs/index.ts";
import { openNodeSqliteDatabase } from "../../../../src/sqlite/node.ts";
import { sqliteBackend } from "../../../../src/store/backend.ts";
import { type ChordStore, openStore } from "../../../../src/store/store.ts";
import { instancesOf } from "../../../support/observation.ts";

export const attempted = instancesOf(ChordObject, "attempt");

const Progress = defineDocument("import.progress", {
	schema: obj({ done: int() }),
	version: 1,
	initial: () => ({ done: 0 }),
	persist: true,
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 8,
});

export const Import = defineJob("notes.import", importOptions());

/** `Import`'s declaration, which the other versions below change. */
export function importOptions() {
	return {
		version: 1,
		args: obj({ path: str() }),
		result: obj({ count: int() }),
		state: Progress,
		persist: { resume: "rerun" },
	} as const;
}

/** `Import` at the next version, as a deploy changes it. */
export const ImportV2 = defineJob("notes.import", { ...importOptions(), version: 2 });

/** `Import` at its version with another result schema (`num` for `int`): another fingerprint. */
export const ImportReshaped = defineJob("notes.import", { ...importOptions(), result: obj({ count: num() }) });

const Abandoned = defineJob("notes.abandoned", {
	version: 1,
	args: obj({ path: str() }),
	result: obj({ count: int() }),
	persist: { resume: "abandon" },
});

export const Store = local("notes.store", { version: 1, params: {}, members: {} });

type ImportArgs = { readonly path: string };
export type ImportResult = { readonly count: number };
export type ImportOutcome = Outcome<ImportArgs, ImportResult, { done: number }>;

let directory: string | undefined;

afterEach(async () => {
	if (directory !== undefined) await rm(directory, { recursive: true, force: true });
	directory = undefined;
});

/** A store file opened by `open()` again after each crash or close. */
export async function storeFile() {
	directory = await mkdtemp(join(tmpdir(), "chord-jobs-"));
	const path = join(directory, "store.sqlite");
	return async () => await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
}

/** What one host over the store sees of the store object's jobs. */
type Opened = {
	readonly store: ChordStore;
	readonly errors: HostError[];
	readonly imports: JobHandle<ImportArgs, ImportResult, { done: number }>;
	readonly abandoned: JobHandle<ImportArgs, ImportResult, undefined>;
	readonly finished: ImportOutcome[];
	readonly self: StoreSelf;
	/** `ref.retry()` of the store object. */
	retry(): Promise<void>;
	close(): Promise<void>;
	/** A crash: the store's backend closes under the live host, which is left behind. */
	crash(): Promise<void>;
};

/** A host over `store` serving `Store` with both jobs (`Import` or another declaration of it), `run` and `finish` given. */
export async function opened(
	store: ChordStore,
	run: JobImplementation<ImportArgs, ImportResult, { done: number }>["run"],
	finish?: (outcome: ImportOutcome) => void,
	declared: typeof Import = Import,
	telemetry?: InMemoryTelemetryContext,
): Promise<Opened> {
	const errors: HostError[] = [];
	const finished: ImportOutcome[] = [];
	const host = createHost({
		store,
		...(telemetry === undefined ? {} : { telemetry }),
		onError: (error) => errors.push(error),
		closeTimeout: 200,
	});
	let found: Pick<Opened, "imports" | "abandoned" | "self"> | undefined;
	await host.load(
		[
			{
				name: "notes",
				facet: defineFacet((h) =>
					h.serve(Store, (_, self) => {
						const imports = self.job(declared, {
							run,
							finish: async (outcome) => {
								finish?.(outcome);
								finished.push(outcome);
							},
						});
						const abandoned = self.job(Abandoned, {
							run: async () => ({ count: 0 }),
							finish: async (outcome) => void finished.push(outcome as unknown as ImportOutcome),
						});
						found = { imports, abandoned, self };
						return {};
					}),
				),
			},
		],
		context,
	);
	return {
		store,
		errors,
		finished,
		...found!,
		retry: async () => (await host.hold(Store, {}, context)).retry(),
		close: async () => {
			await host.close(context);
			await store.close(context);
		},
		crash: () => store.close(context),
	};
}

/** The stored revisions of the run state documents, in seq order: their kinds and contents. */
export async function stateRevisions(store: ChordStore): Promise<[string, unknown][]> {
	const rows = await store.read(
		(executor) =>
			executor.all<{ kind: string; content: string }>(
				`SELECT r.kind, r.content FROM chord_revisions r JOIN chord_documents d ON d.id = r.document_id
					WHERE d.namespace = 'chord.job-states' ORDER BY r.seq`,
			),
		context,
	);
	return rows.map(({ kind, content }) => [kind, JSON.parse(content)]);
}

/** Waits `ms` of real time (a drain's bound passing, a wait that must not settle). */
export function sleepMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The records the store keeps of `namespace`'s documents: their kinds and keys. */
export async function stored(store: ChordStore, namespace: string): Promise<unknown[]> {
	return store.read(
		(executor) => executor.all("SELECT kind, key FROM chord_documents WHERE namespace = ? ORDER BY id", namespace),
		context,
	);
}

/** The current record of run `id`. */
export async function record(store: ChordStore, id: string): Promise<Record<string, unknown> | undefined> {
	const row = await store.read(
		(executor) =>
			executor.get<{ content: string }>(
				`SELECT r.content FROM chord_revisions r JOIN chord_documents d ON d.id = r.document_id
					WHERE d.namespace = 'chord.jobs' AND d.key = ? ORDER BY r.seq DESC LIMIT 1`,
				id,
			),
		context,
	);
	return row === undefined ? undefined : (JSON.parse(row.content) as Record<string, unknown>);
}
