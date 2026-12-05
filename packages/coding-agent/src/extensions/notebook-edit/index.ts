/**
 * NotebookEdit extension (`notebook_edit`): structural Jupyter (.ipynb) cell editor.
 *
 * Registered with `exposure: "deferred"` so repositories without notebooks pay 0 schema tokens.
 * Auto-activates into the active toolset when `read` or `find` touches a `.ipynb` path.
 * Serializes mutations via `withFileMutationQueue` and writes atomically via `atomicWriteFile`,
 * preserving nbformat, metadata, indentation, and source style while resetting outputs/execution_count
 * on modified or inserted code cells.
 */

import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import * as path from "node:path";
import { type Static, Type } from "typebox";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { withFileMutationQueue } from "../../core/tools/file-mutation/file-mutation-queue.ts";
import { resolveToCwd } from "../../core/tools/path-resolution.ts";
import { atomicWriteFile } from "../../fs/atomic-write.ts";
import { stringEnum } from "../_shared/model/string-enum.ts";

const TOOL_NAME = "notebook_edit";
export const MAX_NOTEBOOK_BYTES = 100 * 1024 * 1024;
export const MAX_CELL_SOURCE_BYTES = 256 * 1024;

const NotebookEditParams = Type.Object({
	notebook_path: Type.String({ description: "Path to the .ipynb Jupyter notebook file" }),
	cell_id: Type.Optional(Type.String({ description: "Target cell ID (preferred when cells have IDs)" })),
	cell_number: Type.Optional(Type.Number({ description: "0-based cell index (fallback when cell_id is omitted)" })),
	new_source: Type.Optional(
		Type.String({ description: "New source text for the cell (required for replace/insert)" }),
	),
	cell_type: Type.Optional(stringEnum(["code", "markdown"] as const, { description: "Cell type (code or markdown)" })),
	edit_mode: Type.Optional(
		stringEnum(["replace", "insert", "delete"] as const, {
			description: "Operation to perform: replace (default), insert, or delete",
		}),
	),
});

export type NotebookEditInput = Static<typeof NotebookEditParams>;

interface NotebookCell {
	id?: string;
	cell_type: string;
	metadata: Record<string, unknown>;
	source: string | string[];
	outputs?: unknown[];
	execution_count?: number | null;
	[key: string]: unknown;
}

interface NotebookDocument {
	cells: NotebookCell[];
	metadata: Record<string, unknown>;
	nbformat: number;
	nbformat_minor: number;
	[key: string]: unknown;
}

function detectJsonIndent(raw: string): string | number {
	const match = /^\s*\{\r?\n([ \t]+)"/m.exec(raw);
	if (!match) return 1;
	const indent = match[1];
	return indent === "\t" ? "\t" : indent.length;
}

function formatCellSource(text: string, useArrayStyle: boolean): string | string[] {
	if (!useArrayStyle) return text;
	if (text.length === 0) return [];
	const parts = text.split("\n");
	return parts.map((line, idx) => (idx < parts.length - 1 ? `${line}\n` : line));
}

function resolveTargetIndex(
	cells: NotebookCell[],
	cellId: string | undefined,
	cellNumber: number | undefined,
	mode: "replace" | "insert" | "delete",
): number {
	if (cellId !== undefined) {
		const found = cells.findIndex((c) => c.id === cellId);
		if (found < 0) throw new Error(`Cell with id "${cellId}" not found in notebook.`);
		return mode === "insert" ? found + 1 : found;
	}
	if (cellNumber !== undefined) {
		if (!Number.isInteger(cellNumber) || cellNumber < 0) {
			throw new Error(`Invalid cell_number: ${cellNumber} (must be a non-negative integer).`);
		}
		if (mode === "insert") {
			if (cellNumber > cells.length) {
				throw new Error(`cell_number ${cellNumber} out of range for insert (0..${cells.length}).`);
			}
			return cellNumber;
		}
		if (cellNumber >= cells.length) {
			throw new Error(`cell_number ${cellNumber} out of range (notebook has ${cells.length} cell(s)).`);
		}
		return cellNumber;
	}
	if (mode === "insert") return 0;
	throw new Error(`Either cell_id or cell_number is required for edit_mode="${mode}".`);
}

function validateNotebook(parsed: unknown, filePath: string): NotebookDocument {
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		Array.isArray(parsed) ||
		!Array.isArray((parsed as { cells?: unknown }).cells)
	) {
		throw new Error(`Invalid Jupyter notebook structure in ${filePath}: missing "cells" array.`);
	}
	const doc = parsed as NotebookDocument;
	if (typeof doc.nbformat !== "number") {
		throw new Error(`Invalid Jupyter notebook structure in ${filePath}: missing numeric "nbformat".`);
	}
	return doc;
}

/** Perform an atomic, queue-serialized structural edit on a Jupyter `.ipynb` notebook. */
export async function applyNotebookEdit(
	params: NotebookEditInput,
	cwd: string,
): Promise<{ message: string; cellCount: number; index: number; mode: "replace" | "insert" | "delete" }> {
	const rawPath = params.notebook_path.trim();
	if (!rawPath.toLowerCase().endsWith(".ipynb")) {
		throw new Error(`notebook_edit only supports .ipynb files (got "${rawPath}").`);
	}
	const mode = params.edit_mode ?? "replace";
	if (mode !== "delete") {
		if (typeof params.new_source !== "string") {
			throw new Error(`new_source is required for edit_mode="${mode}".`);
		}
		if (Buffer.byteLength(params.new_source, "utf8") > MAX_CELL_SOURCE_BYTES) {
			throw new Error(`Cell source exceeds maximum size of ${MAX_CELL_SOURCE_BYTES} bytes.`);
		}
	}

	const resolvedPath = resolveToCwd(rawPath, cwd);
	return withFileMutationQueue(resolvedPath, async () => {
		const info = await stat(resolvedPath);
		if (info.size > MAX_NOTEBOOK_BYTES) {
			throw new Error(`Notebook file exceeds maximum size of ${MAX_NOTEBOOK_BYTES} bytes.`);
		}
		const raw = await readFile(resolvedPath, "utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			throw new Error(`Failed to parse notebook JSON (${resolvedPath}): ${msg}`);
		}
		const doc = validateNotebook(parsed, resolvedPath);
		const indent = detectJsonIndent(raw);
		const trailingNewline = raw.endsWith("\n") ? "\n" : "";
		const preferArraySource = doc.cells.length === 0 ? true : Array.isArray(doc.cells[0]?.source);
		const index = resolveTargetIndex(doc.cells, params.cell_id, params.cell_number, mode);

		if (mode === "delete") {
			doc.cells.splice(index, 1);
		} else if (mode === "insert") {
			const cellType = params.cell_type ?? "code";
			const useId = doc.nbformat > 4 || (doc.nbformat === 4 && (doc.nbformat_minor ?? 0) >= 5);
			const newCell: NotebookCell = {
				...(useId ? { id: randomBytes(4).toString("hex") } : {}),
				cell_type: cellType,
				metadata: {},
				source: formatCellSource(params.new_source ?? "", preferArraySource),
				...(cellType === "code" ? { execution_count: null, outputs: [] } : {}),
			};
			doc.cells.splice(index, 0, newCell);
		} else {
			const existing = doc.cells[index];
			const cellType = params.cell_type ?? (existing.cell_type === "markdown" ? "markdown" : "code");
			const cellUsesArray = Array.isArray(existing.source)
				? true
				: typeof existing.source === "string"
					? false
					: preferArraySource;
			const updated: NotebookCell = {
				...existing,
				cell_type: cellType,
				source: formatCellSource(params.new_source ?? "", cellUsesArray),
			};
			if (cellType === "code") {
				updated.outputs = [];
				updated.execution_count = null;
			} else {
				delete updated.outputs;
				delete updated.execution_count;
			}
			doc.cells[index] = updated;
		}

		const serialized = `${JSON.stringify(doc, null, indent)}${trailingNewline}`;
		await atomicWriteFile(resolvedPath, serialized);
		return {
			message: `${mode}d cell at index ${index} in ${path.basename(resolvedPath)} (${doc.cells.length} cell(s) total).`,
			cellCount: doc.cells.length,
			index,
			mode,
		};
	});
}

function mentionsIpynb(
	toolName: string,
	input: unknown,
	content: ReadonlyArray<{ type: string; text?: string }>,
): boolean {
	if (toolName === "read") {
		const target =
			(input as { path?: unknown; file_path?: unknown } | undefined)?.path ??
			(input as { file_path?: unknown } | undefined)?.file_path;
		return typeof target === "string" && target.toLowerCase().endsWith(".ipynb");
	}
	if (toolName === "find") {
		const pattern = (input as { pattern?: unknown } | undefined)?.pattern;
		if (typeof pattern === "string" && pattern.toLowerCase().includes(".ipynb")) return true;
		return content.some(
			(block) => block.type === "text" && typeof block.text === "string" && /\.ipynb\b/i.test(block.text),
		);
	}
	return false;
}

export default function notebookEditExtension(nycode: ExtensionAPI): void {
	if (process.env.NYCODE_DISABLE_NOTEBOOK_EDIT === "1") return;

	nycode.registerTool({
		name: TOOL_NAME,
		label: "notebook_edit",
		exposure: "deferred",
		description:
			"Edit cells in a Jupyter notebook (.ipynb) structurally (replace, insert, or delete by cell_id or 0-based cell_number), preserving notebook metadata and resetting outputs on modified code cells.",
		promptSnippet: "Edit Jupyter notebook (.ipynb) cells structurally",
		parameters: NotebookEditParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const res = await applyNotebookEdit(params, ctx?.cwd ?? process.cwd());
			return {
				content: [{ type: "text", text: res.message }],
				details: { cellCount: res.cellCount, index: res.index, mode: res.mode },
			};
		},
	});

	nycode.on("tool_result", (event) => {
		if (event.isError) return;
		if (!mentionsIpynb(event.toolName, event.input, event.content as Array<{ type: string; text?: string }>)) return;
		const active = nycode.getActiveTools();
		if (!active.includes(TOOL_NAME)) {
			nycode.setActiveTools([...active, TOOL_NAME]);
		}
	});
}
