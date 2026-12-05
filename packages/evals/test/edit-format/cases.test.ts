// Offline checks of the edit-format eval's extra cases (OpenCode audit findings 11 and 17): no model is called.
import { describe, expect, it } from "vitest";
import { EDIT_CASES, MISS_HINT_CASES, MULTI_FILE_CASES, readsAfterEditError } from "../../src/edit-format/cases.ts";

describe("single-file cases", () => {
	it.each(EDIT_CASES)("$name plants one bug in the file the task names", ({ path, buggy, fixed, task }) => {
		const before = buggy.split("\n");
		const after = fixed.split("\n");
		expect(after).toHaveLength(before.length);
		expect(after.filter((line, index) => line !== before[index])).toHaveLength(1);
		expect(task).toContain(path);
	});
});

describe("multi-file cases", () => {
	it.each(MULTI_FILE_CASES)("$name changes every file and names it in the task", ({ files, task }) => {
		expect(files.length).toBeGreaterThan(1);
		for (const file of files) expect(file.fixed).not.toBe(file.buggy);
		expect(files.some((file) => task.includes(file.path))).toBe(true);
	});
});

describe("miss hint cases", () => {
	it("the wrong-indentation case quotes text that is not in the file", () => {
		const testCase = MISS_HINT_CASES[0];
		expect(testCase?.buggy).not.toContain("  for (const line of lines) {\n    if (line.length > 0) {");
		expect(testCase?.buggy).toContain("if (line.length > 0) {");
		expect(testCase?.fixed).not.toBe(testCase?.buggy);
	});

	it("the already-applied case starts with the new value and no old one", () => {
		const testCase = MISS_HINT_CASES[1];
		expect(testCase?.buggy).toContain("DEFAULT_TIMEOUT_MS = 30000;");
		expect(testCase?.buggy).not.toContain("10000");
		expect(testCase?.fixed).toBe(testCase?.buggy);
	});
});

describe("readsAfterEditError", () => {
	const call = (name: string) => ({
		role: "assistant",
		content: [{ type: "toolCall", id: "i", name, arguments: {} }],
	});
	const result = (toolName: string, isError: boolean) => ({ role: "toolResult", toolName, isError, content: [] });
	const run = (messages: unknown[]) => readsAfterEditError(messages as never);

	it("counts only reads after the first failed edit", () => {
		expect(run([call("read"), result("edit", true), call("read"), call("read"), result("edit", false)])).toBe(2);
	});

	it("is zero without a failed edit, and a failed other tool does not start the count", () => {
		expect(run([call("read"), result("edit", false), call("read")])).toBe(0);
		expect(run([result("bash", true), call("read")])).toBe(0);
		expect(run([])).toBe(0);
	});
});
