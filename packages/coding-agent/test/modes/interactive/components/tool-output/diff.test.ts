import chalk from "chalk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderDiff } from "../../../../../src/modes/interactive/components/tool-output/diff.ts";
import { theme } from "../../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

describe("renderDiff", () => {
	const savedChalkLevel = chalk.level;
	beforeAll(() => {
		// Non-TTY test workers start with chalk.level === 0, where theme.inverse(text) returns bare text.
		chalk.level = 1;
		initTheme("dark");
	});
	afterAll(() => {
		chalk.level = savedChalkLevel;
	});

	it.each([
		{
			name: "text is inserted at the start of a line",
			diff: "-83   await commitRecordingChunk({\n+83   const result = await commitRecordingChunk({",
			expected: ["-83   await commitRecordingChunk({", "+83   const result = await commitRecordingChunk({"],
		},
		{
			name: "indented text is replaced",
			diff: "-12     const value = oldValue\n+12     const value = newValue",
			expected: ["-12     const value = oldValue", "+12     const value = newValue"],
		},
	])("preserves indentation when $name", ({ diff, expected }) => {
		const rendered = renderDiff(diff);

		expect(stripAnsi(rendered).split("\n")).toEqual(expected);
	});

	it("shows a block of several removed and added lines as is, without intra-line highlighting", () => {
		const rendered = renderDiff(" 1 keep\n-2 old a\n-3 old b\n+2 new\n 4 tail");

		expect(stripAnsi(rendered).split("\n")).toEqual([" 1 keep", "-2 old a", "-3 old b", "+2 new", " 4 tail"]);
		expect(theme.inverse("new")).not.toBe("new");
		expect(rendered).not.toContain(theme.inverse("new"));
	});

	it("does not highlight shared indentation as an insertion", () => {
		const rendered = renderDiff(
			"-83   await commitRecordingChunk({\n+83   const result = await commitRecordingChunk({",
		);
		const inverseInsertion = theme.inverse("const result = ");

		expect(rendered.indexOf("+83   ")).toBeLessThan(rendered.indexOf(inverseInsertion));
		expect(rendered).toContain(inverseInsertion);
	});

	it("sanitizes bidi overrides, embedded ANSI, CR, and invisible tags across parsed and unparsed lines", () => {
		const diff = [
			"-1 \tbidi\u202Eold\r\x1b[31m\u{E0041}",
			"+1 \tbidi\u202Enew\r\x1b]8;;https://evil\x07link\x1b]8;;\x07",
			"unparsed\u202E\x1b[32mraw\u{E0041}",
		].join("\n");

		const plain = stripAnsi(renderDiff(diff)).split("\n");
		expect(plain[0]).toBe("-1    bidi<U+202E>old");
		expect(plain[1]).toBe("+1    bidi<U+202E>newlink");
		expect(plain[2]).toBe("unparsed<U+202E>raw");
		for (const line of plain) {
			expect(line).not.toContain("\u202E");
			expect(line).not.toContain("\r");
			expect(line).not.toContain("\u{E0041}");
		}
	});
});
