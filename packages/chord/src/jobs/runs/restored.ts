// Restoring a persisted job's runs at its load (slice 6b §4.2, D6): each record read into its run — a record of
// another version or fingerprint blocked `version` as stored, its state document only found, never decoded — and the
// activation change the restore writes (a crash counted, at the limit its outcome; a stopped or pending one pending
// again), plus the state document read when a reload's code takes a blocked run again.

import type { Context } from "../../context/index.ts";
import type { JobDefinition } from "../definition.ts";
import type { LoadedRecord, PersistedRuns } from "../persistence/persisted.ts";
import type { RunStates } from "../persistence/run-states.ts";
import { outcomeOf } from "../persistence/stored.ts";
import type { RecordChange } from "./changes.ts";
import { JobRun } from "./run.ts";

/** A loaded run and the change its activation writes, if any. */
export type Restored = { readonly run: JobRun; readonly change: RecordChange | undefined };

/** A persisted run cut off this many times in a row ends `restart_limit` (D6, Durable's limit). */
const RESTART_LIMIT = 5;

/**
 * The run a loaded record stands for and the change its activation writes (D6): a record of another version or
 * fingerprint blocked as stored (its state document only found, never decoded: slice 7 maps it); otherwise its state
 * document read and decoded (migrated), pinned while it is unsettled, a crash counted, at the limit its outcome,
 * marked resuming unless blocked or finishing.
 */
export async function restoredRun(
	loaded: LoadedRecord,
	definition: JobDefinition<unknown, unknown, unknown>,
	states: RunStates | undefined,
	persisted: PersistedRuns,
	context: Context,
): Promise<Restored> {
	const { id, record } = loaded;
	const run = new JobRun(id, record.version, record.fingerprint, record.key, record.args, record.phase, record.trace);
	run.restarts = record.restarts;
	run.finishFailures = record.finishFailures;
	run.abortMarked = record.abort === true;
	if (record.version !== definition.version || record.fingerprint !== definition.fingerprint) {
		run.phase = "blocked";
		run.blocked = "version";
		// What the record says, for the reload that brings its version (`retryBlocked`).
		run.blockedPhase = record.phase;
		if (record.outcome !== undefined) run.outcome = outcomeOf(record.outcome, id, record.args, undefined);
		// What is stored of its state (also when this version declares none), so an abort drops it with the record.
		await persisted.findBlockedState(id, context);
		return { run, change: undefined };
	}
	const document = await states?.persistence.read(id, context);
	if (document !== undefined) {
		const { value, stored } = states!.persistence.decode(document, states!.definition.current, context);
		states!.create(id, value, stored);
	}
	if (record.outcome !== undefined) run.outcome = outcomeOf(record.outcome, id, record.args, states?.value(id));
	run.blocked = record.blocked;
	switch (record.phase) {
		case "running": {
			const restarts = record.restarts + 1;
			run.resuming = true;
			if (restarts < RESTART_LIMIT) {
				return { run, change: { kind: "update", run, fields: { phase: "pending", restarts } } };
			}
			run.restarts = restarts;
			const outcome = {
				id: run.id,
				args: run.args,
				state: states?.value(run.id),
				kind: "failed" as const,
				error: { kind: "restart_limit" as const, restarts },
			};
			return { run, change: { kind: "outcome", run, outcome } };
		}
		case "stopped":
			run.resuming = true;
			return { run, change: { kind: "update", run, fields: { phase: "pending" } } };
		case "pending":
			run.resuming = true;
			return { run, change: undefined };
		default:
			return { run, change: undefined };
	}
}

/** Reads and decodes the state document of a persisted run blocked at its load, now that the code takes it. */
export async function readBlockedState(
	run: JobRun,
	states: RunStates | undefined,
	persisted: PersistedRuns | undefined,
	context: Context,
): Promise<void> {
	// Only a persisted run is blocked at its load (`blockedPhase`); an in-memory one never reaches here.
	persisted?.forgetBlockedState(run.id);
	if (states === undefined) return;
	const document = await states.persistence.read(run.id, context);
	if (document === undefined) return;
	const { value, stored } = states.persistence.decode(document, states.definition.current, context);
	states.create(run.id, value, stored);
	if (run.outcome !== undefined) run.outcome = { ...run.outcome, state: value };
}
