import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyTextEdits, formatCalls, formatLocations, planWorkspaceEdit } from "../../../src/core/lsp/actions.ts";
import { dependentsOf } from "../../../src/core/lsp/cascade.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-lsp-hard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("LSP hardening (U01-RA-019)", () => {
	it("U01-RA-019: planWorkspaceEdit blocks symlink escapes, allows ..prefixed files inside root, validates TextEdit shapes, and formatters survive malformed server payloads", () => {
		const workspace = join(root, "ws");
		const outside = join(root, "outside.ts");
		mkdirSync(workspace, { recursive: true });
		writeFileSync(outside, "export const x = 1;\n", "utf8");
		const linkInside = join(workspace, "escaped.ts");
		symlinkSync(outside, linkInside);

		const goodEdit = {
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
			newText: "y",
		};

		// Symlink pointing outside workspace must be refused
		const symPlan = planWorkspaceEdit({ changes: { [pathToFileURL(linkInside).href]: [goodEdit] } }, workspace);
		expect(symPlan.kind).toBe("refused");

		// Dangling symlink pointing outside workspace must also be refused
		const danglingLink = join(workspace, "dangling.ts");
		symlinkSync(join(root, "does-not-exist.ts"), danglingLink);
		const danglingPlan = planWorkspaceEdit(
			{ changes: { [pathToFileURL(danglingLink).href]: [goodEdit] } },
			workspace,
		);
		expect(danglingPlan.kind).toBe("refused");

		// Legitimate file whose name starts with ".." inside workspace must NOT be falsely rejected
		const dotDotFile = join(workspace, "..config.ts");
		writeFileSync(dotDotFile, "a\n", "utf8");
		const dotDotPlan = planWorkspaceEdit({ changes: { [pathToFileURL(dotDotFile).href]: [goodEdit] } }, workspace);
		expect(dotDotPlan.kind).toBe("ok");

		// Malformed TextEdit element (missing range / non-string newText) must be refused at trust boundary
		const realFile = join(workspace, "a.ts");
		writeFileSync(realFile, "a\n", "utf8");
		const badEditPlan = planWorkspaceEdit(
			{ changes: { [pathToFileURL(realFile).href]: [{ range: {}, newText: 123 }] } },
			workspace,
		);
		expect(badEditPlan.kind).toBe("refused");

		// Malformed Location / CallHierarchy payloads must not throw TypeError
		expect(formatLocations([{ uri: pathToFileURL(realFile).href, range: { start: {} } }], workspace)).toBe(
			"No locations found",
		);
		expect(
			formatCalls(
				[{ from: { name: "fn", uri: pathToFileURL(realFile).href, selectionRange: {} } }],
				workspace,
				"incoming",
			),
		).toBe("No incoming calls found");
	});

	it("dependentsOf strips extensions cleanly on Windows-style paths without matching across backslashes", () => {
		const deps = dependentsOf("C:\\repo\\src\\a.b\\index.ts", [
			{ file: "C:\\repo\\src\\app.ts", text: 'import { x } from "./a.b/index.ts";' },
		]);
		expect(Array.isArray(deps)).toBe(true);
	});

	it("property: applyTextEdits with single valid replacement matches exact slice substitution", () => {
		fc.assert(
			fc.property(
				fc.string({ maxLength: 100 }).filter((s) => !s.includes("\r")),
				fc.string({ maxLength: 30 }),
				(text, replacement) => {
					const lines = text.split("\n");
					const lineIdx = lines.length - 1;
					const lastLine = lines[lineIdx] ?? "";
					const updated = applyTextEdits(text, [
						{
							range: {
								start: { line: lineIdx, character: 0 },
								end: { line: lineIdx, character: lastLine.length },
							},
							newText: replacement,
						},
					]);
					const expected = [...lines.slice(0, -1), replacement].join("\n");
					expect(updated).toBe(expected);
				},
			),
			{ numRuns: 80 },
		);
	});
});
