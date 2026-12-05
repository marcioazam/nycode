// biome-ignore-all lint/suspicious/noTemplateCurlyInString: codemode script sources, not templates.
// Achado 16 (B-09), experimental.codemodeV2: long strings travel in `payloads` and are read unescaped as
// payloads.<key>, a missing key fails before any nested call, and images from nested tools reach the result.
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall, type ImageContent } from "@nycode/ai";
import type { ToolResultMessage } from "@nycode/ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hoistNestedImages, payloadPrelude, preflightPayloads } from "../../../src/core/codemode/payloads.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { createToolDefinitionFromAgentTool } from "../../../src/core/tools/tool-definition-wrapper.ts";
import { createCodemodeExtension } from "../../../src/extensions/codemode/index.ts";
import { blankLiterals } from "../../../src/extensions/codemode/precheck.ts";
import { type CodemodeToolDetails, createCodemodeToolDefinition } from "../../../src/extensions/codemode/tool.ts";
import { createHarness, getToolResult, type Harness } from "../../suite/harness.ts";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
let effects = 0;
const snapTool: AgentTool = {
	name: "snap",
	label: "Snap",
	description: "Returns a caption and an image.",
	parameters: Type.Object({}),
	execute: async () => {
		effects++;
		return {
			content: [
				{ type: "text", text: "caption" },
				{ type: "image", data: PIXEL, mimeType: "image/png" },
			],
			details: {},
		};
	},
};

const harnesses: Harness[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

async function runScript(input: { code: string; payloads?: Record<string, string> }): Promise<{
	result: ToolResultMessage;
	text: string;
	calls: string[];
}> {
	effects = 0;
	const harness = await createHarness({
		initialActiveToolNames: ["codemode"],
		extensionFactories: [
			createCodemodeExtension(),
			(nycode: ExtensionAPI) => nycode.registerTool(createToolDefinitionFromAgentTool(snapTool)),
		],
	});
	harnesses.push(harness);
	// session_start reads experimental.codemodeV2 and registers the payloads schema.
	await harness.session.bindExtensions({});
	harness.setResponses([
		fauxAssistantMessage([fauxToolCall("codemode", input)], { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await harness.session.prompt("go");
	const result = getToolResult(harness, "codemode");
	const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
	const calls = (result.details as unknown as CodemodeToolDetails).calls.map((call) => call.name);
	return { result, text, calls };
}

describe("payload helpers", () => {
	it("declares a frozen object on the first line and finds dotted reads of missing keys", () => {
		expect(payloadPrelude({ a: "x`y" })).toBe('const payloads = Object.freeze({"a":"x`y"}); ');
		expect(payloadPrelude({}).includes("\n")).toBe(false);
		const code = 'const s = "payloads.ghost";\n// payloads.ghost\nreturn payloads.body + payloads?.tail;';
		expect(preflightPayloads(blankLiterals(code), { body: "", tail: "" })).toEqual({ kind: "ok" });
		expect(preflightPayloads(blankLiterals(code), { body: "" })).toEqual({
			kind: "missing_payload_key",
			key: "tail",
			line: 3,
		});
		expect(preflightPayloads("x.payloads.nope; mypayloads.nope", {})).toEqual({ kind: "ok" });
	});

	it("moves images out of a nested result and names them", () => {
		const hoisted: ImageContent[] = [];
		const image: ImageContent = { type: "image", data: PIXEL, mimeType: "image/png" };
		expect(hoistNestedImages("snap", [{ type: "text", text: "cap" }, image], hoisted)).toBe(
			"cap\n[1 image(s) from snap attached to the script result]",
		);
		expect(hoistNestedImages("snap", [image], hoisted)).toBe("[1 image(s) from snap attached to the script result]");
		expect(hoistNestedImages("t", [{ type: "text", text: "only" }], hoisted)).toBe("only");
		expect(hoisted).toHaveLength(2);
	});

	it("puts payloads in the schema only under the flag", () => {
		const keys = (payloads: boolean) =>
			Object.keys((createCodemodeToolDefinition({ payloads }).parameters as { properties: object }).properties);
		expect(keys(false)).toEqual(["code"]);
		expect(keys(true)).toEqual(["code", "payloads"]);
	});
});

describe("codemode under experimental.codemodeV2", () => {
	const body = 'line `one` with \\ backslash and "quotes" and ${not a template}\nline two';

	it("hands the script its payloads unescaped", async () => {
		vi.stubEnv("NYCODE_EXP_CODEMODE_V2", "1");
		const { result, text } = await runScript({ code: "text(payloads.body);", payloads: { body } });
		expect(result.isError).toBeFalsy();
		expect(text).toContain(body);
	});

	it("fails a read of a missing key before any nested call runs", async () => {
		vi.stubEnv("NYCODE_EXP_CODEMODE_V2", "1");
		const { result, text, calls } = await runScript({
			code: "await tools.snap({});\nreturn payloads.missing;",
			payloads: { body },
		});
		expect(result.isError).toBe(true);
		expect(text).toContain("payloads.missing (line 2) is not a key of the call's payloads (body)");
		expect(calls).toEqual([]);
		expect(effects).toBe(0);
	});

	it("appends images a nested tool returned to the script result", async () => {
		vi.stubEnv("NYCODE_EXP_CODEMODE_V2", "1");
		const { result, text } = await runScript({ code: "const out = await tools.snap({});\ntext(out);" });
		expect(text).toContain("caption\n[1 image(s) from snap attached to the script result]");
		expect(result.content.some((block) => block.type === "image")).toBe(true);
	});

	it("drops nested images as before while the flag is off", async () => {
		const { result, text } = await runScript({ code: "const out = await tools.snap({});\ntext(out);" });
		expect(text).toContain("caption");
		expect(text).not.toContain("attached to the script result");
		expect(result.content.some((block) => block.type === "image")).toBe(false);
	});
});
