// Line-number prefixes copied into an edit (NYCODE_EDIT_MATCHERS, ZCode audit finding 24).
import { describe, expect, it, vi } from "vitest";
import { createEditTool } from "../../../../../src/core/tools/file-mutation/edit.ts";
import { stripLineNumberPrefixes } from "../../../../../src/core/tools/file-mutation/edit-line-prefix.ts";

const content = "function f() {\n\treturn 1;\n}\n";

/** Run the edit tool against `content` in memory and return what it wrote. */
async function editInMemory(
	edits: Array<{ oldText: string; newText: string }>,
	options: { stripLineNumberPrefixes?: boolean } = { stripLineNumberPrefixes: true },
): Promise<string | undefined> {
	let written: string | undefined;
	const tool = createEditTool(process.cwd(), {
		...options,
		operations: {
			access: async () => {},
			readFile: async () => Buffer.from(content),
			writeFile: async (_path, text) => {
				written = text;
			},
		},
	});
	await tool.execute("call-1", { path: "f.ts", edits });
	return written;
}

describe("stripLineNumberPrefixes", () => {
	it("strips cat -n prefixes from oldText and newText", async () => {
		const written = await editInMemory([
			{ oldText: "     2\t\treturn 1;\n     3\t}", newText: "     2\t\treturn 2;\n     3\t}" },
		]);
		expect(written).toBe("function f() {\n\treturn 2;\n}\n");
	});

	it("strips arrow prefixes and keeps an unprefixed newText", async () => {
		const written = await editInMemory([
			{ oldText: "1→function f() {\n2→\treturn 1;", newText: "const f = () => 1;" },
		]);
		expect(written).toBe("const f = () => 1;\n}\n");
	});

	it("leaves an oldText that already matches", () => {
		const edits = [{ oldText: "\treturn 1;", newText: "\treturn 2;" }];
		expect(stripLineNumberPrefixes(content, edits)[0]).toBe(edits[0]);
	});

	it("leaves prefixes whose numbers are not consecutive", () => {
		const edits = [{ oldText: "1|function f() {\n3|\treturn 1;", newText: "x" }];
		expect(stripLineNumberPrefixes(content, edits)[0]).toBe(edits[0]);
	});

	it("leaves prefixes with mixed separators", () => {
		const edits = [{ oldText: "1|function f() {\n2\t\treturn 1;", newText: "x" }];
		expect(stripLineNumberPrefixes(content, edits)[0]).toBe(edits[0]);
	});

	it("leaves an oldText that matches neither with nor without prefixes", () => {
		const edits = [{ oldText: "1|nothing\n2|here", newText: "x" }];
		expect(stripLineNumberPrefixes(content, edits)[0]).toBe(edits[0]);
	});

	it("is off without NYCODE_EDIT_MATCHERS=1", async () => {
		await expect(editInMemory([{ oldText: "2|\treturn 1;", newText: "2|\treturn 2;" }], {})).rejects.toThrow(
			"Could not find the exact text",
		);
	});

	it("follows NYCODE_EDIT_MATCHERS=1", async () => {
		vi.stubEnv("NYCODE_EDIT_MATCHERS", "1");
		const written = await editInMemory([{ oldText: "2|\treturn 1;", newText: "2|\treturn 2;" }], {});
		expect(written).toBe("function f() {\n\treturn 2;\n}\n");
	});
});
