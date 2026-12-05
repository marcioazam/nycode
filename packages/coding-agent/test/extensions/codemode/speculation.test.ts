// biome-ignore-all lint/suspicious/noTemplateCurlyInString: codemode script sources, not templates.
// Audit finding 16 (B-09), experimental.codemodeV2: literal read-only nested calls start when the script is dispatched
// and their results are used only under the four invariants (epoch, file stamp, permission state, take-once).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@nycode/agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	callKey,
	findSpeculativeCalls,
	MAX_SPECULATIVE_CALLS,
	SpeculationTable,
	speculate,
} from "../../../src/core/codemode/speculation.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { createToolDefinitionFromAgentTool } from "../../../src/core/tools/tool-definition-wrapper.ts";
import { createCodemodeExtension } from "../../../src/extensions/codemode/index.ts";
import { blankLiterals } from "../../../src/extensions/codemode/precheck.ts";
import { createHarness, getToolResult, type Harness } from "../../suite/harness.ts";

const harnesses: Harness[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

describe("finding speculative calls", () => {
	it("keeps literal read-only calls and leaves computed, mutating and repeated ones out", () => {
		const code = [
			'const a = await tools.read({ path: "src/a.ts" });',
			"const b = await tools.grep({ pattern: 'TODO', path: \"src\", limit: 5, literal: true });",
			"const c = await tools.read({ path: dir + '/x' });",
			'await tools.write({ path: "out.txt", content: "x" });',
			'const d = await tools.read({ path: "src/a.ts" });',
			'// tools.read({ path: "commented.ts" })',
			'const e = await tools.ls({ "path": "docs" });',
			'const f = await tools.read({ path: "a\\nb" });',
		].join("\n");
		const calls = findSpeculativeCalls(code, blankLiterals(code));
		expect(calls.map((c) => [c.tool, c.args])).toEqual([
			["read", { path: "src/a.ts" }],
			["grep", { pattern: "TODO", path: "src", limit: 5, literal: true }],
			["ls", { path: "docs" }],
		]);
		expect(callKey("grep", { path: "src", pattern: "TODO" })).toBe(callKey("grep", { pattern: "TODO", path: "src" }));
		const many = Array.from({ length: 12 }, (_, i) => `tools.read({ path: "f${i}" });`).join("\n");
		expect(findSpeculativeCalls(many, blankLiterals(many))).toHaveLength(MAX_SPECULATIVE_CALLS);
	});
});

describe("speculation invariants", () => {
	it("hands a result over once, and never after a mutation, a permission change or a file change", async () => {
		const table = new SpeculationTable<string>();
		const stamp = { mtimeMs: 1, size: 2 };
		table.start("a", Promise.resolve("A"), 0, "p0", stamp);
		const hit = table.take("a", 0, "p0", stamp);
		expect(hit.kind).toBe("hit");
		expect(hit.kind === "hit" ? await hit.result : undefined).toBe("A");
		expect(table.take("a", 0, "p0", stamp)).toEqual({ kind: "miss", reason: "not_found" });
		table.start("b", Promise.resolve("B"), 0, "p0", stamp);
		expect(table.take("b", 1, "p0", stamp)).toEqual({ kind: "miss", reason: "epoch_changed" });
		table.start("c", Promise.resolve("C"), 0, "p0", stamp);
		expect(table.take("c", 0, "p1", stamp)).toEqual({ kind: "miss", reason: "policy_changed" });
		table.start("d", Promise.resolve("D"), 0, "p0", stamp);
		expect(table.take("d", 0, "p0", { mtimeMs: 1, size: 3 })).toEqual({ kind: "miss", reason: "stat_changed" });
		table.start("e", Promise.reject(new Error("boom")), 0, "p0", undefined);
		expect(table.pending).toBe(1);
	});

	it("speculates only on callable tools the guard allows without asking", () => {
		const ran: string[] = [];
		const code =
			'tools.read({ path: "ok.ts" }); tools.read({ path: "secret.env" }); tools.find({ pattern: "*.ts" });';
		const table = speculate(code, blankLiterals(code), new Set(["read"]), {
			run: async (tool, args) => {
				ran.push(`${tool} ${String(args.path)}`);
				return tool;
			},
			stampOf: () => undefined,
			allows: (_tool, args) => args.path !== "secret.env",
			policy: () => "p",
		});
		expect(ran).toEqual(["read ok.ts"]);
		expect(table.pending).toBe(1);
	});
});

describe("codemode with experimental.codemodeV2", () => {
	let touched = 0;
	const touchTool: AgentTool = {
		name: "touch_file",
		label: "Touch",
		description: "A tool that changes a file.",
		parameters: Type.Object({}),
		execute: async () => {
			touched++;
			return { content: [{ type: "text", text: "touched" }], details: {} };
		},
	};

	async function readStarts(code: string): Promise<{ starts: number; text: string }> {
		vi.stubEnv("NYCODE_EXP_CODEMODE_V2", "1");
		const harness = await createHarness({
			initialActiveToolNames: ["codemode", "read", "touch_file"],
			extensionFactories: [
				createCodemodeExtension(),
				(nycode: ExtensionAPI) => nycode.registerTool(createToolDefinitionFromAgentTool(touchTool)),
			],
		});
		harnesses.push(harness);
		writeFileSync(join(harness.tempDir, "a.txt"), "alpha\n");
		await harness.session.bindExtensions({});
		let starts = 0;
		harness.session.subscribe((event) => {
			if (event.type === "tool_execution_start" && event.toolName === "read") starts++;
		});
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "codemode");
		return { starts, text: result.content.map((b) => (b.type === "text" ? b.text : "")).join("\n") };
	}

	it("uses the speculative read when nothing changed in between", async () => {
		const { starts, text } = await readStarts('const a = await tools.read({ path: "a.txt" });\ntext(a);');
		expect(text).toContain("alpha");
		expect(starts).toBe(1);
	});

	it("reads again after a mutating call", async () => {
		touched = 0;
		const { starts, text } = await readStarts(
			'await tools.touch_file({});\nconst a = await tools.read({ path: "a.txt" });\ntext(a);',
		);
		expect(touched).toBe(1);
		expect(text).toContain("alpha");
		expect(starts).toBe(2);
	});
});
