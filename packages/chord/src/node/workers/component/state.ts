// The workers' state watchable: every address's `WorkerState` as JSON, published once per
// microtask turn.

import type { Context } from "../../../context/index.ts";
import { BACKGROUND_CONTEXT } from "../../../context/index.ts";
import type { JsonValue } from "../../../json.ts";
import { type Batch, Source } from "../../../state/internal.ts";
import type { WorkerState } from "../workers.ts";
import type { Routed } from "./records.ts";

/** The workers' state: a JSON watchable of every address's `WorkerState`, published once per microtask turn. */
export class WorkersState extends Source {
	readonly #addresses: ReadonlyMap<string, Routed>;
	#value: Readonly<Record<string, WorkerState>> | undefined;
	#scheduled = false;

	constructor(addresses: ReadonlyMap<string, Routed>, batch: Batch) {
		super(batch);
		this.#addresses = addresses;
	}

	get value(): JsonValue {
		this.#value ??= stateOf(this.#addresses);
		// Plain JSON: statuses, numbers and crossed errors.
		return this.#value as unknown as JsonValue;
	}

	deliver(context: Context): void {
		const value = this.value;
		this.publish(value, [["r", value]], false, context);
	}

	/** Something changed: published with the turn's other changes while someone watches or derives from it. */
	refresh(): void {
		this.#value = undefined;
		if (this.#scheduled || (!this.watched && this.dependents.size === 0)) return;
		this.#scheduled = true;
		queueMicrotask(() => {
			this.#scheduled = false;
			this.batch.within(() => this.changed(), BACKGROUND_CONTEXT);
		});
	}
}

/** Every address's state: its child's, or its failure; none for an address with neither. */
function stateOf(addresses: ReadonlyMap<string, Routed>): Record<string, WorkerState> {
	const state: Record<string, WorkerState> = {};
	for (const [key, { child, failure }] of addresses) {
		if (failure !== undefined) {
			state[key] = { status: "failed", ...failure };
		} else if (child !== undefined) {
			const { pid, startedAt } = child.process;
			const { status, incarnation } = child;
			state[key] = { status, pid, startedAt, ...(incarnation === undefined ? {} : { incarnation }) };
		}
	}
	return state;
}
