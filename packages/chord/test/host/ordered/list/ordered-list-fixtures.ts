// The world shared by the `ordered-list` tests (split for the 800-line limit).

import { orderedWorld, Runtime, rowsOf } from "../../fixtures/worlds/ordered.ts";

/** A world of one group "g" over `rows`, pages of `first`. */
export async function world(rows: string, first: number) {
	const runtime = new Runtime(rowsOf(rows));
	const runtimes = new Map([["g", runtime]]);
	return { runtime, runtimes, ...(await orderedWorld(runtimes, first)) };
}
