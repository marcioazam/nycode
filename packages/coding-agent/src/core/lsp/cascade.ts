// The open files that import an edited file (experimental.lspV2): their diagnostics change when its exports change, so
// they are reported with it, at most MAX_CASCADE_FILES of them, from what the server already published (no new request).
import path from "node:path";

export const MAX_CASCADE_FILES = 8;

// The module specifier of an import, export-from or require; a fixed pattern, so no text of the file builds a regex.
const IMPORT_SPEC = /(?:from|import|require\()\s*["']([^"']+)["']/g;
const withoutExtension = (file: string): string => file.replace(/\.[^./\\]+$/, "");

/** Open documents (other than `edited`) whose text imports it by its path without extension. */
export function dependentsOf(edited: string, open: readonly { file: string; text: string }[]): string[] {
	const stem = withoutExtension(path.basename(edited));
	const out: string[] = [];
	for (const doc of open) {
		if (doc.file === edited || !importsEdited(doc, stem, edited)) continue;
		out.push(doc.file);
		if (out.length === MAX_CASCADE_FILES) break;
	}
	return out;
}

/** Whether a specifier of `doc` names the edited file: same stem, and a relative one must resolve to that file. */
function importsEdited(doc: { file: string; text: string }, stem: string, edited: string): boolean {
	for (const match of doc.text.matchAll(IMPORT_SPEC)) {
		const spec = match[1] ?? "";
		if (withoutExtension(path.basename(spec)) !== stem) continue;
		if (!spec.startsWith(".")) return true;
		if (withoutExtension(path.resolve(path.dirname(doc.file), spec)) === withoutExtension(edited)) return true;
	}
	return false;
}
