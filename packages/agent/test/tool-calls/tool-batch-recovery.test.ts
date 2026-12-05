// U10A-001 and U10A-005 (codebase review 2026-12-01): what a tool batch keeps when a listener fails, and
// `toolExecution: "sequential"` under `mixedBatchGrouping: false`.

import type { ToolResultMessage } from "@nycode/ai";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { type AgentLoopConfig, type AgentTool, runAgentLoop } from "../../src/index.ts";
import {
	createAssistantMessage,
	createModel,
	createUserMessage,
	identityConverter,
	scriptedStreamFn,
} from "../agent-loop/scripted-loop-fixtures.ts";

const schema = obj({ value: str() });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An `echo` tool whose `slow` call takes 30 ms, with the highest number of calls it saw running at once. */
function createEchoTool(executionMode?: "sequential"): { tool: AgentTool<typeof schema>; peak: () => number } {
	let active = 0;
	let peak = 0;
	const tool: AgentTool<typeof schema> = {
		name: "echo",
		label: "Echo",
		description: "Echo",
		parameters: schema,
		...(executionMode === undefined ? {} : { executionMode }),
		async execute(_toolCallId, params) {
			active++;
			peak = Math.max(peak, active);
			await sleep(params.value === "slow" ? 30 : 0);
			active--;
			return { content: [{ type: "text", text: `echo:${params.value}` }], details: {} };
		},
	};
	return { tool, peak: () => peak };
}

/**
 * Run one batch of `echo` calls whose ids are their values. The event sink throws once, on the
 * `tool_execution_end` of the call `crashOn`.
 */
async function runBatch(
	tool: AgentTool<typeof schema>,
	values: string[],
	crashOn: string | undefined,
	config: Partial<AgentLoopConfig> = {},
): Promise<ToolResultMessage[]> {
	let crashed = false;
	const messages = await runAgentLoop(
		[createUserMessage("go")],
		{ messages: [], tools: [tool] },
		{ model: createModel(), convertToLlm: identityConverter, ...config },
		(event) => {
			if (event.type === "tool_execution_end" && event.toolCallId === crashOn && !crashed) {
				crashed = true;
				throw new Error("listener crash");
			}
		},
		undefined,
		scriptedStreamFn([
			createAssistantMessage(
				values.map((value) => ({ type: "toolCall" as const, id: value, name: "echo", arguments: { value } })),
				"toolUse",
			),
			createAssistantMessage([{ type: "text", text: "done" }]),
		]),
	);
	return messages.filter((message): message is ToolResultMessage => message.role === "toolResult");
}

function textOf(message: ToolResultMessage | undefined): string {
	return (message?.content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

describe("tool batch recovery after a listener failure", () => {
	it("keeps the real result of a sequential call that ran, and fails only the calls that did not", async () => {
		const results = await runBatch(createEchoTool("sequential").tool, ["first", "second"], "first");

		expect(results.map((result) => [result.toolCallId, result.isError])).toEqual([
			["first", false],
			["second", true],
		]);
		expect(textOf(results[0])).toContain("echo:first");
		// The listener error still reaches the transcript, without claiming the call did not run.
		expect(textOf(results[0])).toContain("listener crash");
		expect(textOf(results[1])).toContain("aborted due to unexpected internal error: listener crash");
	});

	it("keeps the real results of parallel calls that finished", async () => {
		const results = await runBatch(createEchoTool().tool, ["fast", "slow"], "fast");

		expect(results.map((result) => [result.toolCallId, result.isError])).toEqual([
			["fast", false],
			["slow", false],
		]);
		expect(textOf(results[0])).toContain("echo:fast");
		expect(textOf(results[1])).toContain("echo:slow");
	});
});

describe("toolExecution sequential", () => {
	it.each([true, false])("runs one call at a time with mixedBatchGrouping %s", async (mixedBatchGrouping) => {
		const echo = createEchoTool();
		const results = await runBatch(echo.tool, ["slow", "fast"], undefined, {
			toolExecution: "sequential",
			mixedBatchGrouping,
		});

		expect(results.map((result) => result.toolCallId)).toEqual(["slow", "fast"]);
		expect(echo.peak()).toBe(1);
	});
});
