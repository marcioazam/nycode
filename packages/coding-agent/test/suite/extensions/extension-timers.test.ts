// `nycode.timers`: extension timers are unref'd and cleared on session_shutdown (audit finding 28).
import { afterEach, describe, expect, it } from "vitest";
import type { ManagedTimers } from "../../../src/core/extensions/managed-timers.ts";
import { emitSessionShutdownEvent } from "../../../src/core/extensions/runner.ts";
import { createHarness, type Harness } from "../harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	for (const harness of harnesses.splice(0)) harness.cleanup();
});

describe("nycode.timers", () => {
	it("is one instance per extension and clears its timers on session_shutdown", async () => {
		let timers: ManagedTimers | undefined;
		let fired = 0;
		const harness = await createHarness({
			extensionFactories: [
				(nycode) => {
					timers = nycode.timers;
					expect(nycode.timers).toBe(timers);
					nycode.timers.setInterval(() => fired++, 10_000);
					nycode.timers.setTimeout(() => fired++, 10_000);
				},
			],
		});
		harnesses.push(harness);
		expect(timers?.activeCount).toBe(2);

		await emitSessionShutdownEvent(harness.session.extensionRunner, { type: "session_shutdown", reason: "quit" });

		expect(timers?.activeCount).toBe(0);
		expect(fired).toBe(0);
	});
});
