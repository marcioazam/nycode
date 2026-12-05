import assert from "node:assert/strict";
import { test } from "vitest";
import { ansiPlain, ctx, plain, result, theme, wrapped } from "./tool-render-fixtures.ts";

// U02-EXT37-001/002: the grep/find pattern and folder and the edit folder come from the model's arguments; the header
// draws them without terminal sequences (OSC 52 clipboard, screen clear, bidi override).
test("U02-EXT37-001/002: cabeçalhos de grep, find e edit sem sequências de terminal dos args", () => {
	const evil = "a\x1b]52;c;QQ==\x07\x1b[2J\u202eb";
	const rows = (name: string, args: Record<string, unknown>) =>
		wrapped(name).renderCall(args, ansiPlain, ctx({ args })).render(200).join("\n");
	for (const [name, args] of [
		["grep", { pattern: evil, path: `/work/proj/${evil}` }],
		["find", { pattern: evil }],
		["edit", { file_path: `/work/proj/${evil}/y.ts` }],
	] as const) {
		const out = rows(name, args);
		assert.ok(
			!out.includes("]52;") && !out.includes("\x1b[2J") && !out.includes("\u202e"),
			`${name}: ${JSON.stringify(out)}`,
		);
		// sanitizarTextoPlano drops the escapes and shows the bidi override as a visible `<U+202E>`.
		assert.ok(plain(out).includes("a<U+202E>b"), `${name}: ${plain(out)}`);
	}
});

// U02-EXT37-008: the first line of a tool error (it may echo a model path or file text) is drawn as plain text.
test("U02-EXT37-008: linha de erro das ferramentas sem sequências de terminal", () => {
	const evil = "a\x1b]52;c;QQ==\x07\x1b[2Jb";
	for (const name of ["read", "grep", "write"]) {
		const out = wrapped(name)
			.renderResult(
				result(`ENOENT ${evil}`),
				{ expanded: false, isPartial: false },
				theme,
				ctx({ isError: true, args: { path: "x" } }),
			)
			.render(200)
			.join("\n");
		assert.ok(!out.includes("]52;") && !out.includes("\x1b[2J"), `${name}: ${JSON.stringify(out)}`);
	}
});
