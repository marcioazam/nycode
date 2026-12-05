// Regression tests for S02R2-8: Devin's assistant assembler must use tolerant parsing only
// for streaming previews and strict final parsing (with ToolCall.argumentsError) on close.
import {
	type Api,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
	type Model,
	type ToolCall,
} from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { createAssistantAssembler } from "../../../../src/extensions/devin/wire/assistant.ts";

const model: Model<Api> = {
	id: "claude-opus-5",
	name: "Opus",
	api: "devin-local",
	provider: "devin",
	baseUrl: "https://server.codeium.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 10, output: 20, cacheRead: 1, cacheWrite: 2 },
	contextWindow: 1000,
	maxTokens: 100,
};

function runToolStream(deltas: string[]): {
	events: AssistantMessageEvent[];
	toolCall: ToolCall;
	endToolCall: ToolCall | undefined;
} {
	const stream = createAssistantMessageEventStream();
	const events: AssistantMessageEvent[] = [];
	const origPush = stream.push.bind(stream);
	stream.push = (event) => {
		events.push(event);
		origPush(event);
	};

	const assembler = createAssistantAssembler(model, stream);
	assembler.apply({ kind: "tool_call_start", id: "call-1", name: "bash" });
	for (const delta of deltas) {
		assembler.apply({ kind: "tool_call_args", id: "call-1", argsDelta: delta });
	}
	assembler.apply({ kind: "finish", reason: "tool_calls", raw: 10 });
	assembler.close();

	const toolCall = assembler.output.content.find((b): b is ToolCall => b.type === "toolCall");
	if (!toolCall) throw new Error("expected a toolCall block");
	const endEvent = events.find((e) => e.type === "toolcall_end");
	const endToolCall = endEvent && endEvent.type === "toolcall_end" ? endEvent.toolCall : undefined;
	return { events, toolCall, endToolCall };
}

describe("S02R2-8: Devin assistant final tool-call argument parsing", () => {
	it("marks truncated unterminated tool JSON as argumentsError instead of emitting repaired arguments", () => {
		const raw = '{"command":"echo ok';
		const { toolCall, endToolCall } = runToolStream(['{"command":"echo ', "ok"]);

		expect(toolCall.arguments).toEqual({});
		expect(toolCall.argumentsError).toBeDefined();
		expect(toolCall.argumentsError).toContain(raw);
		expect(endToolCall?.arguments).toEqual({});
		expect(endToolCall?.argumentsError).toBe(toolCall.argumentsError);
	});

	it("marks non-object final tool JSON as argumentsError", () => {
		const { toolCall, endToolCall } = runToolStream(["[1, 2]"]);

		expect(toolCall.arguments).toEqual({});
		expect(toolCall.argumentsError).toBeDefined();
		expect(toolCall.argumentsError).toContain("[1, 2]");
		expect(endToolCall?.arguments).toEqual({});
		expect(endToolCall?.argumentsError).toBe(toolCall.argumentsError);
	});

	it("parses valid complete streamed JSON without argumentsError", () => {
		const { toolCall, endToolCall } = runToolStream(['{"command":"echo ', 'ok"}']);

		expect(toolCall.arguments).toEqual({ command: "echo ok" });
		expect(toolCall.argumentsError).toBeUndefined();
		expect(endToolCall?.arguments).toEqual({ command: "echo ok" });
		expect(endToolCall?.argumentsError).toBeUndefined();
	});

	it("allows empty tool arguments without argumentsError", () => {
		const { toolCall, endToolCall } = runToolStream([]);

		expect(toolCall.arguments).toEqual({});
		expect(toolCall.argumentsError).toBeUndefined();
		expect(endToolCall?.arguments).toEqual({});
		expect(endToolCall?.argumentsError).toBeUndefined();
	});
});
