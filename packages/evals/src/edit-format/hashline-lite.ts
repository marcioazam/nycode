// The hashline-lite arm of the edit-format eval (audit finding 13): `read_tagged` and `edit_lines`
// as custom tools over the product's hashline format (`@nycode/coding-agent`), so the eval can run
// the format without enabling NYCODE_EDIT_MODE in the isolated harness.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { applyLineEdit, defineTool, formatTagged, withFileMutationQueue } from "@nycode/coding-agent";
import { Type } from "typebox";

/** The two tools of the hashline-lite arm: `read_tagged` and `edit_lines`, rooted at the session cwd. */
export function hashlineTools() {
	const readTagged = defineTool({
		name: "read_tagged",
		label: "Read (tagged)",
		description: "Read a file. Each line is prefixed `N#TAG|`: line number and a 4-hex tag of the line's content.",
		parameters: Type.Object({ path: Type.String() }, { additionalProperties: false }),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const text = await readFile(resolve(ctx.cwd, params.path), "utf8");
			return { content: [{ type: "text", text: formatTagged(text) }], details: undefined };
		},
	});
	const editLines = defineTool({
		name: "edit_lines",
		label: "Edit lines",
		description:
			"Replace lines startLine..endLine (inclusive, 1-based) of a file with newText. startTag/endTag are the tags read_tagged showed for those lines; a mismatch means the file changed, so read it again.",
		parameters: Type.Object(
			{
				path: Type.String(),
				startLine: Type.Integer(),
				startTag: Type.String(),
				endLine: Type.Integer(),
				endTag: Type.String(),
				newText: Type.String(),
			},
			{ additionalProperties: false },
		),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const file = resolve(ctx.cwd, params.path);
			// Parallel calls for one file must not read the same text and overwrite each other's edit.
			await withFileMutationQueue(file, async () =>
				writeFile(file, applyLineEdit(await readFile(file, "utf8"), params)),
			);
			return { content: [{ type: "text", text: `Edited ${params.path}` }], details: undefined };
		},
	});
	return [readTagged, editLines] as const;
}
