import { describe, expect, it } from "vitest";
import type { AssistantMessage, Message } from "../../../src/types/messages.ts";
import {
	estimateMessageTokens,
	estimateTextAndImageContentTokens,
	estimateTextTokens,
} from "../../../src/utils/usage/estimate.ts";

const user = (content: string): Message => ({ role: "user", content, timestamp: 1 });

describe("token estimate with CJK (K11)", () => {
	it("counts a fixed 10,000-character CJK sample within 20% of 10,000 tokens", () => {
		const sample = "你好世界，今天天气很好。".repeat(1000).slice(0, 10_000);
		expect(sample.length).toBe(10_000);
		const tokens = estimateTextTokens(sample);
		expect(tokens).toBeGreaterThanOrEqual(8000);
		expect(tokens).toBeLessThanOrEqual(12_000);
		expect(estimateMessageTokens(user(sample))).toBe(tokens);
	});

	it("keeps the ASCII estimate exactly at ceil(chars / 3.5)", () => {
		const ascii = "The quick brown fox jumps over the lazy dog. ".repeat(40);
		expect(estimateTextTokens(ascii)).toBe(Math.ceil(ascii.length / 3.5));
		expect(estimateMessageTokens(user(ascii))).toBe(Math.ceil(ascii.length / 3.5));
		expect(estimateTextTokens("abcdefg", 2)).toBe(4);
	});

	it("counts each non-ASCII code point once, astral characters included, and ASCII at the ratio", () => {
		expect(estimateTextTokens("😀😀")).toBe(2);
		expect(estimateTextTokens("abcdefg你")).toBe(3);
		expect(estimateMessageTokens(user("abcdefg你好"))).toBe(4);
	});

	it("keeps accented Latin (pt-BR) at the ASCII rate and counts CJK from U+0800 at one token each", () => {
		const ptBr = "Configuração da sessão: ação, não, coração e atenção. ".repeat(20);
		expect(estimateTextTokens(ptBr)).toBe(Math.ceil(ptBr.length / 3.5));
		expect(estimateMessageTokens(user(ptBr))).toBe(Math.ceil(ptBr.length / 3.5));
		expect(estimateTextTokens("你好世界")).toBe(4);
		expect(estimateTextTokens("\u07ff\u0800")).toBe(Math.ceil(1 / 3.5) + 1);
	});

	it("memoizes per message object", () => {
		const message = user("你好 world");
		const first = estimateMessageTokens(message);
		(message as { content: string }).content = "changed ".repeat(100);
		expect(estimateMessageTokens(message)).toBe(first);
		expect(estimateMessageTokens(user("changed ".repeat(100)))).toBeGreaterThan(first);
	});

	it("counts block content with CJK text at one token per wide code point and images at the default size", () => {
		const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
		expect(estimateTextAndImageContentTokens("你好abc")).toBe(2 + 1);
		expect(estimateTextAndImageContentTokens([{ type: "text", text: "你好" }])).toBe(2);
		expect(estimateTextAndImageContentTokens([{ type: "text", text: "abc" }, image])).toBe(Math.ceil(4803 / 3.5));
		expect(estimateTextAndImageContentTokens([image])).toBe(Math.ceil(4800 / 3.5));
	});

	it("adds the caller's explicit image tokens on top of the text estimate instead of the default image size", () => {
		const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
		const content = [{ type: "text" as const, text: "你好" }, image, image];
		expect(estimateTextAndImageContentTokens(content, { imageTokens: () => 100 })).toBe(2 + 200);
		expect(estimateMessageTokens({ role: "user", content, timestamp: 1 }, { imageTokens: () => 7 })).toBe(2 + 14);
	});

	it("honors charsPerToken for ASCII only and ignores a non-positive ratio", () => {
		expect(estimateMessageTokens(user("abcdefgh你"), { charsPerToken: 2 })).toBe(4 + 1);
		expect(estimateMessageTokens(user("abcdefg"), { charsPerToken: 0 })).toBe(2);
		expect(estimateMessageTokens(user("abcdefg"), { charsPerToken: -1 })).toBe(2);
	});

	it("does not memoize estimates computed with explicit options", () => {
		const message = user("abcdefgh");
		expect(estimateMessageTokens(message, { charsPerToken: 1 })).toBe(8);
		expect(estimateMessageTokens(message)).toBe(Math.ceil(8 / 3.5));
		expect(estimateMessageTokens(message, { charsPerToken: 2 })).toBe(4);
	});

	it("estimates assistant text, thinking and tool-call name plus JSON arguments with CJK counted per code point", () => {
		const assistant: AssistantMessage = {
			role: "assistant",
			content: [
				{ type: "text", text: "abc" },
				{ type: "thinking", thinking: "思考" },
				{ type: "toolCall", id: "c1", name: "tool", arguments: { a: "你" } },
			],
			api: "openai-responses",
			provider: "openai",
			model: "m",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 1,
		};
		// ascii: "abc" 3 + "tool" 4 + `{"a":"` 6 + `"}` 2 = 15; wide: 2 + 1 = 3
		expect(estimateMessageTokens(assistant)).toBe(Math.ceil(15 / 3.5) + 3);
	});

	it("estimates system message text with CJK and zero for an empty text", () => {
		expect(estimateMessageTokens({ role: "system", content: "你好", timestamp: 1 })).toBe(2);
		expect(estimateTextTokens("")).toBe(0);
	});
});
