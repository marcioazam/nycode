// Documents and session helpers shared by the Session document watch tests of this directory.

import type { WatchEnd } from "@nycode/chord/watch";
import { defineDoc } from "@nycode/durable";
import { context, openTestSession } from "../../../support/session-support.ts";

export type State = { value: number; items: string[]; retained: { label: string } };

export const StateDoc = defineDoc<State>({
	checkpointWhen: () => false,
	kind: "watch.state",
	version: 1,
	scope: "session",
	initial: () => ({ value: 0, items: ["a", "b"], retained: { label: "stable" } }),
});

export type Keys = { keys: Record<string, number> };

export const KeysDoc = defineDoc<Keys>({
	checkpointWhen: () => false,
	kind: "watch.keys",
	version: 1,
	scope: "session",
	initial: () => ({ keys: {} }),
});

/** The end of `closed`, or undefined while the watch is open. */
export function endOf(watch: { readonly closed: Promise<WatchEnd> }): { readonly end: WatchEnd | undefined } {
	const settled: { end: WatchEnd | undefined } = { end: undefined };
	void watch.closed.then((end) => {
		settled.end = end;
	});
	return settled;
}

export async function createState(): Promise<ReturnType<typeof openTestSession>> {
	const harness = openTestSession();
	await harness.session.commit((tx) => tx.doc(StateDoc).then(() => undefined), context);
	return harness;
}
