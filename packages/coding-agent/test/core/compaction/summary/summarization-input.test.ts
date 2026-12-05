import type { Message } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import {
	extractCompactInstructions,
	serializeConversation,
} from "../../../../src/core/compaction/summary/summarization-input.ts";

describe("serializeConversation", () => {
	it("should truncate long tool results", () => {
		const longContent = "x".repeat(5000);
		const messages: Message[] = [
			{
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [{ type: "text", text: longContent }],
				isError: false,
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toContain("[Tool result]:");
		expect(result).toContain("[... 3000 more characters truncated]");
		expect(result).not.toContain("x".repeat(3000));
		// First 2000 chars should be present
		expect(result).toContain("x".repeat(2000));
	});

	it("should not truncate short tool results", () => {
		const shortContent = "x".repeat(1500);
		const messages: Message[] = [
			{
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [{ type: "text", text: shortContent }],
				isError: false,
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toBe(`[Tool result]: ${shortContent}`);
		expect(result).not.toContain("truncated");
	});

	it("should not truncate assistant or user messages", () => {
		const longText = "y".repeat(5000);
		const messages: Message[] = [
			{
				role: "user",
				content: [{ type: "text", text: longText }],
				timestamp: Date.now(),
			},
			{
				role: "assistant",
				content: [{ type: "text", text: longText }],
				api: "anthropic",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).not.toContain("truncated");
		expect(result).toContain(longText);
	});

	it("should omit thinking", () => {
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "private reasoning", thinkingSignature: "sig" },
					{ type: "text", text: "visible reply" },
					{ type: "toolCall", id: "tc1", name: "read", arguments: { path: "a.ts" } },
				],
				api: "anthropic",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "toolUse",
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toBe('[Assistant]: visible reply\n\n[Assistant tool calls]: read(path="a.ts")');
	});

	it("handles undefined tool-call argument values without crashing and redacts defined secrets (U01-CMP-017)", () => {
		const malformedArgs: Record<string, string> = {};
		Object.defineProperty(malformedArgs, "optional", { value: undefined, enumerable: true });
		malformedArgs.command = "echo AKIAIOSFODNN7EXAMPLE";
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "tc-undef",
						name: "bash",
						arguments: malformedArgs,
					},
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "toolUse",
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toContain("optional=undefined");
		expect(result).not.toContain("AKIAIOSFODNN7EXAMPLE");
	});
});

describe("extractCompactInstructions (U01-CMP-017)", () => {
	it("ignores headings inside fenced code blocks and captures ## Compact Instructions outside fences", () => {
		const content = [
			"```markdown",
			"## Compact Instructions",
			"ignored inside backtick fence",
			"```",
			"## Compact Instructions",
			"keep database schema invariants",
			"~~~md",
			"## Other Section",
			"still inside compact instructions",
			"~~~",
			"## Next Real Heading",
			"stop capturing here",
		].join("\n");

		const extracted = extractCompactInstructions([{ path: "AGENTS.md", content }]);
		expect(extracted).toContain("keep database schema invariants");
		expect(extracted).toContain("still inside compact instructions");
		expect(extracted).not.toContain("ignored inside backtick fence");
		expect(extracted).not.toContain("stop capturing here");
	});
});
