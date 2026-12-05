// U01-AS-02: the branch summary reads the model again after the `session_before_tree` hook; a hook that clears it
// must produce the same clear error as the check at the top, not a TypeError from a non-null assertion.

import { fauxAssistantMessage, type Model } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../suite/harness.ts";

const harnesses: Harness[] = [];

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

describe("navigateTree with a summary after a hook cleared the model", () => {
	it("rejects with the no-model error", async () => {
		let clearModel = () => {};
		const harness = await createHarness({
			extensionFactories: [
				(nycode) => {
					nycode.on("session_before_tree", () => {
						clearModel();
						return undefined;
					});
				},
			],
		});
		harnesses.push(harness);
		clearModel = () => {
			harness.session.agent.state.model = undefined as unknown as Model<any>;
		};
		harness.setResponses([fauxAssistantMessage("first answer"), fauxAssistantMessage("second answer")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");
		const firstUser = harness.sessionManager.getEntries().find((entry) => entry.type === "message");
		if (!firstUser) throw new Error("no message entry");

		await expect(harness.session.navigateTree(firstUser.id, { summarize: true })).rejects.toThrow(
			"No model available for summarization",
		);
	});
});
