// Edit-format eval (audit finding 13, step 1): the same bug fixes through the current
// `edit` (oldText/newText), through the hashline-lite prototype (`read_tagged` + `edit_lines`) and through
// `apply_patch` (OpenCode audit finding 17, also on multi-file changes, where a patch may save calls).
// Each arm scores exact-file correctness; the harness records input/output tokens and cost per run,
// so the suites compare accuracy against the extra input the format costs. A second group (finding 11) runs edits
// whose first plausible oldText misses with `experimental.editMissHint` off and on, and reports the `read`s after
// the error. Paid: runs only with NYCODE_PROVIDER/NYCODE_MODEL set
// (npm run eval:edit -w packages/evals).

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApplyPatchTool } from "@nycode/coding-agent";
import { expect } from "vitest";
import { describeEval } from "vitest-evals";
import { EDIT_CASES, MISS_HINT_CASES, MULTI_FILE_CASES, readsAfterEditError } from "../src/edit-format/cases.ts";
import { hashlineTools } from "../src/edit-format/hashline-lite.ts";
import { createNycodeCodingAgentHarness } from "../src/harness.ts";

const ARMS = [
	{ arm: "replace (edit oldText/newText)", tools: ["read", "edit"], customTools: [] },
	{
		arm: "hashline-lite (read_tagged + edit_lines)",
		tools: ["read_tagged", "edit_lines"],
		customTools: hashlineTools(),
	},
	{ arm: "apply_patch", tools: ["read", "apply_patch"], customTools: [createApplyPatchTool()] },
] as const;

for (const { arm, tools, customTools } of ARMS) {
	for (const testCase of EDIT_CASES) {
		const harness = createNycodeCodingAgentHarness({
			name: `edit-format ${arm}`,
			tools: [...tools],
			customTools: [...customTools],
			workspaceFiles: { [testCase.path]: testCase.buggy },
			output: async ({ session }) => readFile(join(session.sessionManager.getCwd(), testCase.path), "utf8"),
		});
		describeEval(`Edit format: ${arm}`, { harness }, (it) => {
			it(testCase.name, async ({ run }) => {
				const result = await run(`${testCase.task} Use the file tools; do not run shell commands.`);
				expect(result.output).toBe(testCase.fixed);
				expect(result.usage.totalTokens).toBeGreaterThan(0);
			});
		});
	}
}

// Multi-file changes: every file must end equal to its fixed content.
for (const { arm, tools, customTools } of ARMS) {
	for (const testCase of MULTI_FILE_CASES) {
		const harness = createNycodeCodingAgentHarness({
			name: `edit-format multi-file ${arm}`,
			tools: [...tools],
			customTools: [...customTools],
			workspaceFiles: Object.fromEntries(testCase.files.map((file) => [file.path, file.buggy])),
			output: async ({ session }) =>
				Object.fromEntries(
					await Promise.all(
						testCase.files.map(async (file) => [
							file.path,
							await readFile(join(session.sessionManager.getCwd(), file.path), "utf8"),
						]),
					),
				),
		});
		describeEval(`Edit format, multi-file: ${arm}`, { harness }, (it) => {
			it(testCase.name, async ({ run }) => {
				const result = await run(`${testCase.task} Use the file tools; do not run shell commands.`);
				expect(result.output).toEqual(Object.fromEntries(testCase.files.map((file) => [file.path, file.fixed])));
				expect(result.usage.totalTokens).toBeGreaterThan(0);
			});
		});
	}
}

// Miss hint (finding 11): same cases with the hint off and on; compare `readsAfterError` between the two suites.
for (const hint of [false, true]) {
	const arm = `replace (edit), miss hint ${hint ? "on" : "off"}`;
	for (const testCase of MISS_HINT_CASES) {
		const harness = createNycodeCodingAgentHarness({
			name: `edit-format ${arm}`,
			tools: ["read", "edit"],
			workspaceFiles: { [testCase.path]: testCase.buggy },
			output: async ({ session }) => ({
				content: await readFile(join(session.sessionManager.getCwd(), testCase.path), "utf8"),
				readsAfterError: readsAfterEditError(session.messages),
			}),
		});
		describeEval(`Edit format: ${arm}`, { harness }, (it) => {
			it(testCase.name, async ({ run }) => {
				// The edit tool reads the flag when the session builds its tools, which happens inside run().
				const previous = process.env.NYCODE_EXP_EDIT_MISS_HINT;
				process.env.NYCODE_EXP_EDIT_MISS_HINT = hint ? "1" : "0";
				try {
					const result = await run(`${testCase.task} Use the file tools; do not run shell commands.`);
					expect(result.output).toMatchObject({ content: testCase.fixed });
					expect(result.usage.totalTokens).toBeGreaterThan(0);
				} finally {
					if (previous === undefined) delete process.env.NYCODE_EXP_EDIT_MISS_HINT;
					else process.env.NYCODE_EXP_EDIT_MISS_HINT = previous;
				}
			});
		});
	}
}
