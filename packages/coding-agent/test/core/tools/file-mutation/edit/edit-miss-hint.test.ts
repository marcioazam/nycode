// OpenCode audit finding 11 (experimental.editMissHint): a hint on the "could not find" error of `edit`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEditTool } from "../../../../../src/core/tools/file-mutation/edit.ts";
import { missHint } from "../../../../../src/core/tools/file-mutation/edit-miss-hint.ts";

const file = [
	"function total(xs) {",
	"\tlet sum = 0;",
	"\tfor (const x of xs) sum += x;",
	"\treturn sum;",
	"}",
	"",
].join("\n");

afterEach(() => vi.unstubAllEnvs());

/** Run the edit tool against `content` in memory; `missHint` undefined leaves the default (env) in charge. */
async function edit(content: string, oldText: string, newText: string, hint?: boolean): Promise<string> {
	const tool = createEditTool(process.cwd(), {
		...(hint === undefined ? {} : { missHint: hint }),
		operations: {
			access: async () => {},
			readFile: async () => Buffer.from(content),
			writeFile: async () => {},
		},
	});
	try {
		await tool.execute("call-1", { path: "f.js", edits: [{ oldText, newText }] });
	} catch (error) {
		return (error as Error).message;
	}
	return "";
}

describe("missHint", () => {
	it("says the edit may already be applied when newText is in the file", () => {
		const hint = missHint(file, "\tlet total = 0;", "\tfor (const x of xs)    sum += x;");
		expect(hint).toBe("newText is already in the file, so this edit may already be applied.");
	});

	it("does not call a short newText applied", () => {
		expect(missHint(file, "\tlet total = 1;", "sum")).toBeUndefined();
	});

	it("shows the closest lines, numbered like read, when the indentation is wrong", () => {
		const hint = missHint(file, "let sum = 0;\nfor (const x of xs) sum += x;\nreturn sum;", "x");
		expect(hint).toBe(
			[
				"The closest lines in the file:",
				"2\t\tlet sum = 0;",
				"3\t\tfor (const x of xs) sum += x;",
				"4\t\treturn sum;",
			].join("\n"),
		);
	});

	it("still finds the start when one line of oldText is wrong (half of the lines agree)", () => {
		const hint = missHint(file, "let sum = 0;\nfor (const y of ys) sum += y;", "x");
		expect(hint).toContain("2\t\tlet sum = 0;");
	});

	it("gives no hint without a quorum", () => {
		expect(missHint(file, "let sum = 0;\nfoo();\nbar();\nbaz();", "x")).toBeUndefined();
	});

	it("gives no hint when nothing resembles oldText", () => {
		expect(missHint(file, "class Unrelated {}", "x")).toBeUndefined();
	});

	it("gives no hint when two places tie", () => {
		expect(missHint("a = 1;\nb = 2;\na = 1;\n", "  a = 1;", "x")).toBeUndefined();
	});

	it("gives no hint for an empty file or a blank oldText", () => {
		expect(missHint("", "let sum = 0;", "x")).toBeUndefined();
		expect(missHint(file, "  \n ", "x")).toBeUndefined();
	});

	it("reads CRLF files and oldText the same as LF", () => {
		const hint = missHint(file.replaceAll("\n", "\r\n"), "let sum = 0;\r\nfor (const x of xs) sum += x;", "x");
		expect(hint).toBe("The closest lines in the file:\n2\t\tlet sum = 0;\n3\t\tfor (const x of xs) sum += x;");
	});

	it("shows at most 12 lines of 200 characters", () => {
		const long = Array.from({ length: 30 }, (_, i) => `line${i} ${"x".repeat(300)}`).join("\n");
		const hint = missHint(long, long.replaceAll("line", "  line"), "x") ?? "";
		const shown = hint.split("\n").slice(1);
		expect(shown).toHaveLength(12);
		expect(shown[0]).toBe(` 1\tline0 ${"x".repeat(200 - "line0 ".length)}`);
		expect(shown[11]?.startsWith("12\tline11 ")).toBe(true);
	});
});

describe("edit with the hint", () => {
	it("appends the hint to the error when the option is on", async () => {
		const message = await edit(file, "let sum = 0;\nfor (const x of xs) sum += x;", "x", true);
		expect(message).toContain("Could not find the exact text in f.js.");
		expect(message).toContain("The closest lines in the file:\n2\t\tlet sum = 0;\n3\t\tfor");
	});

	it("names an already applied edit", async () => {
		const message = await edit(file, "\tlet total = 0;", "\tfor (const x of xs) sum += x;\n\treturn sum;", true);
		expect(message).toContain("this edit may already be applied");
	});

	it("keeps the plain error when the option is off", async () => {
		const message = await edit(file, "let sum = 0;\nfor (const x of xs) sum += x;", "x", false);
		expect(message).toMatch(
			/whitespace and newlines\. Re-read the relevant line range with the read tool before retrying\.$/,
		);
		expect(message).not.toContain("closest lines");
	});

	it("is off by default and follows NYCODE_EXP_EDIT_MISS_HINT=1", async () => {
		expect(await edit(file, "let sum = 0;\nfor (const x of xs) sum += x;", "x")).not.toContain("closest lines");
		vi.stubEnv("NYCODE_EXP_EDIT_MISS_HINT", "1");
		expect(await edit(file, "let sum = 0;\nfor (const x of xs) sum += x;", "x")).toContain("closest lines");
	});
});
