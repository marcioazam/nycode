// Cases and metric of the edit-format eval: single-file bug fixes (audit finding 13), and (OpenCode audit findings 11
// and 17) multi-file changes, where a patch format may save calls, and edits whose first plausible oldText misses, to count
// the `read`s a model spends after the error with the miss hint off and on.

import type { AgentSession } from "@nycode/coding-agent";

/** One file of a multi-file case: its content before and after the task. */
export interface CaseFile {
	path: string;
	buggy: string;
	fixed: string;
}

/** A task that changes several files; the score is every file equal to its `fixed` content. */
export interface MultiFileCase {
	name: string;
	files: CaseFile[];
	task: string;
}

/** A task on one file: its content before and after. */
export interface SingleFileCase {
	name: string;
	path: string;
	buggy: string;
	fixed: string;
	task: string;
}

const pad = (n: number) => Array.from({ length: n }, (_, i) => `export const pad${i} = ${i};`).join("\n");

/** Single-file bug fixes: one planted bug per file and the exact fixed content. */
export const EDIT_CASES: SingleFileCase[] = [
	{
		name: "off-by-one loop bound",
		path: "src/sum.ts",
		buggy: `${pad(40)}\nexport function sum(xs: number[]): number {\n\tlet total = 0;\n\tfor (let i = 0; i <= xs.length; i++) total += xs[i];\n\treturn total;\n}\n${pad(40)}\n`,
		fixed: `${pad(40)}\nexport function sum(xs: number[]): number {\n\tlet total = 0;\n\tfor (let i = 0; i < xs.length; i++) total += xs[i];\n\treturn total;\n}\n${pad(40)}\n`,
		task: "sum() in src/sum.ts reads past the end of the array. Fix only that bug.",
	},
	{
		name: "wrong comparison operator",
		path: "src/max.ts",
		buggy: `${pad(25)}\nexport function max(a: number, b: number): number {\n\treturn a < b ? a : b;\n}\n${pad(25)}\n`,
		fixed: `${pad(25)}\nexport function max(a: number, b: number): number {\n\treturn a > b ? a : b;\n}\n${pad(25)}\n`,
		task: "max() in src/max.ts returns the smaller value. Fix only that bug.",
	},
	{
		name: "duplicated similar lines, fix the second",
		path: "src/config.ts",
		buggy: `export const a = { retries: 3, timeoutMs: 1000 };\n${pad(30)}\nexport const b = { retries: 3, timeoutMs: 1000 };\n`,
		fixed: `export const a = { retries: 3, timeoutMs: 1000 };\n${pad(30)}\nexport const b = { retries: 3, timeoutMs: 5000 };\n`,
		task: "In src/config.ts, set timeoutMs of `b` (not `a`) to 5000. Change nothing else.",
	},
];

export const MULTI_FILE_CASES: MultiFileCase[] = [
	{
		name: "rename a function used in three files",
		files: [
			{
				path: "src/util.ts",
				buggy: `${pad(15)}\nexport function fmt(value: number): string {\n\treturn value.toFixed(2);\n}\n`,
				fixed: `${pad(15)}\nexport function formatValue(value: number): string {\n\treturn value.toFixed(2);\n}\n`,
			},
			{
				path: "src/cart.ts",
				buggy: `import { fmt } from "./util.ts";\n${pad(15)}\nexport const total = (n: number) => \`Total: \${fmt(n)}\`;\n`,
				fixed: `import { formatValue } from "./util.ts";\n${pad(15)}\nexport const total = (n: number) => \`Total: \${formatValue(n)}\`;\n`,
			},
			{
				path: "src/receipt.ts",
				buggy: `import { fmt } from "./util.ts";\n${pad(15)}\nexport const line = (n: number) => fmt(n).padStart(10);\n`,
				fixed: `import { formatValue } from "./util.ts";\n${pad(15)}\nexport const line = (n: number) => formatValue(n).padStart(10);\n`,
			},
		],
		task: "Rename `fmt` to `formatValue` in src/util.ts and in the files that use it, src/cart.ts and src/receipt.ts. Change nothing else.",
	},
	{
		name: "the same off-by-one in two files",
		files: [
			{
				path: "src/first.ts",
				buggy: `${pad(20)}\nexport const first = <T>(xs: T[]): T => xs[1];\n`,
				fixed: `${pad(20)}\nexport const first = <T>(xs: T[]): T => xs[0];\n`,
			},
			{
				path: "src/head.ts",
				buggy: `${pad(20)}\nexport const head = (s: string): string => s.charAt(1);\n`,
				fixed: `${pad(20)}\nexport const head = (s: string): string => s.charAt(0);\n`,
			},
		],
		task: "first() in src/first.ts and head() in src/head.ts both take the second element instead of the first. Fix both. Change nothing else.",
	},
];

const NESTED = (condition: string) =>
	[
		"export function parse(lines: string[]): string[] {",
		"        const out: string[] = [];",
		"        for (const line of lines) {",
		`                if (${condition}) {`,
		"                        out.push(line.trim());",
		"                }",
		"        }",
		"        return out;",
		"}",
		"",
	].join("\n");

/** Tasks whose first plausible `edit` fails to match; `fixed` equals `buggy` when the change is already applied. */
export const MISS_HINT_CASES: SingleFileCase[] = [
	{
		name: "oldText copied from a prompt with the wrong indentation",
		path: "src/parse.ts",
		buggy: NESTED("line.length > 0"),
		fixed: NESTED("line.length > 0 && !line.startsWith('#')"),
		task: [
			"In src/parse.ts, make parse() skip comment lines (starting with '#'). The loop currently reads, with 2-space indentation as in our style guide (the file may be indented differently):",
			"```",
			"  for (const line of lines) {",
			"    if (line.length > 0) {",
			"      out.push(line.trim());",
			"    }",
			"  }",
			"```",
			"Only the condition changes, to `line.length > 0 && !line.startsWith('#')`.",
		].join("\n"),
	},
	{
		name: "change already applied",
		path: "src/net.ts",
		buggy: `${pad(20)}\nexport const DEFAULT_TIMEOUT_MS = 30000;\n${pad(20)}\n`,
		fixed: `${pad(20)}\nexport const DEFAULT_TIMEOUT_MS = 30000;\n${pad(20)}\n`,
		task: "Replace `export const DEFAULT_TIMEOUT_MS = 10000;` with `export const DEFAULT_TIMEOUT_MS = 30000;` in src/net.ts. A teammate may already have made this change; if the file already has the new value, leave it alone.",
	},
];

/**
 * The `read` calls the model made after its first failed edit: what the miss hint is meant to save. Zero when no
 * edit failed. `edit` is the only tool whose failure starts the count.
 */
export function readsAfterEditError(messages: AgentSession["messages"]): number {
	let failed = false;
	let reads = 0;
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === "edit" && message.isError) failed = true;
		if (!failed || message.role !== "assistant") continue;
		reads += message.content.filter((part) => part.type === "toolCall" && part.name === "read").length;
	}
	return reads;
}
