// The `apply_patch` tool: add, update, move and delete several files from one patch text. It passes the same
// permission gate as `edit`/`write` for every file it touches, and the same read-before-edit rule as `edit`.

import { stat } from "node:fs/promises";
import { Type } from "typebox";
import { defineTool, type ExtensionContext } from "../../core/extensions/types.ts";
import { gateToolCall } from "../../core/permissions/gate.ts";
import { withFileMutationQueue } from "../../core/tools/file-mutation/file-mutation-queue.ts";
import { readBeforeEditEnabled, recordWrite, staleReadReason } from "../../core/tools/read/file-read-state.ts";
import { assertSafeLocalFilePath } from "../../fs/safe-file-io.ts";
import { canonical, fileCalls, type ResolvedOp, resolveOp } from "../_shared/patch/calls.ts";
import { parsePatch } from "../_shared/patch/parser.ts";
import { commitChanges, planPatch } from "./apply.ts";

const DESCRIPTION = `Add, update, move and delete files with one patch. The patch text is:

*** Begin Patch
*** Add File: <path>
+<every line of the new file, each starting with +>
*** Update File: <path>
*** Move to: <new path>        (optional, renames the file)
@@ <optional line of the file that precedes the change>
 <context line, starting with a space>
-<line to remove>
+<line to add>
*** Delete File: <path>
*** End Patch

Rules: paths are relative to the working directory. Give 3 lines of context around each change, and an "@@ <line>" anchor when the context alone could match several places: a hunk that matches nowhere or in several places is rejected, and nothing is written. Several "@@" hunks may follow one "*** Update File:", in file order; "*** End of File" after a hunk pins it to the end of the file. All operations apply together or not at all. Read a file before updating it.`;

const ParamsSchema = Type.Object(
	{ patchText: Type.String({ description: "The full patch text, from *** Begin Patch to *** End Patch" }) },
	{ additionalProperties: false },
);

/** What a successful call changed: one entry per operation, as `A`dded, `M`odified, `D`eleted or `R`enamed. */
export interface ApplyPatchDetails {
	files: string[];
}

/** The `apply_patch` tool definition. */
export function createApplyPatchTool() {
	return defineTool({
		name: "apply_patch",
		label: "apply_patch",
		description: DESCRIPTION,
		promptSnippet: "Add, update, move or delete several files with one patch",
		parameters: ParamsSchema,
		// A read or edit later in the same batch must observe the patch, not race it.
		concurrency: "exclusive",
		// Registered only to stand in for edit/write on models trained on this format (see index.ts).
		defaultActive: false,
		async execute(_id, params, signal, _onUpdate, ctx) {
			if (signal?.aborted) throw new Error("Patch aborted");
			const cwd = await canonical(ctx.cwd);
			const ops = await Promise.all(parsePatch(params.patchText).map((op) => resolveOp(op, ctx.cwd, cwd)));
			for (const { abs, moveAbs } of ops) {
				for (const target of moveAbs === undefined ? [abs] : [abs, moveAbs])
					assertSafeLocalFilePath(target, "write");
			}
			await gateEveryFile(ops, ctx);

			const sessionManager = ctx.sessionManager;
			const requireRead = readBeforeEditEnabled();
			const staleReason = (abs: string, stamp: { mtimeMs: number; size: number }) =>
				requireRead ? staleReadReason(sessionManager, abs, stamp) : undefined;
			const targets = ops.flatMap(({ abs, moveAbs }) => (moveAbs === undefined ? [abs] : [abs, moveAbs]));
			const plan = await withMutationQueues(targets, async () => {
				if (signal?.aborted) throw new Error("Patch aborted");
				const planned = await planPatch(ops, staleReason);
				if (signal?.aborted) throw new Error("Patch aborted");
				await commitChanges(planned.changes);
				return planned;
			});
			for (const change of plan.changes) {
				const info = requireRead && change.kind === "write" ? await stat(change.abs) : undefined;
				recordWrite(sessionManager, change.abs, info && { mtimeMs: info.mtimeMs, size: info.size });
			}
			return {
				content: [{ type: "text" as const, text: `Applied patch:\n${plan.summary.join("\n")}` }],
				details: { files: plan.summary } satisfies ApplyPatchDetails,
			};
		},
	});
}

/** Judge each file as the call `edit` or `write` would be (the gate cannot see inside a patch); the first refusal ends the call. */
async function gateEveryFile(ops: ResolvedOp[], ctx: ExtensionContext): Promise<void> {
	const host = { runner: { createContext: () => ctx } };
	for (const { tool, input } of fileCalls(ops)) {
		const decision = await gateToolCall(tool, input, host);
		if (decision?.block) {
			throw new Error(`Patch refused by the permission gate for ${input.path}: ${decision.reason ?? "denied"}`);
		}
	}
}

/** Hold the mutation queue of every path at once, in a fixed order so two patches cannot wait on each other. */
async function withMutationQueues<T>(paths: string[], run: () => Promise<T>): Promise<T> {
	const [first, ...rest] = [...new Set(paths)].sort();
	if (first === undefined) return run();
	return withFileMutationQueue(first, () => withMutationQueues(rest, run));
}
