/**
 * Hashline edit mode (audit finding 13), opt-in with `NYCODE_EDIT_MODE=hashline` until the
 * edit-format eval (`npm run eval:edit -w packages/evals`) shows it pays for its input tokens:
 * - text `read` results show each line as `N#TAG|text`;
 * - an `edit_lines` tool replaces a line range checked against the tags the model saw;
 * - `N#TAG|` prefixes copied into an `edit`'s oldText/newText are stripped, so `edit` keeps working.
 */

import { readFile, writeFile } from "node:fs/promises";
import { Type } from "typebox";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { withFileMutationQueue } from "../../core/tools/file-mutation/file-mutation-queue.ts";
import { resolveToCwd } from "../../core/tools/path-resolution.ts";
import type { ReadToolDetails } from "../../core/tools/read/read.ts";
import { applyLineEdit, formatTagged, TAG_PREFIX } from "./hashline.ts";

/** True when the hashline edit mode is on. */
export function hashlineEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return env.NYCODE_EDIT_MODE === "hashline";
}

export default function hashlineEditExtension(
	nycode: ExtensionAPI,
	env: Record<string, string | undefined> = process.env,
): void {
	if (!hashlineEnabled(env)) return;

	nycode.on("tool_result", (event) => {
		if (event.toolName !== "read" || event.isError) return undefined;
		// Cast: a custom tool may also be named "read", so the union does not narrow on toolName.
		const range = (event.details as ReadToolDetails | undefined)?.range;
		const first = event.content[0];
		if (!range || first?.type !== "text") return undefined;
		// Tag only the file lines; a trailing "[Showing lines …]" notice stays as is.
		const count = range.endLine - range.startLine + 1;
		const lines = first.text.split("\n");
		const tagged = formatTagged(lines.slice(0, count).join("\n"), range.startLine);
		const rest = lines.slice(count);
		const text = rest.length > 0 ? `${tagged}\n${rest.join("\n")}` : tagged;
		return { content: [{ type: "text", text }, ...event.content.slice(1)] };
	});

	nycode.on("tool_call", (event) => {
		if (event.toolName !== "edit") return undefined;
		const edits = (event.input as { edits?: unknown }).edits;
		if (!Array.isArray(edits)) return undefined;
		for (const edit of edits as Array<Record<string, unknown>>) {
			for (const key of ["oldText", "newText"]) {
				const value = edit[key];
				if (typeof value === "string") edit[key] = value.replace(TAG_PREFIX, "");
			}
		}
		return undefined;
	});

	nycode.registerTool({
		name: "edit_lines",
		label: "edit_lines",
		description:
			"Replace lines startLine..endLine (inclusive, 1-based) of a file with newText. startTag/endTag are the 4-hex tags `read` showed for those lines (`N#TAG|`); a mismatch means the file changed, so read it again. Empty newText deletes the lines.",
		promptSnippet: "Replace a line range checked against the N#TAG tags from read",
		parameters: Type.Object(
			{
				path: Type.String({ description: "File path" }),
				startLine: Type.Integer({ description: "First line to replace (1-based)" }),
				startTag: Type.String({ description: "Tag of startLine as read showed it" }),
				endLine: Type.Integer({ description: "Last line to replace (inclusive)" }),
				endTag: Type.String({ description: "Tag of endLine as read showed it" }),
				newText: Type.String({ description: "Replacement lines, without N#TAG| prefixes" }),
			},
			{ additionalProperties: false },
		),
		concurrency: "exclusive",
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const file = resolveToCwd(params.path, ctx.cwd);
			await withFileMutationQueue(file, async () => {
				await writeFile(file, applyLineEdit(await readFile(file, "utf8"), params));
			});
			return {
				content: [{ type: "text", text: `Replaced lines ${params.startLine}-${params.endLine} of ${params.path}` }],
				details: undefined,
			};
		},
	});
}
