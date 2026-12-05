import { readFileSync } from "node:fs";
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { capToolResultContent } from "../../../src/core/tools/tool-result-cap.ts";
import { createHarness, getToolResult, type Harness } from "../../suite/harness.ts";

function textTool(name: string, text: string): AgentTool {
	return {
		name,
		label: name,
		description: name,
		parameters: Type.Object({}),
		execute: async () => ({ content: [{ type: "text", text }], details: {} }),
	};
}

describe("central cap for non-built-in tool results (K13 item 2)", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function run(name: string, text: string): Promise<string> {
		const harness = await createHarness({ tools: [textTool(name, text)] });
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall(name, {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("ok"),
		]);
		await harness.session.prompt("go");
		const content = getToolResult(harness, name).content;
		expect(content).toHaveLength(1);
		const block = content[0];
		if (block?.type !== "text") throw new Error("expected text");
		return block.text;
	}

	it("replaces a 1 MB extension result by head + tail + saved path", async () => {
		const full = `${"a".repeat(500_000)}${"b".repeat(500_000)}`;
		const seen = await run("ext_big", full);
		const path = /full output saved to ([^\]]+)\]/.exec(seen)?.[1];
		expect(path).toBeTruthy();
		expect(seen.startsWith("a".repeat(20_000))).toBe(true);
		expect(seen.endsWith("b".repeat(20_000))).toBe(true);
		expect(seen).toContain(`\n\n[... ${full.length - 40_000} characters omitted; full output saved to ${path}]\n\n`);
		expect(seen.length).toBeLessThan(41_000);
		expect(readFileSync(path as string, "utf8")).toBe(full);
	});

	it("leaves a 49,999-char extension result unchanged", async () => {
		const text = "x".repeat(49_999);
		expect(await run("ext_small", text)).toBe(text);
	});

	it("never changes a built-in tool result over 50k chars", async () => {
		const content = [{ type: "text" as const, text: "y".repeat(120_000) }];
		expect(await capToolResultContent("read", content)).toBe(content);
	});

	it("leaves results that already carry a truncation marker and images alone", async () => {
		const marked = [{ type: "text" as const, text: `${"z".repeat(60_000)}\n[truncated 5 chars]` }];
		expect(await capToolResultContent("ext", marked)).toBe(marked);
		const image = [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }];
		expect(await capToolResultContent("ext", image)).toBe(image);
	});

	it("does not cap a nested call result, but caps the top-level call", async () => {
		const big = "n".repeat(60_000);
		const harness = await createHarness({
			initialActiveToolNames: [],
			extensionFactories: [
				(nycode: ExtensionAPI) => {
					nycode.registerTool({
						name: "ext_nested_big",
						label: "ext_nested_big",
						description: "Only reachable from other tools.",
						parameters: Type.Object({}),
						exposure: "codemode",
						execute: async () => ({ content: [{ type: "text", text: big }], details: {} }),
					});
					nycode.registerTool({
						name: "ext_caller",
						label: "ext_caller",
						description: "Calls ext_nested_big.",
						parameters: Type.Object({}),
						exposure: "model-only",
						execute: async (_id, _params, _signal, _onUpdate, ctx) => {
							const outcome = await ctx.executeTool("ext_nested_big", {});
							const block = outcome.result.content[0];
							const length = block?.type === "text" ? block.text.length : -1;
							return { content: [{ type: "text", text: `nested length ${length}` }], details: {} };
						},
					});
				},
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({});
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("ext_caller", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("ok"),
		]);
		await harness.session.prompt("go");
		const block = getToolResult(harness, "ext_caller").content[0];
		if (block?.type !== "text") throw new Error("expected text");
		expect(block.text).toBe("nested length 60000");
	});

	it("scans a 1 MB run of '[' in linear time and still caps it", async () => {
		const text = "[".repeat(1_000_000);
		const start = performance.now();
		const out = await capToolResultContent("ext", [{ type: "text", text }]);
		expect(performance.now() - start).toBeLessThan(200);
		const block = out[0];
		if (block?.type !== "text") throw new Error("expected text");
		expect(block.text.length).toBeLessThan(41_000);
	});

	it("caps a body that mentions 'full output' mid-text", async () => {
		const text = `${"a".repeat(30_000)} see the full output below ${"b".repeat(30_000)}`;
		const out = await capToolResultContent("ext", [{ type: "text", text }]);
		const block = out[0];
		if (block?.type !== "text") throw new Error("expected text");
		expect(block.text).toContain("characters omitted; full output saved to ");
	});

	it("cuts head and tail at code points, never inside a surrogate pair", async () => {
		// "a" shifts every pair to start at an odd index, so both 20,000-unit cuts fall between a pair's two halves.
		const text = `a${"\u{1F600}".repeat(30_000)}a`;
		const out = await capToolResultContent("ext", [{ type: "text", text }], async () => "/tmp/saved.txt");
		const block = out[0];
		if (block?.type !== "text") throw new Error("expected text");
		expect(block.text.isWellFormed()).toBe(true);
		const omitted = Number(/\[\.\.\. (\d+) characters omitted/.exec(block.text)?.[1]);
		expect(omitted).toBe(text.length - 39_998);
	});

	it("falls back to head + tail when the output file cannot be written", async () => {
		const text = `${"a".repeat(30_000)}${"b".repeat(30_000)}`;
		const out = await capToolResultContent("ext", [{ type: "text", text }], async () => {
			throw new Error("disk full");
		});
		const block = out[0];
		if (block?.type !== "text") throw new Error("expected text");
		expect(block.text).toContain("[... 20000 characters omitted; full output could not be saved: disk full]");
		expect(block.text.startsWith("a".repeat(20_000))).toBe(true);
		expect(block.text.endsWith("b".repeat(20_000))).toBe(true);
	});
});
