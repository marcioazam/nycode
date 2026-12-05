// A change of a job's records (D6, D7, the finish failure count): created, updated, its outcome recorded, blocked,
// unblocked (a reload's retry), deleted or dropped — staged in a transaction of the object's line, adopted in its
// commit step, and the stored fields a change writes for a persisted job.

import type { Staged } from "../../documents/internal.ts";
import type { StoredFields } from "../persistence/stored.ts";
import type { AnyOutcome, BlockedReason, JobRun, Phase } from "./run.ts";

/** What a change sets on a run's record besides its phase transitions below (D6, D7, the finish failure count). */
export type RunFields = {
	readonly phase?: Phase;
	readonly restarts?: number;
	readonly finishFailures?: number;
	readonly abortMarked?: true;
};

/** A change of the records, staged in a transaction and adopted in its commit step. */
export type RecordChange =
	| { readonly kind: "create"; readonly run: JobRun }
	| { readonly kind: "update"; readonly run: JobRun; readonly fields: RunFields }
	| { readonly kind: "outcome"; readonly run: JobRun; readonly outcome: AnyOutcome }
	| { readonly kind: "block"; readonly run: JobRun; readonly reason: BlockedReason }
	/** A blocked run is retried (a reload): back to `phase` (finishing with its outcome, or to be invoked). */
	| { readonly kind: "unblock"; readonly run: JobRun; readonly phase: Phase }
	| { readonly kind: "delete"; readonly run: JobRun }
	| { readonly kind: "drop"; readonly run: JobRun };

/** What a commit step adopts of the records: a change, or a loaded run taken into memory as stored. */
export type Adopted = RecordChange | { readonly kind: "restore"; readonly run: JobRun };

/** One transaction's changes of one job: the runs it started (dedupe, concurrency) and whose finish it is. */
export type Staging = Staged & {
	readonly started: JobRun[];
	readonly changes: Adopted[];
	/** What the transaction's store writes leave in memory, adopted with the changes. */
	readonly adopts: (() => void)[];
	finishing: JobRun | undefined;
};

/** The record fields a change writes, its phase transitions included. */
export function recordFields(change: Exclude<RecordChange, { kind: "delete" | "drop" }>): StoredFields {
	switch (change.kind) {
		case "create":
			return {};
		case "update":
			return change.fields;
		case "outcome":
			return { phase: "finishing", outcome: change.outcome };
		case "block":
			return { phase: "blocked", blocked: change.reason };
		case "unblock":
			return { phase: change.phase, blocked: undefined, finishFailures: 0 };
	}
}
