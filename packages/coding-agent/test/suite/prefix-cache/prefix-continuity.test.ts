import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../harness.ts";
import { assertPromptPrefixAppendOnly, checkPromptTrajectoryContinuity } from "./prefix-continuity.ts";

describe("Achado 02 — prompt-cache prefix continuity across multi-turn faux trajectories", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("keeps system prompt, tool declarations, and historical messages strictly append-only across multi-turn tool and follow-up flows", async () => {
		const captured: TranscriptContext[] = [];
		const pingTool: AgentTool = {
			name: "ping",
			label: "Ping",
			description: "Ping deterministic endpoint",
			parameters: Type.Object({ target: Type.String() }),
			execute: async (_id, params) => ({
				content: [{ type: "text", text: `pong:${(params as { target: string }).target}` }],
				details: {},
			}),
		};

		harness = await createHarness({ tools: [pingTool], initialActiveToolNames: ["ping"] });
		harness.setResponses([
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage([fauxToolCall("ping", { target: "alpha" })], { stopReason: "toolUse" });
			},
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage([fauxToolCall("ping", { target: "beta" })], { stopReason: "toolUse" });
			},
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage("First turn finished.");
			},
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage("Second turn finished.");
			},
		]);

		await harness.session.prompt("Check alpha and beta.");
		await harness.session.prompt("Summarize what responded.");

		expect(captured).toHaveLength(4);
		expect(() => assertPromptPrefixAppendOnly(captured)).not.toThrow();
	});

	it("detects synthetic mid-session system timestamp mutation and respects authorized compaction resets", () => {
		const req0 = {
			messages: [
				{ role: "system", content: "System v1 (timestamp=1000)", timestamp: 1 },
				{ role: "user", content: "Hello", timestamp: 2 },
			],
		};
		const req1MutatedSystem = {
			messages: [
				{ role: "system", content: "System v1 (timestamp=2000)", timestamp: 3 },
				{ role: "user", content: "Hello", timestamp: 2 },
				{
					role: "assistant",
					content: [{ type: "text", text: "Hi" }],
					api: "faux",
					provider: "faux",
					model: "faux-1",
					usage: {
						input: 10,
						output: 2,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 12,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: 4,
				},
				{ role: "user", content: "Next", timestamp: 5 },
			],
		};
		const req2Compacted = {
			messages: [
				{ role: "system", content: "System v1 (timestamp=2000)", timestamp: 3 },
				{ role: "user", content: "<summary>Compacted</summary>", timestamp: 6 },
			],
		};

		const violations = checkPromptTrajectoryContinuity([
			req0,
			req1MutatedSystem,
			req2Compacted,
		] as unknown as TranscriptContext[]);
		expect(violations).toHaveLength(2);
		expect(violations[0]?.reason).toContain("message[0] (role=system -> system) mutated");
		expect(violations[1]?.reason).toContain("message count shrank");

		// Allowing index 2 (authorized compaction) leaves only index 1's unauthorized system mutation:
		const withCompactionAllowed = checkPromptTrajectoryContinuity(
			[req0, req1MutatedSystem, req2Compacted] as unknown as TranscriptContext[],
			{
				allowedResetIndices: new Set([2]),
			},
		);
		expect(withCompactionAllowed).toHaveLength(1);
		expect(withCompactionAllowed[0]?.toRequestIndex).toBe(1);
	});
});
