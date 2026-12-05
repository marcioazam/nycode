import { mkdir as fsMkdir, stat as fsStat } from "fs/promises";
import { dirname } from "path";
import { type Static, Type } from "typebox";
import { atomicWriteFile } from "../../../fs/atomic-write.ts";
import { assertSafeLocalFilePath } from "../../../fs/safe-file-io.ts";
import type { ExtensionContext, ToolDefinition } from "../../extensions/types.ts";
import { resolveToCwd } from "../path-resolution.ts";
import type { FileReadState, ReadBeforeEditMode } from "../read/file-read-state.ts";
import { type FileStamp, readBeforeEditEnabled, recordWrite, staleReadReason } from "../read/file-read-state.ts";
import { writeRenderers } from "../renderers/write.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";

const writeSchema = Type.Object({
	path: Type.String({ description: "Path to the file to write (relative or absolute)" }),
	content: Type.String({ description: "Content to write to the file" }),
});

export const writeToolSystemPromptContribution = {
	snippet: "Create or overwrite files",
	guidelines: ["Use write only for new files or complete rewrites."],
} as const;

export type WriteToolInput = Static<typeof writeSchema>;

/**
 * Pluggable operations for the write tool.
 * Override these to delegate file writing to remote systems (for example SSH).
 */
export interface WriteOperations {
	/** Write content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Create directory recursively */
	mkdir: (dir: string) => Promise<void>;
	/**
	 * Modification time and size, or undefined when the file does not exist, for read-before-edit. Without it
	 * that check is skipped.
	 */
	stat?: (absolutePath: string) => Promise<FileStamp | undefined>;
}

const defaultWriteOperations: WriteOperations = {
	writeFile: (path, content) => atomicWriteFile(path, content),
	mkdir: (dir) => fsMkdir(dir, { recursive: true }).then(() => {}),
	stat: async (path) => {
		try {
			const stats = await fsStat(path);
			return { mtimeMs: stats.mtimeMs, size: stats.size };
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
			throw error;
		}
	},
};

export interface WriteToolOptions {
	/** Custom operations for file writing. Default: local filesystem */
	operations?: WriteOperations;
	/** Optional per-session read tracker for staleness checks and recording writes. */
	fileReadState?: FileReadState;
	/** Validation mode when overwriting an existing file with fileReadState attached. Default: "mtime-only". */
	readBeforeEditMode?: ReadBeforeEditMode | (() => ReadBeforeEditMode);
	/**
	 * Refuse to overwrite an existing file not read in this session or changed on disk since the last read
	 * (ZCode audit finding 24). Default: `NYCODE_READ_BEFORE_EDIT=1`, off until evaluated. The read tool records
	 * reads only while that flag or read dedup is on.
	 */
	requireReadBeforeEdit?: boolean;
}

export function createWriteToolDefinition(
	cwd: string,
	options?: WriteToolOptions,
): ToolDefinition<typeof writeSchema, undefined> {
	const useLocalGuards = options?.operations === undefined;
	const fileReadState = options?.fileReadState;
	const readBeforeEditMode = options?.readBeforeEditMode;
	const ops = options?.operations ?? defaultWriteOperations;
	const requireRead = options?.requireReadBeforeEdit ?? readBeforeEditEnabled();
	return {
		name: "write",
		label: "write",
		// A read or edit later in the same batch must observe this write, not race it.
		concurrency: "exclusive",
		description:
			"Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
		promptSnippet: writeToolSystemPromptContribution.snippet,
		promptGuidelines: [...writeToolSystemPromptContribution.guidelines],
		parameters: writeSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			_toolCallId,
			{ path, content }: { path: string; content: string },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			const absolutePath = resolveToCwd(path, ctx?.cwd || cwd);
			const dir = dirname(absolutePath);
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

				if (fileReadState && useLocalGuards) {
					let existingStat: { mtimeMs: number } | undefined;
					try {
						existingStat = await fsStat(absolutePath);
					} catch {
						existingStat = undefined;
					}
					if (existingStat) {
						const mode: ReadBeforeEditMode =
							typeof readBeforeEditMode === "function"
								? readBeforeEditMode()
								: (readBeforeEditMode ?? "mtime-only");
						const validation = fileReadState.validateBeforeEdit(absolutePath, existingStat.mtimeMs, mode);
						if (!validation.ok) {
							throw new Error(validation.message);
						}
					}
					throwIfAborted();
				}

				const sessionManager = ctx?.sessionManager;
				const readStamp = requireRead && sessionManager ? ops.stat : undefined;
				if (readStamp && sessionManager) {
					const stamp = await readStamp(absolutePath);
					throwIfAborted();
					// A new file has nothing to read first.
					const reason = stamp && staleReadReason(sessionManager, absolutePath, stamp);
					if (reason) throw new Error(`Could not overwrite file: ${path}: ${reason}.`);
				}
				// Create parent directories if needed.
				await ops.mkdir(dir);
				throwIfAborted();

				// Write the file contents.
				await ops.writeFile(absolutePath, content);
				if (sessionManager) {
					recordWrite(sessionManager, absolutePath, readStamp ? await readStamp(absolutePath) : undefined);
				}
				throwIfAborted();

				if (fileReadState && useLocalGuards) {
					const updatedStat = await fsStat(absolutePath);
					fileReadState.recordWrite(absolutePath, updatedStat.mtimeMs);
				}

				return {
					content: [{ type: "text", text: `Successfully wrote to ${path}` }],
					details: undefined,
				};
			});
		},
		...writeRenderers,
	};
}

export function createWriteTool(cwd: string, options?: WriteToolOptions): TypeBoxAgentTool<typeof writeSchema> {
	return wrapToolDefinition(createWriteToolDefinition(cwd, options));
}
