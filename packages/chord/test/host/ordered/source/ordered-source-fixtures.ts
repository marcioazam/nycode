// Report listeners and a quiet owner shared by the `ordered-source` tests (split for the 800-line limit).

import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import type { OrderedOwner, RowsListener, SourceSplice } from "../../../../src/host/ordered/ordered-source.ts";
import type { Batch } from "../../../../src/state/internal.ts";
import { chordMetrics } from "../../../../src/telemetry.ts";
import { idsOf } from "../../fixtures/worlds/ordered.ts";

/** What a window was told, in order. */
export type Told =
	| { kind: "rows"; ids: string; splices: readonly SourceSplice[] | undefined }
	| { kind: "failed"; error: unknown }
	| { kind: "retired" }
	| { kind: "restarted" };

/** A window recording what it is told, and whether each call came inside a batch. */
export function listener(batch: Batch): RowsListener & { readonly told: Told[]; readonly outside: number } {
	const told: Told[] = [];
	let outside = 0;
	const check = () => {
		if (!batch.running) outside++;
	};
	return {
		told,
		get outside() {
			return outside;
		},
		sourceChanged: (rows, splices) => {
			check();
			told.push({ kind: "rows", ids: idsOf({ rows: rows as never }), splices });
		},
		sourceFailed: (error) => {
			check();
			told.push({ kind: "failed", error });
		},
		sourceRetired: () => void told.push({ kind: "retired" }),
		sourceRestarted: () => {
			check();
			told.push({ kind: "restarted" });
		},
	};
}

/** An owner reporting nothing, counting nowhere. */
export function quietOwner(batch: Batch): OrderedOwner {
	return { label: "app.early", context, metrics: chordMetrics(undefined), batch, report: () => {} };
}
