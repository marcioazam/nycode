import { fauxAssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getAssistantTexts, getUserTexts, type Harness } from "../harness.ts";

// Audit 26: two prompts whose preflights overlapped both started a run; the second collided inside the agent.
describe("AgentSession concurrent prompts", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("queues a prompt whose preflight finished after another run started", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("first answer"), fauxAssistantMessage("second answer")]);

		const first = harness.session.prompt("first");
		const second = harness.session.prompt("second", { streamingBehavior: "followUp" });
		await Promise.all([first, second]);
		await harness.session.waitForIdle();

		expect(getUserTexts(harness)).toEqual(["first", "second"]);
		expect(getAssistantTexts(harness)).toEqual(["first answer", "second answer"]);
	});

	it("rejects an overlapping prompt without a streaming behavior and keeps the first run intact", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("only answer")]);

		const first = harness.session.prompt("first");
		const second = harness.session.prompt("second");
		await expect(second).rejects.toThrow("Agent is already processing");
		await first;
		await harness.session.waitForIdle();

		expect(getUserTexts(harness)).toEqual(["first"]);
		expect(getAssistantTexts(harness)).toEqual(["only answer"]);
	});
});
