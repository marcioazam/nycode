/**
 * Manual edits between runs. A run's checkpoint holds the snapshot taken before it (`ref`) and, once it ends, the one
 * taken after it (`endRef`). A tracked file that differs between run N's end and run N+1's start was changed by the
 * user (or another tool) while the agent was idle, so /rewind lists it and offers to keep it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionContext } from "../../core/extensions/types.ts";
import {
	type Checkpoint,
	DISCARD_MANUAL_EDITS,
	KEEP_MANUAL_EDITS,
	partitionSafeCheckpointFiles,
} from "./checkpoints.ts";
import type { ShadowRepo } from "./shadow.ts";

const LISTED_FILES = 8;

interface ManualEdit {
	kind: "modified" | "deleted";
	/** The `start` snapshot of the run after the edit: the content to keep. */
	ref: string;
}

/**
 * Files changed between a run's end and the next run's start, for the runs from `from` on (`ordered` is oldest first).
 * Added files are left out: a file first edited by the agent in run N+1 is absent from run N's snapshots, and its
 * pre-edit content is not an edit the rewind could lose.
 */
async function manualEditsSince(
	shadow: ShadowRepo,
	ordered: readonly Checkpoint[],
	from: Checkpoint,
): Promise<Map<string, ManualEdit>> {
	const edits = new Map<string, ManualEdit>();
	const start = ordered.findIndex((c) => c.entryId === from.entryId);
	if (start < 0) return edits;
	for (let i = start; i + 1 < ordered.length; i++) {
		const endRef = ordered[i]?.endRef;
		const next = ordered[i + 1]?.ref;
		if (!endRef || !next || endRef === next) continue;
		const diff = await shadow.gitShadow([
			"diff",
			"--name-status",
			"-z",
			"--no-renames",
			"--diff-filter=MD",
			"--end-of-options",
			endRef,
			next,
		]); // NOSONAR typescript:S9382 - sequential: one git at a time on the shadow repo
		if (diff.code !== 0) continue;
		const tokens = diff.stdout.split("\0").filter(Boolean);
		for (let t = 0; t + 1 < tokens.length; t += 2) {
			const status = tokens[t];
			const file = tokens[t + 1];
			if (status !== undefined && file !== undefined) {
				edits.set(file, { kind: status === "D" ? "deleted" : "modified", ref: next });
			}
		}
	}
	return edits;
}

/** Put the manual edits back as they were when the next run started (a later edit of the same file wins). */
async function keepManualEdits(
	shadow: ShadowRepo,
	ctx: Pick<ExtensionContext, "ui">,
	edits: Map<string, ManualEdit>,
): Promise<void> {
	const workTree = shadow.workTree;
	if (!workTree) return;
	const { safeFiles } = partitionSafeCheckpointFiles(workTree, [...edits.keys()]);
	const byRef = new Map<string, string[]>();
	for (const file of safeFiles) {
		const edit = edits.get(file);
		if (!edit) continue;
		if (edit.kind === "deleted") fs.rmSync(path.join(workTree, file), { force: true });
		else byRef.set(edit.ref, [...(byRef.get(edit.ref) ?? []), file]);
	}
	for (const [ref, files] of byRef) {
		const result = await shadow.gitShadow(["checkout", "-f", "--end-of-options", ref, "--", ...files]); // NOSONAR typescript:S9382 - index lock forbids parallel checkouts
		if (result.code !== 0) {
			ctx.ui.notify(
				`Não foi possível reaplicar edições manuais (${files.join(", ")}): ${result.stderr.trim() || "git checkout failed"}`,
				"warning",
			);
		}
	}
}

/**
 * `shadow.restoreCode`, preserving the manual edits made between runs unless the user declines. Interactive: ask with
 * the file list. Without UI: keep them and print the list. A cancelled question keeps them (the user's work wins).
 */
export async function restoreCodeKeepingManualEdits(
	shadow: ShadowRepo,
	ctx: Pick<ExtensionContext, "ui" | "hasUI">,
	ordered: readonly Checkpoint[],
	checkpoint: Checkpoint,
): ReturnType<ShadowRepo["restoreCode"]> {
	const edits = await manualEditsSince(shadow, ordered, checkpoint);
	if (edits.size === 0) return shadow.restoreCode(ctx, checkpoint);
	const names = [...edits.keys()];
	const listed = `${names.slice(0, LISTED_FILES).join(", ")}${names.length > LISTED_FILES ? ` (+${names.length - LISTED_FILES})` : ""}`;
	let keep = true;
	if (ctx.hasUI) {
		const answer = await ctx.ui.select(`Edições manuais entre as execuções: ${listed}. Manter ao restaurar?`, [
			KEEP_MANUAL_EDITS,
			DISCARD_MANUAL_EDITS,
		]);
		keep = answer !== DISCARD_MANUAL_EDITS;
	} else {
		ctx.ui.notify(`Edições manuais entre as execuções mantidas: ${listed}`, "info");
	}
	const res = await shadow.restoreCode(ctx, checkpoint);
	if (res.ok && keep) await keepManualEdits(shadow, ctx, edits);
	return res;
}
