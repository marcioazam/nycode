// U01-AS-01: a manual compaction that finishes late must not clear the abort controller of the one that replaced it.

import { describe, expect, it } from "vitest";
import { harnesses, seedCompactableSession } from "../../../suite/compaction/agent-session-compaction-test-support.ts";
import { createHarness } from "../../../suite/harness.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

describe("overlapping manual compaction", () => {
	it("keeps the second compaction cancellable after the first one finishes late", async () => {
		const secondStarted = deferred();
		const firstFailureHeld = deferred();
		const firstStarted = deferred();
		let beforeCompactCalls = 0;
		let failedCalls = 0;
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(nycode) => {
					// Both compactions wait in this hook until their own signal aborts, then cancel.
					nycode.on("session_before_compact", async (event) => {
						beforeCompactCalls++;
						if (beforeCompactCalls === 1) firstStarted.resolve();
						else secondStarted.resolve();
						await new Promise<void>((resolve) => {
							event.signal.addEventListener("abort", () => resolve(), { once: true });
						});
						return { cancel: true };
					});
					// Hold the first compaction between its failure hook and its `finally`.
					nycode.on("session_compact_failed", async () => {
						failedCalls++;
						if (failedCalls === 1) await firstFailureHeld.promise;
					});
				},
			],
		});
		harnesses.push(harness);
		seedCompactableSession(harness);
		const session = harness.session;

		const first = session.compact();
		const firstResult = first.then(
			() => "resolved",
			(error: Error) => error.message,
		);
		await firstStarted.promise;

		// compact() aborts whatever runs, so the first one fails while the second one starts.
		const second = session.compact();
		const secondResult = second.then(
			() => "resolved",
			(error: Error) => error.message,
		);
		await secondStarted.promise;
		expect(session.isCompacting).toBe(true);

		firstFailureHeld.resolve();
		expect(await firstResult).toBe("Compaction cancelled");

		// Without the fix the first compaction's `finally` has cleared the second one's controller here.
		expect(session.isCompacting).toBe(true);
		session.abortCompaction();
		expect(await secondResult).toBe("Compaction cancelled");
		expect(session.isCompacting).toBe(false);
	});
});
