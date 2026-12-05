import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import { runAgentLoop } from "../../src/index.ts";
import type { AgentContext, AgentLoopConfig, AgentMessage, AgentTool, StreamFn } from "../../src/types.ts";
import {
	createAssistantMessage,
	createModel,
	createUserMessage,
	identityConverter,
	scriptedStreamFn,
} from "../agent-loop/scripted-loop-fixtures.ts";

const noParameters = obj({});
const tagParameters = obj({ tag: str() });

describe("parallel tool-call isolation", () => {
	it("gives each parallel tool call its own AbortSignal and does not abort siblings when one tool throws", async () => {
		const observedSignals: Array<AbortSignal | undefined> = [];
		const completedIds: string[] = [];

		const failFastTool: AgentTool<typeof noParameters> = {
			name: "fail_fast",
			label: "fail_fast",
			description: "Fails quickly",
			parameters: noParameters,
			async execute(_id, _params, signal) {
				observedSignals.push(signal);
				await new Promise((r) => setTimeout(r, 15));
				throw new Error("boom in tool A");
			},
		};

		const slowOkTool: AgentTool<typeof tagParameters> = {
			name: "slow_ok",
			label: "slow_ok",
			description: "Completes after delay",
			parameters: tagParameters,
			async execute(id, params, signal) {
				observedSignals.push(signal);
				await new Promise((r) => setTimeout(r, 80));
				if (signal?.aborted) throw new Error("sibling was unexpectedly aborted");
				completedIds.push(id);
				return { content: [{ type: "text", text: `ok:${params.tag}` }], details: {} };
			},
		};

		const streamFn = scriptedStreamFn([
			createAssistantMessage(
				[
					{ type: "toolCall", id: "c1", name: "fail_fast", arguments: {} },
					{ type: "toolCall", id: "c2", name: "slow_ok", arguments: { tag: "B" } },
					{ type: "toolCall", id: "c3", name: "slow_ok", arguments: { tag: "C" } },
				],
				"toolUse",
			),
			createAssistantMessage([{ type: "text", text: "done" }]),
		]);

		const context: AgentContext = {
			messages: [],
			tools: [failFastTool, slowOkTool],
		};
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			toolExecution: "parallel",
		};
		const turnController = new AbortController();
		const prompts: AgentMessage[] = [createUserMessage("run tools")];

		const result = await runAgentLoop(prompts, context, config, () => {}, turnController.signal, streamFn);
		const toolResults = result.filter((m) => m.role === "toolResult");

		expect(toolResults).toHaveLength(3);
		expect(toolResults.map((r) => r.toolCallId)).toEqual(["c1", "c2", "c3"]);
		expect(toolResults[0]?.isError).toBe(true);
		expect(toolResults[1]?.isError).toBe(false);
		expect(toolResults[2]?.isError).toBe(false);
		expect(completedIds.sort()).toEqual(["c2", "c3"]);
		// Each call received its own distinct child AbortSignal, never the raw parent signal reference.
		expect(observedSignals).toHaveLength(3);
		expect(new Set(observedSignals).size).toBe(3);
		for (const s of observedSignals) {
			expect(s).toBeDefined();
			expect(s).not.toBe(turnController.signal);
			expect(s?.aborted).toBe(false);
		}
	});

	it("propagates a parent turn abort one-way to all running sibling tool calls", async () => {
		const abortedBySibling: string[] = [];
		const turnController = new AbortController();

		const waitAbortTool: AgentTool<typeof noParameters> = {
			name: "wait_abort",
			label: "wait_abort",
			description: "Waits for abort",
			parameters: noParameters,
			execute(id, _params, signal) {
				return new Promise((resolve) => {
					const onAbort = () => {
						abortedBySibling.push(id);
						resolve({ content: [{ type: "text", text: "aborted" }], details: {}, isError: true });
					};
					if (signal?.aborted) onAbort();
					else signal?.addEventListener("abort", onAbort, { once: true });
				});
			},
		};

		const scripted = scriptedStreamFn([
			createAssistantMessage(
				[
					{ type: "toolCall", id: "a1", name: "wait_abort", arguments: {} },
					{ type: "toolCall", id: "a2", name: "wait_abort", arguments: {} },
				],
				"toolUse",
			),
			createAssistantMessage([], "aborted"),
		]);
		let turn = 0;
		const streamFn: StreamFn = (...request) => {
			turn++;
			if (turn === 1) setTimeout(() => turnController.abort("user cancel"), 25);
			return scripted(...request);
		};

		const context: AgentContext = { messages: [], tools: [waitAbortTool] };
		const config: AgentLoopConfig = {
			model: createModel(),
			convertToLlm: identityConverter,
			toolExecution: "parallel",
		};
		const prompts: AgentMessage[] = [createUserMessage("go")];

		await runAgentLoop(prompts, context, config, () => {}, turnController.signal, streamFn);
		expect(abortedBySibling.sort()).toEqual(["a1", "a2"]);
	});
});
