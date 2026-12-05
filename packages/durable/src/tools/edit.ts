import type { Context } from "@nycode/chord/context";
import { arr, obj, type Static, str } from "@nycode/schema";
import type { ExecutionEnv, FileError, Result } from "../env/index.ts";
import { defineTool } from "../harness/extensions/define.ts";
import type { ToolRegistration } from "../harness/types.ts";
import { requireEnv } from "./env.ts";
import {
	applyEditsToNormalizedContent,
	applyReplacementsToOriginal,
	type Edit,
	generateDiffString,
	generateUnifiedPatch,
	normalizeToLF,
	stripBom,
} from "./file-operations/edit-diff.ts";
import { withFileMutationQueue } from "./file-operations/file-mutation-queue.ts";
import { resolveToolPath } from "./file-operations/path-utils.ts";

const replaceEditSchema = obj(
	{
		oldText: str({
			description:
				"Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
		}),
		newText: str({ description: "Replacement text for this targeted edit." }),
	},
	{ open: true },
);

const editSchema = obj(
	{
		path: str({ description: "Path to the file to edit (relative or absolute)" }),
		edits: arr(replaceEditSchema, {
			description:
				"One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
		}),
	},
	{ open: true },
);

export type EditToolInput = Static<typeof editSchema>;
type LegacyEditToolInput = EditToolInput & { oldText?: unknown; newText?: unknown };
type SingleEditInput = { oldText: string; newText: string };

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const edit = value as Record<string, unknown>;
	return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

/**
 * Repair shapes models commonly send: `edits` as a JSON string or as a single edit object, and a top-level
 * `oldText`/`newText` pair. Works on a copy; the call's arguments stay unchanged.
 */
function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object" || Array.isArray(input)) return input as EditToolInput;
	const args: Record<string, unknown> = { ...input };
	if (typeof args.edits === "string") {
		try {
			const parsed: unknown = JSON.parse(args.edits);
			if (Array.isArray(parsed)) {
				args.edits = parsed;
			} else if (isSingleEditInput(parsed)) {
				args.edits = [parsed];
			}
		} catch {
			// Not JSON: the arguments stay as sent, and validation reports `edits` as invalid.
		}
	} else if (isSingleEditInput(args.edits)) {
		args.edits = [args.edits];
	}

	const legacy = args as LegacyEditToolInput;
	if (typeof legacy.oldText !== "string" || typeof legacy.newText !== "string") return legacy;
	const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
	edits.push({ oldText: legacy.oldText, newText: legacy.newText });
	const { oldText: _oldText, newText: _newText, ...rest } = legacy;
	return { ...rest, edits };
}

export type EditToolDetails = {
	diff: string;
	patch: string;
	firstChangedLine?: number;
};

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
	if (!Array.isArray(input.edits) || input.edits.length === 0) {
		throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
	}
	return { path: input.path, edits: input.edits };
}

function editAccessError(path: string, error: FileError): Error {
	return new Error(`Could not edit file: ${path}. Error code: ${error.code}.`, { cause: error });
}

function fileValue<T>(result: Result<T, FileError>, path: string): T {
	if (!result.ok) throw editAccessError(path, result.error);
	return result.value;
}

/**
 * The file's bytes, read through one handle. Opening refuses what is not a regular file, such as a link to a FIFO or a
 * device, and a file that changed while it was read is an error: writing back a partial read would lose data.
 */
async function readRegularFile(
	env: ExecutionEnv,
	absolutePath: string,
	path: string,
	context: Context,
): Promise<Uint8Array> {
	const reader = fileValue(await env.openBinaryReader(absolutePath, undefined, context), path);
	try {
		const before = fileValue(await reader.info(context), path);
		const bytes = fileValue(await reader.read(0, before.size, context), path);
		const after = fileValue(await reader.info(context), path);
		if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
			throw new Error(`Could not edit file: ${path}. It changed while it was read.`);
		}
		return bytes;
	} finally {
		await reader.close(context);
	}
}

/** The file's text. Text the edit would not write back as it read it is refused, not decoded with replacement characters. */
function decodeEditable(bytes: Uint8Array, path: string): string {
	if (bytes.includes(0)) throw new Error(`Cannot edit binary file ${path} (contains null bytes).`);
	try {
		// ignoreBOM keeps a byte-order mark in the text, for `stripBom`.
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch (error) {
		throw new Error(`Cannot edit non-UTF-8 file: ${path}`, { cause: error });
	}
}

export function createEditTool(): ToolRegistration<typeof editSchema, EditToolDetails> {
	return defineTool({
		name: "edit",
		description:
			"Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
		parameters: editSchema,
		prepareArguments: prepareEditArguments,
		async execute(args, api, context) {
			const { path, edits } = validateEditInput(args);
			const env = requireEnv(api);
			const absolutePath = await resolveToolPath(env, path, context);
			return withFileMutationQueue(
				env,
				absolutePath,
				async () => {
					if (context.abortSignal?.aborted) throw new Error("Operation aborted");
					const info = await env.fileInfo(absolutePath, context);
					if (!info.ok) throw editAccessError(path, info.error);
					if (info.value.kind !== "file" && info.value.kind !== "symlink") {
						throw new Error(`Could not edit file: ${path}. Path is not a file.`);
					}

					const bytes = await readRegularFile(env, absolutePath, path, context);
					if (context.abortSignal?.aborted) throw new Error("Operation aborted");

					const { bom, text: content } = stripBom(decodeEditable(bytes, path));
					const normalizedContent = normalizeToLF(content);
					const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(
						normalizedContent,
						edits,
						path,
					);
					if (context.abortSignal?.aborted) throw new Error("Operation aborted");

					// Splice into the original text, so untouched lines keep their line endings. Without any CR the original
					// is the normalized text, and the normalized result is already final.
					const finalContent =
						bom +
						(content === normalizedContent ? newContent : applyReplacementsToOriginal(content, replacements));
					const writeResult = await env.writeFile(absolutePath, finalContent, context);
					if (!writeResult.ok) throw editAccessError(path, writeResult.error);
					if (context.abortSignal?.aborted) throw new Error("Operation aborted");

					const diffResult = generateDiffString(baseContent, newContent);
					const details: EditToolDetails = {
						diff: diffResult.diff,
						patch: generateUnifiedPatch(path, baseContent, newContent),
						...(diffResult.firstChangedLine === undefined
							? {}
							: { firstChangedLine: diffResult.firstChangedLine }),
					};
					return {
						output: [{ type: "text", text: `Successfully replaced ${edits.length} block(s) in ${path}.` }],
						details,
					};
				},
				context,
			);
		},
	});
}
