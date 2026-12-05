// A media size/count rejection is neither retried nor compacted (audit finding 27).
import { fauxAssistantMessage } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { createHarness } from "../harness.ts";

describe("media payload rejection", () => {
	it.each([
		"413 Request Entity Too Large: too many images in request (max 100)",
		"500 Internal Server Error: image exceeds 5 MB maximum",
	])("surfaces %s without retry or auto-compaction", async (errorMessage) => {
		const harness = await createHarness({ settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } } });
		try {
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage }),
				fauxAssistantMessage("should not be requested"),
			]);

			await harness.session.prompt("describe the screenshot");

			expect(harness.faux.state.callCount).toBe(1);
			expect(harness.eventsOfType("auto_retry_start")).toEqual([]);
			expect(harness.eventsOfType("compaction_start")).toEqual([]);
		} finally {
			harness.cleanup();
		}
	});

	it("still retries a transient server error without a media rejection", async () => {
		const harness = await createHarness({ settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } } });
		try {
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: "500 Internal Server Error: overloaded" }),
				fauxAssistantMessage("recovered"),
			]);

			await harness.session.prompt("hi");

			expect(harness.faux.state.callCount).toBe(2);
		} finally {
			harness.cleanup();
		}
	});
});
