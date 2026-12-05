// Spots an `edit` whose oldText cannot match while its newText is still streaming (audit finding 14).

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fuzzyFindText, normalizeToLF } from "../../core/tools/file-mutation/edit-diff.ts";

/** Aborts per user turn; past this the guard steps aside and the edit tool reports the miss itself. */
export const MAX_STREAM_EDIT_ABORTS = 2;

type PartialEdit = { oldText?: unknown; newText?: unknown };

/** The first complete oldText (its newText has begun) that is absent from the file, if any. */
export async function findImpossibleOldText(cwd: string, args: unknown): Promise<string | undefined> {
	const { path, edits } = (args ?? {}) as { path?: unknown; edits?: unknown };
	if (typeof path !== "string" || !Array.isArray(edits)) return undefined;
	// Only edits whose newText has started have a final oldText; the last one may still grow.
	const complete = (edits as PartialEdit[]).filter(
		(edit): edit is { oldText: string; newText: unknown } =>
			typeof edit?.oldText === "string" && edit.newText !== undefined,
	);
	if (complete.length === 0) return undefined;
	let content: string;
	try {
		content = normalizeToLF((await readFile(resolve(cwd, path), "utf8")).replace(/^\uFEFF/, ""));
	} catch {
		return undefined; // A missing file is the edit tool's error to report.
	}
	for (const edit of complete) {
		if (!fuzzyFindText(content, normalizeToLF(edit.oldText)).found) return edit.oldText;
	}
	return undefined;
}

/** Message that restarts the turn after an aborted edit stream. */
export function streamEditRedirect(path: string, oldText: string): string {
	const preview = oldText.length > 160 ? `${oldText.slice(0, 160)}…` : oldText;
	return `Your edit to ${path} was stopped while streaming: this oldText is not in the file, so the edit would fail.\n\`\`\`\n${preview}\n\`\`\`\nRead the current text of that region and retry with an exact oldText.`;
}
