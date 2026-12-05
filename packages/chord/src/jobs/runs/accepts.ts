// Whether the current code takes a run (slice 7b §8): of its version and fingerprint, or of an older version its
// `accepts` maps forwards — and the run's args and outcome as the code of a version takes them, mapped forwards once
// per run and version, its state document migrated to the current state definition.

import type { Context } from "../../context/index.ts";
import type { JsonValue } from "../../json.ts";
import type { JobDefinition } from "../definition.ts";
import type { RunStates } from "../persistence/run-states.ts";
import type { AnyOutcome, JobRun } from "./run.ts";

/**
 * Whether the code of `definition` takes `run`: of its version and fingerprint, or of an older version its `accepts`
 * maps forwards; a newer one (a rollback) or an older one without an adapter is not (`blocked { version }`).
 */
export function takes(run: JobRun, definition: JobDefinition<unknown, unknown, unknown>): boolean {
	if (run.version === definition.version) return run.fingerprint === definition.fingerprint;
	return run.version < definition.version && definition.accepts[run.version] !== undefined;
}

/**
 * `run`'s args as the code of `definition` takes them (the current code's, or an invoking attempt's own): mapped
 * forwards once per run and version when older.
 */
export function argsOf(run: JobRun, definition: JobDefinition<unknown, unknown, unknown>): JsonValue {
	if (run.version === definition.version) return run.args;
	const mapped = run.mapped;
	if (mapped !== undefined && mapped.version === definition.version) return mapped.args;
	// `takes` found the adapter; its result is the current args (the provider's mapping, not validated).
	const args = definition.accepts[run.version]!.args(run.args as never) as JsonValue;
	run.mapped = { version: definition.version, args };
	return args;
}

/**
 * `run`'s outcome as the code of `definition`'s `finish` gets it: an older run's args and result mapped forwards
 * (once per run), its state document migrated to the current state definition.
 */
export function outcomeOf(
	run: JobRun,
	definition: JobDefinition<unknown, unknown, unknown>,
	states: RunStates | undefined,
	context: Context,
): AnyOutcome {
	const outcome = run.outcome!;
	if (run.version === definition.version) return outcome;
	const args = argsOf(run, definition);
	const mapped = run.mapped!;
	if (mapped.outcome !== undefined) return mapped.outcome;
	const result =
		outcome.kind === "done"
			? { kind: "done" as const, result: definition.accepts[run.version]!.result(outcome.result as never) }
			: { kind: "failed" as const, error: outcome.error };
	const state = states?.migrated(run.id, context) ?? outcome.state;
	mapped.outcome = { id: outcome.id, args, state, ...result };
	return mapped.outcome;
}
