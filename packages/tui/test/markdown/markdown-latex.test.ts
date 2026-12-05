import assert from "node:assert";
import { describe, it } from "node:test";
import { Markdown } from "../../src/markdown/markdown.ts";
import { defaultMarkdownTheme } from "../test-themes.ts";
import { stripAnsi } from "./support/markdown-test-support.ts";

describe("Markdown component", () => {
	describe("LaTeX math", () => {
		it("renders inline dollar and parenthesis delimiters", () => {
			const markdown = new Markdown(
				String.raw`A map $\mathbb{C}^3 \to \mathbb{C}^3$, $xy$, $x-y$, $-x$, $\frac{1}{2}$, $\rightarrow$, and \(s \to \infty\).`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["A map ℂ³ → ℂ³, xy, x-y, -x, 1/2, →, and s → ∞."]);
		});

		it("renders display dollar delimiters without Markdown escape corruption", () => {
			const markdown = new Markdown(
				String.raw`Before

$$\{3x+2y,\; x \in \{0, \pm 1\}\}$$

after`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["Before", "", "{3x+2y, x ∈ {0, ± 1}}", "", "after"]);
		});

		it("renders display bracket delimiters", () => {
			const markdown = new Markdown(
				String.raw`Before

\[
E \approx \frac{0.1\ \text{lux}}{100\ \text{lm/W}}
\]

after`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["Before", "", "    0.1 lux", "E ≈ ────────", "    100 lm/W", "", "after"]);
		});

		it("aligns matrix rows with the opening delimiter", () => {
			const markdown = new Markdown(
				String.raw`Consider the matrix

\[
A=
\begin{pmatrix}
\pi & 0\\
0 & \frac{1}{\pi}
\end{pmatrix}.
\]`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["Consider the matrix", "", "A = ⎛ π │ 0   ⎞", "    ⎝ 0 │ 1/π ⎠."]);
		});

		it("renders lower limits beneath display operators", () => {
			const markdown = new Markdown(
				String.raw`\[
\lim_{x\to 0}\frac{\frac{\sin x}{x}-1}{\frac{e^x-1}{x}-1}=0
\]`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["     (sin x)/x-1", "lim  ─────────── = 0", "x→0  (eˣ-1)/x-1"]);
		});

		it("renders math inside lists and tables", () => {
			const markdown = new Markdown(
				String.raw`- Formula: $F_1 = u^2$

| Value |
| --- |
| $\mathbb{C}^3$ |`,
				0,
				0,
				defaultMarkdownTheme,
			);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());
			const output = lines.join("\n");

			assert.ok(output.includes("- Formula: F₁ = u²"));
			assert.ok(output.includes("│ ℂ³"));
		});

		it("does not treat currency, shell variables, or code spans as math", () => {
			const source = "Costs $5 and $10 or $8k–$12k; use `$x$`, $HOME, and $" + "{PATH}.";
			const markdown = new Markdown(source, 0, 0, defaultMarkdownTheme);

			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["Costs $5 and $10 or $8k–$12k; use $x$, $HOME, and $" + "{PATH}."]);

			const shellVariables = "Paths: $HOME/$USER and $XDG_CONFIG_HOME/$APP_CONFIG";
			const shellLines = new Markdown(shellVariables, 0, 0, defaultMarkdownTheme)
				.render(80)
				.map((line) => stripAnsi(line).trimEnd());
			assert.deepStrictEqual(shellLines, [shellVariables]);
		});

		it("keeps Markdown after an unclosed currency dollar sign", () => {
			const cases = [
				["Costs +$50 for **this** option.", ["Costs +$50 for this option."]],
				["**A:** costs +$50 (once).\n**B:** next.", ["A: costs +$50 (once).", "B: next."]],
				["**A:** costs $x + y\n**B:** next.", ["A: costs $x + y", "B: next."]],
			] as const;

			for (const [source, expected] of cases) {
				const lines = new Markdown(source, 0, 0, defaultMarkdownTheme)
					.render(80)
					.map((line) => stripAnsi(line).trimEnd());
				assert.deepStrictEqual(lines, expected);
			}
		});

		it("preserves unsupported and incomplete LaTeX exactly", () => {
			const cases = [String.raw`Unknown $x + \unknown{y}$ after`, String.raw`Streaming $\mathbb{C}^3`];

			for (const source of cases) {
				const markdown = new Markdown(source, 0, 0, defaultMarkdownTheme);
				const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());
				assert.deepStrictEqual(lines, [source]);
			}
		});

		it("preserves incomplete backslash delimiters while streaming", () => {
			const inline = new Markdown(String.raw`Map \(\mathbb{C}^3`, 0, 0, defaultMarkdownTheme);
			assert.deepStrictEqual(
				inline.render(80).map((line) => stripAnsi(line).trimEnd()),
				[String.raw`Map \(\mathbb{C}^3`],
			);

			const display = new Markdown("\\[\nx^2", 0, 0, defaultMarkdownTheme);
			assert.deepStrictEqual(
				display.render(80).map((line) => stripAnsi(line).trimEnd()),
				["\\[", "x^2"],
			);
		});

		it("does not render LaTeX inside escaped delimiters or code fences", () => {
			const source = [String.raw`Escaped \$x-y\$.`, "", "```text", String.raw`$\mathbb{C}^3$`, "```"].join("\n");
			const markdown = new Markdown(source, 0, 0, defaultMarkdownTheme);
			const lines = markdown.render(80).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(lines, ["Escaped $x-y$.", "", "```text", "  $\\mathbb{C}^3$", "```"]);
		});

		it("allows LaTeX rendering to be disabled", () => {
			const markdown = new Markdown(
				String.raw`$$
\widetilde Y_{sf}
=
(1-w_{sf})\mu_{sf}^{\mathrm{MAR}}
$$

Inline \(A_{sf}\)`,
				0,
				0,
				defaultMarkdownTheme,
				undefined,
				{
					renderLatex: false,
				},
			);

			assert.deepStrictEqual(
				markdown.render(80).map((line) => stripAnsi(line).trimEnd()),
				[
					"$$",
					String.raw`\widetilde Y_{sf}`,
					"=",
					String.raw`(1-w_{sf})\mu_{sf}^{\mathrm{MAR}}`,
					"$$",
					"",
					String.raw`Inline \(A_{sf}\)`,
				],
			);
		});

		// Regression test for https://github.com/earendil-works/pi/issues/11483
		it("falls back to raw source when display math is wider than the content width", () => {
			const source = [
				"\\[",
				String.raw`\frac{\partial^2 u}{\partial x^2} + \frac{\partial^2 u}{\partial y^2} = \sum_{i=1}^{n} \frac{1}{i^2} + \int_0^1 f(x)\,dx`,
				"\\]",
			].join("\n");
			const render = (width: number) =>
				new Markdown(source, 0, 0, defaultMarkdownTheme).render(width).map((line) => stripAnsi(line).trimEnd());

			assert.deepStrictEqual(render(40), [
				"∂² u   ∂² u   n   1   1",
				"──── + ──── = ∑   ── +∫ f(x) dx",
				"∂ x²   ∂ y²  i=1  i²  0",
			]);

			const narrow = render(30);
			assert.strictEqual(narrow[0], "\\[");
			assert.strictEqual(narrow[narrow.length - 1], "\\]");
			assert.ok(!narrow.some((line) => line.includes("─")));
			assert.ok(narrow.every((line) => line.length <= 30));
		});

		// Regression tests for https://github.com/earendil-works/pi/issues/11159
		describe("unclosed display math before tables (#11159)", () => {
			const table = ["| A | B |", "|---|---|", "| 1 | 2 |"];
			const renderedTable = ["┌───┬───┐", "│ A │ B │", "├───┼───┤", "│ 1 │ 2 │", "└───┴───┘"];
			const render = (source: string) =>
				new Markdown(source, 0, 0, defaultMarkdownTheme).render(80).map((line) => stripAnsi(line).trimEnd());

			it("renders a table after an orphan $$ opener", () => {
				const source = ["Intro", "", "$$", "", ...table, "", "After"].join("\n");
				assert.deepStrictEqual(render(source), ["Intro", "", "$$", "", ...renderedTable, "", "After"]);
			});

			it("renders a table after an orphan $$ opener with math-like content", () => {
				const source = ["$$", "x = 1", "", ...table].join("\n");
				assert.deepStrictEqual(render(source), ["$$", "x = 1", "", ...renderedTable]);
			});

			it("does not pair an unclosed $$ with a later $$ across a table", () => {
				const source = ["Intro", "", "$$", "x = 1", "", ...table, "", "$$", "y^2", "$$"].join("\n");
				assert.deepStrictEqual(render(source), ["Intro", "", "$$", "x = 1", "", ...renderedTable, "", "y²"]);
			});

			it("renders a single-column table with a pipe-free aligned delimiter after an orphan $$", () => {
				const source = ["$$", "", "| A |", ":---:", "| 1 |"].join("\n");
				assert.deepStrictEqual(render(source), ["$$", "", "┌───┐", "│ A │", "├───┤", "│ 1 │", "└───┘"]);
			});

			it("renders a table after an orphan \\[ opener", () => {
				const source = ["\\\\[", "x^2", "", ...table].join("\n");
				// "\\\\[" is an escaped backslash and "[": the old block start cut after the first character and left an empty row.
				assert.deepStrictEqual(render(source), ["\\[", "x^2", "", ...renderedTable]);
			});

			it("does not pair an unclosed \\[ with a later \\[ across a table", () => {
				const source = ["\\\\[", "x = 1", "", ...table, "", "\\\\[", "y^2", "\\\\]"].join("\n");
				assert.deepStrictEqual(render(source), ["\\[", "x = 1", "", ...renderedTable, "", "\\[", "y^2", "\\]"]);
			});

			it("renders a table with a pipe-free header after an orphan $$", () => {
				const source = ["$$", "x^2", "", "Value", "| --- |", "1"].join("\n");
				assert.deepStrictEqual(render(source), [
					"$$",
					"x^2",
					"",
					"┌───────┐",
					"│ Value │",
					"├───────┤",
					"│ 1     │",
					"└───────┘",
				]);
			});

			it("still renders closed multi-line display math followed by a table", () => {
				const source = ["$$", "a", "+ b", "$$", "", ...table].join("\n");
				assert.deepStrictEqual(render(source), ["a + b", "", ...renderedTable]);
			});
		});

		it("switches from raw to rendered math when a streamed delimiter closes", () => {
			const markdown = new Markdown(String.raw`Map $\mathbb{C}^3`, 0, 0, defaultMarkdownTheme);
			assert.deepStrictEqual(
				markdown.render(80).map((line) => stripAnsi(line).trimEnd()),
				[String.raw`Map $\mathbb{C}^3`],
			);

			markdown.setText(String.raw`Map $\mathbb{C}^3$`);

			assert.deepStrictEqual(
				markdown.render(80).map((line) => stripAnsi(line).trimEnd()),
				["Map ℂ³"],
			);
		});
	});
});
