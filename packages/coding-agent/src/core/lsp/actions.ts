// LSP results for the navigation and refactoring tools (experimental.lspV2): locations as `relpath:line:col`, and a
// server's WorkspaceEdit (rename, code action) checked before anything is written. An edit is refused whole when it
// reaches outside the workspace, creates, renames or deletes files, or touches a file the permission guard would not
// let the agent write; otherwise it is shown as a dry run or applied file by file under the mutation queues.
import { lstatSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteFile, captureFileIdentity, type FileIdentity } from "../../fs/atomic-write.ts";
import { decide } from "../permissions/guard/decide.ts";
import { withOrderedFileMutationQueues } from "../tools/file-mutation/file-mutation-queue.ts";

interface Position {
	line: number;
	character: number;
}
interface Range {
	start: Position;
	end: Position;
}
/** One text replacement as LSP sends it. */
export interface TextEdit {
	range: Range;
	newText: string;
}

/** The files and replacements of a WorkspaceEdit, or why it is refused. */
export type EditPlan =
	| { readonly kind: "ok"; readonly files: ReadonlyArray<{ file: string; edits: TextEdit[] }> }
	| { readonly kind: "refused"; readonly reason: string };

const rel = (file: string, root: string): string => path.relative(root, file) || path.basename(file);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const toFile = (uri: string): string | undefined => {
	try {
		return fileURLToPath(uri);
	} catch {
		return undefined;
	}
};

function isValidPosition(v: unknown): v is Position {
	return (
		isRecord(v) &&
		typeof v.line === "number" &&
		Number.isInteger(v.line) &&
		v.line >= 0 &&
		typeof v.character === "number" &&
		Number.isInteger(v.character) &&
		v.character >= 0
	);
}

function isValidTextEdit(v: unknown): v is TextEdit {
	return (
		isRecord(v) &&
		typeof v.newText === "string" &&
		isRecord(v.range) &&
		isValidPosition(v.range.start) &&
		isValidPosition(v.range.end)
	);
}

function isOutsideRoot(relPath: string): boolean {
	return relPath === ".." || relPath.startsWith(`..${path.sep}`) || path.isAbsolute(relPath);
}

function escapesWorkspace(file: string, root: string): boolean {
	const resolvedRoot = path.resolve(root);
	const resolvedFile = path.resolve(file);
	if (isOutsideRoot(path.relative(resolvedRoot, resolvedFile))) return true;
	let realRoot: string;
	try {
		realRoot = realpathSync(resolvedRoot);
	} catch {
		// Nonexistent virtual root: lexical confinement above already passed.
		return false;
	}
	let probe = resolvedFile;
	while (true) {
		try {
			const realProbe = realpathSync(probe);
			return isOutsideRoot(path.relative(realRoot, realProbe));
		} catch {
			if (lstatSync(probe, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
			const parent = path.dirname(probe);
			if (parent === probe) return false;
			probe = parent;
		}
	}
}

/** Location, Location[] or LocationLink[] (server output: checked) as `relpath:line:col`, 1-based. */
export function formatLocations(result: unknown, root: string): string {
	const list = Array.isArray(result) ? result : result ? [result] : [];
	const lines: string[] = [];
	for (const item of list) {
		if (!isRecord(item)) continue;
		const uri = item.uri ?? item.targetUri;
		const rawRange = item.range ?? item.targetSelectionRange ?? item.targetRange;
		const start = isRecord(rawRange) ? rawRange.start : undefined;
		const file = typeof uri === "string" ? toFile(uri) : undefined;
		if (!file || !isValidPosition(start)) continue;
		lines.push(`${rel(file, root)}:${start.line + 1}:${start.character + 1}`);
	}
	return lines.length > 0 ? lines.join("\n") : "No locations found";
}

/** The plan of a WorkspaceEdit (server output: checked) for a workspace at `root`. */
export function planWorkspaceEdit(edit: unknown, root: string): EditPlan {
	if (!isRecord(edit)) return { kind: "refused", reason: "the server returned no edit" };
	const byFile = new Map<string, TextEdit[]>();
	const add = (uri: unknown, edits: unknown): string | undefined => {
		const file = typeof uri === "string" ? toFile(uri) : undefined;
		if (!file || !Array.isArray(edits)) return "an edit without a file URI";
		if (escapesWorkspace(file, root)) return `${file} is outside the workspace`;
		const validEdits: TextEdit[] = [];
		for (const item of edits) {
			if (!isValidTextEdit(item)) return "an edit with an invalid TextEdit shape";
			validEdits.push(item);
		}
		byFile.set(file, [...(byFile.get(file) ?? []), ...validEdits]);
		return undefined;
	};
	if (isRecord(edit.changes)) {
		for (const [uri, edits] of Object.entries(edit.changes)) {
			const problem = add(uri, edits);
			if (problem) return { kind: "refused", reason: problem };
		}
	}
	if (Array.isArray(edit.documentChanges)) {
		for (const change of edit.documentChanges) {
			if (!isRecord(change) || !isRecord(change.textDocument))
				return { kind: "refused", reason: "the edit creates, renames or deletes files" };
			const problem = add(change.textDocument.uri, change.edits);
			if (problem) return { kind: "refused", reason: problem };
		}
	}
	if (byFile.size === 0) return { kind: "refused", reason: "the edit changes nothing" };
	for (const file of byFile.keys()) {
		const verdict = decide({ tool: "Write", input: { file_path: file }, cwd: root, project: root, bypass: false });
		if (verdict.kind !== "allow") return { kind: "refused", reason: `${rel(file, root)}: ${verdict.reason}` };
	}
	return { kind: "ok", files: [...byFile].map(([file, edits]) => ({ file, edits })) };
}

/** Offset of an LSP position in `content`: a character past the line end clamps to it (LSP spec), a line == the line count to the end of the document; any line beyond is an error. */
function positionToOffset(content: string, line: number, character: number): number {
	if (!Number.isInteger(line) || line < 0)
		throw new RangeError(`Invalid LSP line ${line}: must be a non-negative integer`);
	if (!Number.isInteger(character) || character < 0)
		throw new RangeError(`Invalid LSP character ${character}: must be a non-negative integer`);
	const lineStarts = [0];
	for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) lineStarts.push(i + 1);
	if (line === lineStarts.length) return content.length;
	if (line > lineStarts.length)
		throw new RangeError(`LSP line ${line} is out of bounds (document has ${lineStarts.length} lines)`);
	const lineStart = lineStarts[line] ?? 0;
	let lineEnd = lineStarts[line + 1] ?? content.length;
	if (lineEnd > lineStart && content.charCodeAt(lineEnd - 1) === 10) lineEnd--;
	if (lineEnd > lineStart && content.charCodeAt(lineEnd - 1) === 13) lineEnd--;
	return lineStart + Math.min(character, lineEnd - lineStart);
}

/**
 * `text` with `edits` applied (positions in UTF-16 code units, as LSP counts them). Out-of-bounds positions,
 * inverted ranges (end before start) and overlapping edits throw, so nothing is half-applied.
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
	const resolved = edits.map((e, index) => {
		const start = positionToOffset(text, e.range.start.line, e.range.start.character);
		const end = positionToOffset(text, e.range.end.line, e.range.end.character);
		if (end < start) {
			const { start: s, end: t } = e.range;
			throw new RangeError(
				`Invalid LSP TextEdit range: end (${t.line}:${t.character}) precedes start (${s.line}:${s.character})`,
			);
		}
		return { index, start, end, newText: e.newText };
	});
	const ascending = [...resolved].sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
	for (let i = 1; i < ascending.length; i++) {
		const prev = ascending[i - 1];
		const curr = ascending[i];
		if (prev && curr && curr.start < prev.end)
			throw new RangeError(
				`Overlapping LSP TextEdits detected: range [${prev.start}, ${prev.end}) overlaps [${curr.start}, ${curr.end})`,
			);
	}
	let out = text;
	for (const e of ascending.reverse()) out = out.slice(0, e.start) + e.newText + out.slice(e.end);
	return out;
}

/** The dry run: each replacement as `relpath:line:col: old -> new`. */
export async function describePlan(plan: Extract<EditPlan, { kind: "ok" }>, root: string): Promise<string> {
	const lines: string[] = [];
	for (const { file, edits } of plan.files) {
		const text = await readFile(file, "utf8");
		const rows = text.split("\n");
		for (const e of edits) {
			const { start, end } = e.range;
			const old =
				start.line === end.line
					? (rows[start.line] ?? "").slice(start.character, end.character)
					: `${(rows[start.line] ?? "").slice(start.character)}…`;
			lines.push(
				`${rel(file, root)}:${start.line + 1}:${start.character + 1}: ${JSON.stringify(old)} -> ${JSON.stringify(e.newText)}`,
			);
		}
	}
	return lines.join("\n");
}

export interface ApplyPlanOptions {
	/** Hook run right before each file is committed (deterministic rollback tests). */
	readonly beforeCommitFile?: (file: string) => Promise<void> | void;
}

/**
 * Writes the plan, every file held under its mutation queue so no concurrent edit interleaves. Every file is
 * validated and computed before the first write; a commit that fails (or finds the file changed by another process
 * since it was read) restores the files already written, in reverse order, with their original content and mode.
 */
export async function applyPlan(
	plan: Extract<EditPlan, { kind: "ok" }>,
	root: string,
	options?: ApplyPlanOptions,
): Promise<string> {
	const files = plan.files.map((f) => f.file);
	await withOrderedFileMutationQueues(files, async () => {
		const prepared: Array<{ file: string; identity: FileIdentity | undefined; original: Buffer; updated: string }> =
			[];
		for (const { file, edits } of plan.files) {
			const identity = await captureFileIdentity(file);
			const original = await readFile(file);
			prepared.push({ file, identity, original, updated: applyTextEdits(original.toString("utf8"), edits) });
		}
		const committed: typeof prepared = [];
		try {
			for (const entry of prepared) {
				await options?.beforeCommitFile?.(entry.file);
				await atomicWriteFile(
					entry.file,
					entry.updated,
					entry.identity !== undefined ? { expectedIdentity: entry.identity } : undefined,
				);
				committed.push(entry);
			}
		} catch (error) {
			const unrestored: string[] = [];
			for (const entry of committed.reverse()) {
				try {
					await atomicWriteFile(
						entry.file,
						entry.original,
						entry.identity?.mode !== undefined ? { mode: entry.identity.mode } : undefined,
					);
				} catch {
					unrestored.push(rel(entry.file, root));
				}
			}
			if (unrestored.length === 0) throw error;
			throw new Error(
				`Edit failed and these files were not restored to their original content: ${unrestored.join(", ")}`,
				{
					cause: error,
				},
			);
		}
	});
	const count = plan.files.reduce((n, f) => n + f.edits.length, 0);
	return `Applied ${count} edit(s) in ${files.length} file(s): ${files.map((f) => rel(f, root)).join(", ")}`;
}

/** Call hierarchy items or calls (server output: checked) as `name relpath:line:col`. */
export function formatCalls(result: unknown, root: string, direction: "incoming" | "outgoing"): string {
	const list = Array.isArray(result) ? result : [];
	const lines: string[] = [];
	for (const call of list) {
		if (!isRecord(call)) continue;
		const rawItem = direction === "incoming" ? call.from : call.to;
		if (!isRecord(rawItem)) continue;
		const file = typeof rawItem.uri === "string" ? toFile(rawItem.uri) : undefined;
		const start = isRecord(rawItem.selectionRange) ? rawItem.selectionRange.start : undefined;
		if (!file || !isValidPosition(start)) continue;
		lines.push(`${String(rawItem.name ?? "")} ${rel(file, root)}:${start.line + 1}:${start.character + 1}`);
	}
	return lines.length > 0 ? lines.join("\n") : `No ${direction} calls found`;
}
