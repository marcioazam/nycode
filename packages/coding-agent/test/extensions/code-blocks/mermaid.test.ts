// Achado 08 (A-09): closed ```mermaid flowcharts are drawn when they fit; anything else stays the source code block.
import { Markdown } from "@nycode/tui";
import { describe, expect, it } from "vitest";
import { renderMermaid } from "../../../src/core/mermaid/mermaid.ts";
import { blockId } from "../../../src/extensions/code-blocks/blocks.ts";
import codeBlocks, { recall } from "../../../src/extensions/code-blocks/index.ts";
import { getMarkdownTheme, initTheme } from "../../../src/modes/interactive/theme/theme.ts";

const drawn = (source: string, width = 80) => {
	const out = renderMermaid(source, width, false);
	if (out.kind !== "rendered") throw new Error(`fallback: ${out.reason}`);
	return out.lines;
};

describe("renderMermaid", () => {
	it("stacks a top-down chain of boxes with arrows and edge labels", () => {
		expect(drawn("graph TD\n  A[Start] --> B(Build)\n  B -->|ok| C{Ship?}")).toEqual([
			"┌───────┐",
			"│ Start │",
			"└───────┘",
			"    │",
			"    ▼",
			"┌───────┐",
			"│ Build │",
			"└───────┘",
			"    │ ok",
			"    ▼",
			"┌───────┐",
			"│ Ship? │",
			"└───────┘",
		]);
	});

	it("lays a left-right chain side by side, with -- text --> labels", () => {
		expect(drawn("flowchart LR; A[read] -- parse --> B[eval]; B ==> C")).toEqual([
			"┌──────┐          ┌──────┐   ┌───┐",
			"│ read │─ parse ─▶│ eval │──▶│ C │",
			"└──────┘          └──────┘   └───┘",
		]);
	});

	it("draws a tree as an indented tree, ignoring style lines and comments", () => {
		const lines = drawn(
			'graph TD\n%% a comment\nA["root"] --> B\nA -->|no| C\nB --> D\nstyle A fill:#f9f\nclassDef x fill:red',
		);
		expect(lines).toEqual(["[root]", "├──▶ [B]", "│    └──▶ [D]", "└─ no ─▶ [C]"]);
	});

	it.each([
		["sequenceDiagram\nA->>B: hi", "warnings"],
		["graph TD\nsubgraph x\nA-->B\nend", "warnings"],
		["graph TD\nA-->C\nB-->C", "warnings"],
		["graph TD\nA-->B\nB-->A", "warnings"],
		["graph TD\nA-->A", "warnings"],
		["graph TD\nA ~~~ B", "warnings"],
		["graph TD", "warnings"],
	])("falls back on %j (%s)", (source, reason) => {
		expect(renderMermaid(source, 80, false)).toEqual({ kind: "fallback", reason });
	});

	it("falls back while the fence is open and when the drawing is wider than the space", () => {
		expect(renderMermaid("graph TD\nA-->B", 80, true)).toEqual({ kind: "fallback", reason: "open-fence" });
		expect(renderMermaid(`graph LR\nA[${"x".repeat(30)}] --> B[${"y".repeat(30)}]`, 40, false)).toEqual({
			kind: "fallback",
			reason: "too-wide",
		});
	});

	it("rejects malformed edges with many spaces in linear time and keeps --!> invalid", () => {
		const started = performance.now();
		expect(renderMermaid(`graph TD\nA -- ${" ".repeat(20_000)}x`, 80, false)).toEqual({
			kind: "fallback",
			reason: "warnings",
		});
		expect(renderMermaid(`graph TD\nA -- ,${" ".repeat(20_000)}x`, 80, false)).toEqual({
			kind: "fallback",
			reason: "warnings",
		});
		expect(performance.now() - started).toBeLessThan(200);
		expect(renderMermaid("graph TD\nA --!> B", 80, false)).toEqual({ kind: "fallback", reason: "warnings" });
		expect(renderMermaid("graph TD\nA -- x --!> B", 80, false)).toEqual({ kind: "fallback", reason: "warnings" });
		expect(drawn("graph LR\nA --- B -.->|step| C")).toEqual([
			"┌───┐   ┌───┐         ┌───┐",
			"│ A │──▶│ B │─ step ─▶│ C │",
			"└───┘   └───┘         └───┘",
		]);
	});
});

describe("mermaid blocks in markdown", () => {
	initTheme("dark");
	codeBlocks({ on: () => {} } as never);
	const render = (text: string, width = 80) =>
		new Markdown(text, 0, 0, getMarkdownTheme())
			.render(width)
			.join("\n")
			.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x07]*\x07/g, "");

	it("draws a closed flowchart that fits and keeps its source for the copy button", () => {
		const source = "graph TD\nA[Start] --> B[End]";
		const out = render(`\`\`\`mermaid\n${source}\n\`\`\``);
		expect(out).toContain("│ Start │");
		expect(out).toContain("▼");
		expect(out).not.toContain("-->");
		expect(recall(blockId(source))).toBe(source);
	});

	it("shows the source while the fence is still open, or when it does not fit", () => {
		expect(render("```mermaid\ngraph TD\nA[Start] --> B")).toContain("-->");
		expect(render(`\`\`\`mermaid\ngraph LR\nA[${"x".repeat(40)}] --> B[${"y".repeat(40)}]\n\`\`\``, 60)).toContain(
			"-->",
		);
	});
});
