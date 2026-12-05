import { constants } from "fs";
import { access as fsAccess, readFile as fsReadFile, stat as fsStat } from "fs/promises";
import { type Static, Type } from "typebox";
import { type AtomicWriteOptions, atomicWriteFile, captureFileIdentity } from "../../../fs/atomic-write.ts";
import { assertSafeLocalFilePath } from "../../../fs/safe-file-io.ts";
import { splitBom } from "../../../text/bom.ts";
import type { ExtensionContext, ToolDefinition } from "../../extensions/types.ts";
import { experimentalEnabled } from "../../settings/settings-nycode.ts";
import { resolveToCwd } from "../path-resolution.ts";
import type { FileReadState, ReadBeforeEditMode } from "../read/file-read-state.ts";
import { type FileStamp, readBeforeEditEnabled, recordWrite, staleReadReason } from "../read/file-read-state.ts";
import { type EditRenderState, editRenderers } from "../renderers/edit.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import { generateEditDiff } from "./diff/edit-diff-windows.ts";
import { applyEditsToNormalizedContent, applyReplacementsToOriginal, type Edit, normalizeToLF } from "./edit-diff.ts";
import { stripLineNumberPrefixes } from "./edit-line-prefix.ts";
import { decodeEditableBuffer } from "./encoding/editable-text.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";

const replaceEditSchema = Type.Object(
	{
		oldText: Type.String({
			description:
				"Exact text for one targeted replacement. It must be unique in the original file (unless replaceAll is true) and must not overlap with any other edits[].oldText in the same call.",
		}),
		newText: Type.String({ description: "Replacement text for this targeted edit." }),
		replaceAll: Type.Optional(
			Type.Boolean({
				description: "Replace every non-overlapping occurrence of oldText in the file (default: false)",
			}),
		),
	},
	{},
);

const editSchema = Type.Object(
	{
		path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
		edits: Type.Array(replaceEditSchema, {
			description:
				"One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
		}),
	},
	{},
);

export const editToolSystemPromptContribution = {
	snippet: "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
	guidelines: [
		"Use edit for targeted changes. Batch changes to one file in a single call.",
		"Each edits[].oldText must exactly and uniquely match the original file (or set replaceAll: true to replace every occurrence). Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
	],
} as const;

export type EditToolInput = Static<typeof editSchema>;

type SingleEditInput = { oldText: string; newText: string; replaceAll?: boolean };

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const edit = value as Record<string, unknown>;
	const hasCanonical = typeof edit.oldText === "string" && typeof edit.newText === "string";
	const hasSnake = typeof edit.old_string === "string" && typeof edit.new_string === "string";
	return hasCanonical || hasSnake;
}

function normalizeEditItem(value: unknown): { changed: boolean; value: unknown } {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return { changed: false, value };
	}
	const item = value as Record<string, unknown>;
	const hasAlias = "old_string" in item || "new_string" in item || "replace_all" in item;
	if (!hasAlias) {
		return { changed: false, value };
	}
	const oldText = item.oldText ?? item.old_string;
	const newText = item.newText ?? item.new_string;
	const replaceAll = item.replaceAll ?? item.replace_all;
	const normalized: Record<string, unknown> = { oldText, newText };
	if (replaceAll !== undefined) {
		normalized.replaceAll = replaceAll;
	}
	return { changed: true, value: normalized };
}

export interface EditToolDetails {
	/** Display-oriented diff of the changes made */
	diff: string;
	/** Standard unified patch of the changes made */
	patch: string;
	/** Line number of the first change in the new file (for editor navigation) */
	firstChangedLine?: number;
}

/**
 * Pluggable operations for the edit tool.
 * Override these to delegate file editing to remote systems (for example SSH).
 */
export interface EditOperations {
	/** Read file contents as a Buffer */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** Write UTF-8 content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Optional raw buffer writer for non-UTF-8 encodings such as UTF-16 LE with BOM */
	writeBuffer?: (absolutePath: string, content: Uint8Array) => Promise<void>;
	/** Check if file is readable and writable (throw if not) */
	access: (absolutePath: string) => Promise<void>;
	/** Modification time and size, for read-before-edit. Without it that check is skipped. */
	stat?: (absolutePath: string) => Promise<FileStamp>;
}

const defaultEditOperations: EditOperations = {
	readFile: (path) => fsReadFile(path),
	writeFile: (path, content) => atomicWriteFile(path, content),
	writeBuffer: (path, content) => atomicWriteFile(path, content),
	access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
	stat: async (path) => {
		const stats = await fsStat(path);
		return { mtimeMs: stats.mtimeMs, size: stats.size };
	},
};

export interface EditToolOptions {
	/** Custom operations for file editing. Default: local filesystem */
	operations?: EditOperations;
	/** Internal hook run right before the atomic commit (deterministic concurrency tests). Default operations only. */
	beforeCommit?: (absolutePath: string) => Promise<void> | void;
	/** Optional per-session read tracker for read-before-edit and mtime staleness validation */
	fileReadState?: FileReadState;
	/** Validation mode when fileReadState is provided. Default: "strict" */
	readBeforeEditMode?: ReadBeforeEditMode | (() => ReadBeforeEditMode);
	/**
	 * Refuse a file not read in this session or changed on disk since the last read (ZCode audit finding 24).
	 * Default: `NYCODE_READ_BEFORE_EDIT=1`, off until evaluated. The read tool records reads only while that flag
	 * or read dedup is on.
	 */
	requireReadBeforeEdit?: boolean;
	/**
	 * When an oldText does not match, retry it without line-number prefixes such as `cat -n` output carries
	 * (ZCode audit finding 24). Default: `NYCODE_EDIT_MATCHERS=1`, off until evaluated.
	 */
	stripLineNumberPrefixes?: boolean;
	/**
	 * Append a hint to the "could not find" error: newText is already in the file, or the closest lines
	 * (experimental.editMissHint). Default: `NYCODE_EXP_EDIT_MISS_HINT`; the settings.json key reaches the tool only
	 * where the session passes this option.
	 */
	missHint?: boolean;
}

function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object") {
		return input as EditToolInput;
	}

	const args = input as Record<string, unknown>;
	let mutated = false;
	let editsValue: unknown = args.edits;

	// Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array.
	// Others send a single edit object instead of a one-element edits array.
	if (typeof editsValue === "string") {
		try {
			const parsed = JSON.parse(editsValue);
			if (Array.isArray(parsed)) {
				editsValue = parsed;
				mutated = true;
			} else if (isSingleEditInput(parsed)) {
				editsValue = [parsed];
				mutated = true;
			}
		} catch {
			// Leave invalid JSON string untouched so schema validation reports a clear error.
		}
	} else if (isSingleEditInput(editsValue)) {
		editsValue = [editsValue];
		mutated = true;
	}

	if (Array.isArray(editsValue)) {
		let itemsChanged = false;
		const normalizedItems = editsValue.map((item) => {
			const res = normalizeEditItem(item);
			if (res.changed) itemsChanged = true;
			return res.value;
		});
		if (itemsChanged) {
			editsValue = normalizedItems;
			mutated = true;
		}
	}

	const topOld =
		typeof args.oldText === "string"
			? args.oldText
			: typeof args.old_string === "string"
				? args.old_string
				: undefined;
	const topNew =
		typeof args.newText === "string"
			? args.newText
			: typeof args.new_string === "string"
				? args.new_string
				: undefined;
	const topReplaceAll =
		typeof args.replaceAll === "boolean"
			? args.replaceAll
			: typeof args.replace_all === "boolean"
				? args.replace_all
				: undefined;

	if (topOld !== undefined && topNew !== undefined) {
		const edits = Array.isArray(editsValue) ? [...editsValue] : [];
		const entry: Record<string, unknown> = { oldText: topOld, newText: topNew };
		if (topReplaceAll !== undefined) entry.replaceAll = topReplaceAll;
		edits.push(entry);
		const {
			oldText: _oldText,
			newText: _newText,
			old_string: _oldString,
			new_string: _newString,
			replaceAll: _replaceAll,
			replace_all: _replaceAllSnake,
			...rest
		} = args;
		return { ...rest, edits } as EditToolInput;
	}

	if (topReplaceAll !== undefined) {
		const edits = Array.isArray(editsValue) ? [...editsValue] : [];
		if (edits.length > 0 && edits[0] && typeof edits[0] === "object" && !Array.isArray(edits[0])) {
			const first = edits[0] as Record<string, unknown>;
			if (first.replaceAll === undefined) {
				edits[0] = { ...first, replaceAll: topReplaceAll };
			}
		}
		const { replaceAll: _replaceAll, replace_all: _replaceAllSnake, ...rest } = args;
		return { ...rest, edits } as EditToolInput;
	}

	if (!mutated) {
		return input as EditToolInput;
	}
	return { ...args, edits: editsValue } as EditToolInput;
}

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
	if (!Array.isArray(input.edits) || input.edits.length === 0) {
		throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
	}
	return { path: input.path, edits: input.edits };
}

export function createEditToolDefinition(
	cwd: string,
	options?: EditToolOptions,
): ToolDefinition<typeof editSchema, EditToolDetails | undefined, EditRenderState> {
	const useLocalGuards = options?.operations === undefined;
	const fileReadState = options?.fileReadState;
	const readBeforeEditMode = options?.readBeforeEditMode;
	const ops = options?.operations ?? defaultEditOperations;
	const requireRead = options?.requireReadBeforeEdit ?? readBeforeEditEnabled();
	const stripPrefixes = options?.stripLineNumberPrefixes ?? process.env.NYCODE_EDIT_MATCHERS === "1";
	const withMissHint = options?.missHint ?? experimentalEnabled({}, process.env, "editMissHint");
	return {
		name: "edit",
		label: "edit",
		// A read or edit later in the same batch must observe this edit, not race it.
		concurrency: "exclusive",
		description:
			"Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file (or set replaceAll: true to replace all non-overlapping occurrences). If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
		promptSnippet: editToolSystemPromptContribution.snippet,
		promptGuidelines: [...editToolSystemPromptContribution.guidelines],
		parameters: editSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		renderShell: "self",
		prepareArguments: prepareEditArguments,
		async execute(_toolCallId, input: EditToolInput, signal?: AbortSignal, _onUpdate?, ctx?: ExtensionContext) {
			const { path, edits } = validateEditInput(input);
			const absolutePath = resolveToCwd(path, ctx?.cwd || cwd);

			return withFileMutationQueue(absolutePath, async () => {
				// Do not reject from an abort event listener here: that would release the
				// mutation queue while an in-flight filesystem operation may still finish.
				// Checking signal.aborted after each await observes the same aborts while
				// keeping the queue locked until the current operation has settled.
				const throwIfAborted = (): void => {
					if (signal?.aborted) throw new Error("Operation aborted");
				};

				throwIfAborted();
				if (useLocalGuards) assertSafeLocalFilePath(absolutePath, "write");

				// Check if file exists.
				try {
					await ops.access(absolutePath);
				} catch (error: unknown) {
					throwIfAborted();
					const code =
						error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
					if (code === "ENOENT") {
						throw new Error(
							`Could not edit file: ${path}. Error code: ENOENT. File not found — verify the path with find/ls, or use write to create a new file.`,
						);
					}
					if (code === "EISDIR") {
						throw new Error(
							`Could not edit file: ${path}. Error code: EISDIR. ${path} is a directory, not a file.`,
						);
					}
					if (code === "EACCES") {
						throw new Error(
							`Could not edit file: ${path}. Error code: EACCES. Permission denied editing ${path}.`,
						);
					}
					const errorMessage = code ? `Error code: ${code}` : String(error);
					throw new Error(`Could not edit file: ${path}. ${errorMessage}.`);
				}
				throwIfAborted();

				// Validate read-before-edit and mtime staleness when session read state is attached.
				if (fileReadState && useLocalGuards) {
					const st = await fsStat(absolutePath);
					const mode: ReadBeforeEditMode =
						typeof readBeforeEditMode === "function" ? readBeforeEditMode() : (readBeforeEditMode ?? "strict");
					const validation = fileReadState.validateBeforeEdit(absolutePath, st.mtimeMs, mode);
					if (!validation.ok) {
						throw new Error(validation.message);
					}
					throwIfAborted();
				}

				// Read and decode the file with encoding & binary guards.
				const sessionManager = ctx?.sessionManager;
				const readStamp = requireRead && sessionManager ? ops.stat : undefined;
				if (readStamp && sessionManager) {
					const reason = staleReadReason(sessionManager, absolutePath, await readStamp(absolutePath));
					throwIfAborted();
					if (reason) throw new Error(`Could not edit file: ${path}: ${reason}.`);
				}

				// Snapshot the on-disk identity before reading: the commit fails if another process changed the file since.
				const identity = ops === defaultEditOperations ? await captureFileIdentity(absolutePath) : undefined;
				const beforeCommit = options?.beforeCommit;
				const commit: AtomicWriteOptions = {
					...(identity === undefined ? {} : { expectedIdentity: identity }),
					...(beforeCommit === undefined ? {} : { beforeRename: () => beforeCommit(absolutePath) }),
				};

				// Read the file.
				const buffer = await ops.readFile(absolutePath);
				const { encoding, rawContent } = decodeEditableBuffer(buffer, path);
				throwIfAborted();

				// Strip BOM before matching. The model will not include an invisible BOM in oldText.
				const { bom, text: content } = splitBom(rawContent);
				const normalizedContent = normalizeToLF(content);
				const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(
					normalizedContent,
					stripPrefixes ? stripLineNumberPrefixes(normalizedContent, edits) : edits,
					path,
					{ missHint: withMissHint },
				);
				// Diff before writing, so diff computation cannot fail after the write.
				const editDiff = generateEditDiff(path, baseContent, newContent, replacements);
				throwIfAborted();

				// Splice into the original text, so untouched lines keep their line endings. Without any CR
				// the original is the normalized text, and the normalized result is already final.
				const finalContent =
					bom + (content === normalizedContent ? newContent : applyReplacementsToOriginal(content, replacements));
				if (encoding === "utf16le") {
					const encoded = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(finalContent, "utf16le")]);
					if (!ops.writeBuffer) {
						throw new Error("Custom EditOperations must implement writeBuffer to edit UTF-16 LE files.");
					}
					if (ops === defaultEditOperations) await atomicWriteFile(absolutePath, encoded, commit);
					else await ops.writeBuffer(absolutePath, encoded);
				} else if (ops === defaultEditOperations) {
					await atomicWriteFile(absolutePath, finalContent, commit);
				} else {
					await ops.writeFile(absolutePath, finalContent);
				}
				if (sessionManager) {
					recordWrite(sessionManager, absolutePath, readStamp ? await readStamp(absolutePath) : undefined);
				}
				throwIfAborted();

				if (fileReadState && useLocalGuards) {
					const updatedStat = await fsStat(absolutePath);
					fileReadState.recordWrite(absolutePath, updatedStat.mtimeMs);
				}

				return {
					content: [
						{
							type: "text",
							text: `Successfully replaced ${edits.length} block(s) in ${path}.`,
						},
					],
					details: editDiff,
				};
			});
		},
		...editRenderers,
	};
}

export function createEditTool(cwd: string, options?: EditToolOptions): TypeBoxAgentTool<typeof editSchema> {
	return wrapToolDefinition(createEditToolDefinition(cwd, options));
}
