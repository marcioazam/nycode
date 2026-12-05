import { describe, expect, it } from "vitest";
import { escapeHarmonyControlTokens, healLeakedReasoningText } from "../../../src/utils/text/leaked-thinking.ts";

describe("healLeakedReasoningText & escapeHarmonyControlTokens", () => {
	it("extracts <think> and strips DSML outside code fences while keeping fenced examples intact", () => {
		const raw = [
			"<think>internal plan</think>",
			"Here is the answer.<｜DSML｜function_calls>",
			"```xml",
			"<think>literal example inside code fence</think>",
			'<｜DSML｜invoke name="demo">',
			"```",
		].join("\n");

		const healed = healLeakedReasoningText(raw);
		expect(healed.extractedThinking).toEqual(["internal plan"]);
		expect(healed.visibleText).toContain("Here is the answer.");
		expect(healed.visibleText).not.toContain("internal plan");
		expect(healed.visibleText).toContain("<think>literal example inside code fence</think>");
		expect(healed.visibleText).toContain('<｜DSML｜invoke name="demo">');
	});

	it("escapes Harmony reserved control tokens without altering ordinary text", () => {
		expect(escapeHarmonyControlTokens("plain text")).toBe("plain text");
		const escaped = escapeHarmonyControlTokens("token <|channel|> and <|end|>");
		expect(escaped).not.toContain("<|channel|>");
		expect(escaped).not.toContain("<|end|>");
	});

	it("extracts every <think> block, drops empty ones and keeps the text between them", () => {
		const healed = healLeakedReasoningText("a<think> one </think>b<think>   </think>c<think>two</think>d");
		expect(healed.extractedThinking).toEqual(["one", "two"]);
		expect(healed.visibleText).toBe("abcd");
	});

	// The early exit looked for "<think>" and "<THINK>" only.
	it("extracts tags in any letter case", () => {
		const healed = healLeakedReasoningText("<Think>plan</Think>Hello <tHiNk>more</THINK>there");
		expect(healed.extractedThinking).toEqual(["plan", "more"]);
		expect(healed.visibleText).toBe("Hello there");
	});

	it("leaves an unclosed <think> in the text and still extracts the pairs before it", () => {
		const healed = healLeakedReasoningText("<think>done</think>shown <think>never closed");
		expect(healed.extractedThinking).toEqual(["done"]);
		expect(healed.visibleText).toBe("shown <think>never closed");
	});

	it("pairs an opener with the nearest closer, so a nested opener stays in the content", () => {
		const healed = healLeakedReasoningText("<think>outer <think>inner</think> tail</think>");
		expect(healed.extractedThinking).toEqual(["outer <think>inner"]);
		expect(healed.visibleText).toBe(" tail</think>");
	});

	it("returns text without think or DSML markup unchanged", () => {
		const text = "just prose\nwith lines";
		expect(healLeakedReasoningText(text)).toEqual({ visibleText: text, extractedThinking: [] });
	});

	it("keeps tilde fences and longer closing fences intact", () => {
		const raw = ["~~~", "<think>example</think>", "~~~~", "<think>real</think>done"].join("\n");
		const healed = healLeakedReasoningText(raw);
		expect(healed.extractedThinking).toEqual(["real"]);
		expect(healed.visibleText).toBe(["~~~", "<think>example</think>", "~~~~", "done"].join("\n"));
	});

	it("does not close a fence on a line with text after the fence marker", () => {
		const raw = ["```js", "<think>example</think>", "``` not a closer", "<think>still fenced</think>"].join("\n");
		const healed = healLeakedReasoningText(raw);
		expect(healed.extractedThinking).toEqual([]);
		expect(healed.visibleText).toBe(raw);
	});

	it("strips DSML tags of both bar styles but not a tag cut by another opener", () => {
		expect(healLeakedReasoningText('a<|DSML|call>b<｜DSML｜x y="1">c').visibleText).toBe("abc");
		expect(healLeakedReasoningText("a<|DSML|<b>c").visibleText).toBe("a<|DSML|<b>c");
	});
});
