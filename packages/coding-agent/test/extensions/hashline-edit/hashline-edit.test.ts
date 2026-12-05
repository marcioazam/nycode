// Audit finding 13: NYCODE_EDIT_MODE=hashline tags read lines, adds edit_lines and cleans copied tags.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtensionAPI, ToolDefinition } from "../../../src/core/extensions/types.ts";
import { applyLineEdit, lineTag } from "../../../src/extensions/hashline-edit/hashline.ts";
import hashlineEdit from "../../../src/extensions/hashline-edit/index.ts";

type Handler = (event: any, ctx: any) => any;

function load(env: Record<string, string>) {
	const handlers: Record<string, Handler> = {};
	const tools: Record<string, ToolDefinition> = {};
	hashlineEdit(
		{
			on: (name: string, fn: Handler) => {
				handlers[name] = fn;
			},
			registerTool: (tool: ToolDefinition) => {
				tools[tool.name] = tool;
			},
		} as unknown as ExtensionAPI,
		env,
	);
	return { handlers, tools };
}

describe("hashline edit mode", () => {
	it("is off without NYCODE_EDIT_MODE=hashline", () => {
		const { handlers, tools } = load({});
		expect(Object.keys(handlers)).toEqual([]);
		expect(Object.keys(tools)).toEqual([]);
	});

	it("tags the file lines of a read from its first line and keeps the notice", () => {
		const { handlers } = load({ NYCODE_EDIT_MODE: "hashline" });
		const result = handlers.tool_result(
			{
				toolName: "read",
				isError: false,
				details: { range: { absolutePath: "/f", startLine: 10, endLine: 11, totalLines: 50 } },
				content: [{ type: "text", text: "a\nb\n\n[39 more lines in file. Use offset=12 to continue.]" }],
			},
			{},
		);
		expect(result.content[0].text).toBe(
			`10#${lineTag("a")}|a\n11#${lineTag("b")}|b\n\n[39 more lines in file. Use offset=12 to continue.]`,
		);
	});

	it("strips tags copied into edit text", () => {
		const { handlers } = load({ NYCODE_EDIT_MODE: "hashline" });
		const input = { path: "f", edits: [{ oldText: "3#abcd|const a = 1;", newText: "3#abcd|const a = 2;" }] };
		handlers.tool_call({ toolName: "edit", input }, {});
		expect(input.edits[0]).toEqual({ oldText: "const a = 1;", newText: "const a = 2;" });
	});

	it("edit_lines replaces a checked range and refuses a stale view", async () => {
		const dir = mkdtempSync(join(tmpdir(), "hashline-"));
		writeFileSync(join(dir, "f.ts"), "one\r\ntwo\r\nthree\r\n");
		const { tools } = load({ NYCODE_EDIT_MODE: "hashline" });
		const ctx = { cwd: dir } as never;
		const params = { path: "f.ts", startLine: 2, startTag: lineTag("two"), endLine: 2, endTag: lineTag("two") };
		await tools.edit_lines.execute("e", { ...params, newText: "TWO\nTWO-B" } as never, undefined, undefined, ctx);
		expect(readFileSync(join(dir, "f.ts"), "utf8")).toBe("one\r\nTWO\r\nTWO-B\r\nthree\r\n");
		await expect(
			tools.edit_lines.execute("e", { ...params, newText: "x" } as never, undefined, undefined, ctx),
		).rejects.toThrow("Line 2 changed");
	});

	// ohmypi audit review: paths resolve as edit resolves them (a leading @ is the model's file mention).
	it("edit_lines resolves an @-prefixed path inside the cwd, like edit", async () => {
		const dir = mkdtempSync(join(tmpdir(), "hashline-"));
		writeFileSync(join(dir, "f.ts"), "one\n");
		const { tools } = load({ NYCODE_EDIT_MODE: "hashline" });
		const params = { path: "@f.ts", startLine: 1, startTag: lineTag("one"), endLine: 1, endTag: lineTag("one") };
		await tools.edit_lines.execute("e", { ...params, newText: "ONE" } as never, undefined, undefined, {
			cwd: dir,
		} as never);
		expect(readFileSync(join(dir, "f.ts"), "utf8")).toBe("ONE\n");
	});

	it("accepts a tag copied with its # or in upper case (found by the edit-format eval)", () => {
		const tag = lineTag("b");
		const edit = { startLine: 2, endLine: 2, newText: "B" };
		expect(applyLineEdit("a\nb", { ...edit, startTag: `#${tag}`, endTag: tag.toUpperCase() })).toBe("a\nB");
	});

	it("rejects an invalid range", () => {
		expect(() => applyLineEdit("a", { startLine: 2, endLine: 1, startTag: "", endTag: "", newText: "" })).toThrow(
			"Invalid range",
		);
	});
});
