// Wave-3 wiring of loop options in AgentSession (OpenCode audit): tool name aliases (01) and the output-limit
// continuation cap behind experimental.outputTokenContinue (09).

import type { AgentTool } from "@nycode/agent-core";
import { DEFAULT_OUTPUT_CONTINUATIONS } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getToolResult, type Harness } from "../../../suite/harness.ts";

const calls: string[] = [];
const fakeBash: AgentTool = {
	name: "bash",
	label: "bash",
	description: "fake bash",
	parameters: Type.Object({ command: Type.String() }),
	execute: async (_id, params) => {
		calls.push((params as { command: string }).command);
		return { content: [{ type: "text", text: "ran" }], details: {} };
	},
};

describe("AgentSession loop options", () => {
	let harness: Harness | undefined;
	const savedEnv = process.env.NYCODE_EXP_OUTPUT_CONTINUE;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
		calls.length = 0;
		if (savedEnv === undefined) delete process.env.NYCODE_EXP_OUTPUT_CONTINUE;
		else process.env.NYCODE_EXP_OUTPUT_CONTINUE = savedEnv;
	});

	it("runs a Claude-spelled tool call on the registered tool and says which tool ran (01)", async () => {
		harness = await createHarness({ tools: [fakeBash], initialActiveToolNames: ["bash"] });
		expect(harness.session.agent.toolNameAliases?.get("Bash")).toBe("bash");
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("Bash", { command: "ls" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("list");
		expect(calls).toEqual(["ls"]);
		// The result keeps the called name so it pairs with the call; a note tells the model the real name.
		const result = getToolResult(harness, "Bash");
		expect(result.isError).toBe(false);
		expect(JSON.stringify(result.content)).toContain('was run as \\"bash\\"');
	});

	it("leaves the continuation cap to the loop's env default unless the flag is on (09)", async () => {
		delete process.env.NYCODE_EXP_OUTPUT_CONTINUE;
		harness = await createHarness({});
		expect(harness.session.agent.maxOutputTokenContinuations).toBeUndefined();
		harness.cleanup();
		harness = await createHarness({ settings: { experimental: { outputTokenContinue: true } } });
		expect(harness.session.agent.maxOutputTokenContinuations).toBe(DEFAULT_OUTPUT_CONTINUATIONS);
		harness.cleanup();
		process.env.NYCODE_EXP_OUTPUT_CONTINUE = "1";
		harness = await createHarness({});
		expect(harness.session.agent.maxOutputTokenContinuations).toBe(DEFAULT_OUTPUT_CONTINUATIONS);
	});
});
