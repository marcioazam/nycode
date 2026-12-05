import { fauxAssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../suite/harness.ts";

describe("session flush at run end (K02)", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("fsyncs once after the last entry appended by the run", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("hello")]);

		const calls: string[] = [];
		const append = harness.sessionManager.appendMessage.bind(harness.sessionManager);
		vi.spyOn(harness.sessionManager, "appendMessage").mockImplementation((message) => {
			calls.push(`append:${message.role}`);
			return append(message);
		});
		const flush = harness.sessionManager.flush.bind(harness.sessionManager);
		vi.spyOn(harness.sessionManager, "flush").mockImplementation(() => {
			calls.push("flush");
			flush();
		});

		await harness.session.prompt("hi");

		const lastAppend = calls.lastIndexOf("append:assistant");
		expect(lastAppend).toBeGreaterThanOrEqual(0);
		expect(calls.slice(lastAppend + 1)).toEqual(["flush"]);
	});
});
