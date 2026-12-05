// biome-ignore-all lint/suspicious/noTemplateCurlyInString: codemode script sources, not templates.
// ZCode audit finding 14: a codemode script must fail before any nested call has an effect when it cannot run as
// written. Syntax errors already do (QuickJS compiles the whole script first); a read of a tool that does not exist
// does only with NYCODE_CODEMODE_PRECHECK=1.
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import type { ToolResultMessage } from "@nycode/ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { createToolDefinitionFromAgentTool } from "../../../src/core/tools/tool-definition-wrapper.ts";
import { createCodemodeExtension } from "../../../src/extensions/codemode/index.ts";
import { precheckToolReads } from "../../../src/extensions/codemode/precheck.ts";
import type { CodemodeToolDetails } from "../../../src/extensions/codemode/tool.ts";
import { createHarness, getToolResult, type Harness } from "../harness.ts";

let effects = 0;
const touchTool: AgentTool = {
	name: "touch_file",
	label: "Touch",
	description: "A tool with a side effect.",
	parameters: Type.Object({}),
	execute: async () => {
		effects++;
		return { content: [{ type: "text", text: "touched" }], details: {} };
	},
};

const harnesses: Harness[] = [];

afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

async function runScript(code: string): Promise<{ result: ToolResultMessage; text: string; calls: string[] }> {
	effects = 0;
	const harness = await createHarness({
		initialActiveToolNames: ["codemode"],
		extensionFactories: [
			createCodemodeExtension(),
			(nycode: ExtensionAPI) => nycode.registerTool(createToolDefinitionFromAgentTool(touchTool)),
		],
	});
	harnesses.push(harness);
	harness.setResponses([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await harness.session.prompt("go");
	const result = getToolResult(harness, "codemode");
	const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
	const calls = (result.details as unknown as CodemodeToolDetails).calls.map((call) => call.name);
	return { result, text, calls };
}

describe("syntax errors before any nested call", () => {
	it("fails a script with a syntax error after a tool call without running the call", async () => {
		const { result, text, calls } = await runScript("await tools.touch_file({});\nconst x = ;\nreturn x;");
		expect(result.isError).toBe(true);
		expect(text).toContain("SyntaxError");
		expect(calls).toEqual([]);
		expect(effects).toBe(0);
	});
});

describe("unknown tool reads", () => {
	const script = "await tools.touch_file({});\nawait tools.touchFile2({});";

	it("without the flag, runs the calls before the bad read and then fails", async () => {
		const { result, text, calls } = await runScript(script);
		expect(result.isError).toBe(true);
		expect(text).toContain("tools.touchFile2 does not exist");
		expect(calls).toEqual(["touch_file"]);
		expect(effects).toBe(1);
	});

	it("with NYCODE_CODEMODE_PRECHECK=1, fails before the first call", async () => {
		vi.stubEnv("NYCODE_CODEMODE_PRECHECK", "1");
		const { result, text, calls } = await runScript(script);
		expect(result.isError).toBe(true);
		expect(text).toContain("tools.touchFile2 (line 2) does not exist. Did you mean tools.touch_file?");
		expect(text).toContain("The script did not start.");
		expect(calls).toEqual([]);
		expect(effects).toBe(0);
	});

	it("with NYCODE_CODEMODE_PRECHECK=1, runs a valid script", async () => {
		vi.stubEnv("NYCODE_CODEMODE_PRECHECK", "1");
		const { result, calls } = await runScript('await tools.touch_file({});\ntext("tools.nope in a string");');
		expect(result.isError).toBe(false);
		expect(calls).toEqual(["touch_file"]);
	});
});

describe("precheckToolReads", () => {
	const names = ["read", "touch_file", "mcp-server.list"];

	it("accepts known names, their identifiers, and members the sandbox proxy lets through", () => {
		expect(
			precheckToolReads(
				"await tools.read({}); await tools?.touch_file({}); tools.mcp_server_list; tools.hasOwnProperty('x'); tools.then",
				names,
			),
		).toBeUndefined();
	});

	it("skips comments, strings and template text, but checks template expressions", () => {
		const skipped = [
			"// tools.nope()",
			"/* tools.nope() */",
			"'tools.nope'",
			'"tools.nope"',
			"`tools.nope ${1}`",
			"obj.tools.nope",
			"mytools.nope",
		];
		for (const code of skipped) expect(precheckToolReads(code, names), code).toBeUndefined();
		expect(precheckToolReads("const s = `${await tools.nope({})}`;", names)).toContain("tools.nope (line 1)");
		expect(precheckToolReads("const s = `a${`b${tools.nope}`}`;", names)).toContain("tools.nope");
	});

	it("does not check a script that binds its own tools", () => {
		expect(precheckToolReads("const run = (tools) => tools.nope();", names)).toBeUndefined();
		expect(precheckToolReads("var tools = {}; tools.nope;", names)).toBeUndefined();
	});

	it("reports the line of the first unknown read and lists the tools when none is close", () => {
		expect(precheckToolReads("text('x');\n\ntools.zzz({});", names)).toBe(
			"tools.zzz (line 3) does not exist. Available: read, touch_file, mcp_server_list. ALL_TOOLS lists every tool; searchTools(query) finds tools by topic.",
		);
	});
});
