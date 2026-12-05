import type { AssistantMessage, Message, ToolResultMessage } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import {
	filterProviderReplayMessages,
	isProviderRefusalMessage,
	PROVIDER_ERROR_NOT_EXECUTED_TEXT,
	toProviderReplayMessage,
} from "../../src/provider-request/replay-policy.ts";

const emptyUsage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "ok" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: emptyUsage,
		stopReason: "stop",
		timestamp: 1,
		...overrides,
	};
}

describe("replay-policy", () => {
	it("identifies terminal provider refusals without dropping normal assistant messages", () => {
		const refusal = makeAssistant({
			stopReason: "error",
			rawStopReason: "refusal",
			errorMessage: "Refused by classifier",
		});
		const sensitive = makeAssistant({
			stopReason: "error",
			rawStopReason: "sensitive",
		});
		const networkErr = makeAssistant({
			stopReason: "error",
			errorMessage: "socket hang up",
		});
		const normal = makeAssistant();

		expect(isProviderRefusalMessage(refusal)).toBe(true);
		expect(isProviderRefusalMessage(sensitive)).toBe(true);
		expect(isProviderRefusalMessage(networkErr)).toBe(false);
		expect(isProviderRefusalMessage(normal)).toBe(false);
		expect(toProviderReplayMessage(refusal)).toBeUndefined();
		expect(toProviderReplayMessage(normal)).toBe(normal);
	});

	it("sanitizes synthetic provider-error toolResult placeholders while keeping normal toolResults intact", () => {
		const syntheticError: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "tc_1",
			toolName: "bash",
			content: [{ type: "text", text: "Refusal: reverse engineering model outputs" }],
			details: { __synthetic: true, source: "assistant_stop_error", upstreamError: "raw" },
			isError: true,
			timestamp: 2,
		};
		const normalError: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "tc_2",
			toolName: "bash",
			content: [{ type: "text", text: "Command exited with code 1" }],
			isError: true,
			timestamp: 3,
		};

		const sanitized = filterProviderReplayMessages([
			{ role: "user", content: "hi", timestamp: 1 } satisfies Message,
			makeAssistant({ stopReason: "error", rawStopReason: "refusal" }),
			syntheticError,
			normalError,
		]);

		expect(sanitized).toHaveLength(3);
		expect(sanitized[1]).toMatchObject({
			role: "toolResult",
			toolCallId: "tc_1",
			content: [{ type: "text", text: PROVIDER_ERROR_NOT_EXECUTED_TEXT }],
		});
		expect(sanitized[2]).toBe(normalError);
	});
});
