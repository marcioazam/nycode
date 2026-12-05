/**
 * /redo: one level of undo for /rewind. Before a rewind replaces the files and the conversation leaf, the state it
 * will overwrite is saved here: the files' current content as a commit under REDO_REF (built on a side index, so the
 * shadow repo's checkpoint chain is untouched) and the session leaf. A new checkpoint discards it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionCommandContext } from "../../core/extensions/types.ts";
import {
	fileStamp,
	NO_KEEP_FILES,
	partitionSafeCheckpointFiles,
	removalBlocker,
	restoreConversation,
	YES_REMOVE_FILES,
} from "./checkpoints.ts";
import type { ShadowRepo } from "./shadow.ts";

const REDO_REF = "refs/nycode/redo";
const REDO_INDEX = "redo-index";

/** What a rewind is about to overwrite. */
interface RedoState {
	/** Commit with the files as they were; undefined for a conversation-only rewind. */
	ref: string | undefined;
	/** Files the rewind may recreate: absent before it, so a redo removes them again. */
	absent: string[];
	/** Stamp of each `absent` file right after the rewind recreated it; a redo removes only files still matching. */
	recreatedStamps: Record<string, string>;
	/** Session leaf before the rewind. */
	leafId: string | null;
}

/** Every file a rewind to `ref` can overwrite: the ref's own files and the files first edited after it. */
export async function rewindFileSet(shadow: ShadowRepo, ref: string): Promise<string[]> {
	const listed = await shadow.gitShadow(["ls-tree", "-r", "-z", "--name-only", "--end-of-options", ref]);
	const files = new Set(listed.code === 0 ? listed.stdout.split("\0").filter(Boolean) : []);
	for (const group of (await shadow.collectLaterBaselines(ref)).values()) for (const file of group) files.add(file);
	return [...files];
}

export class RedoStore {
	private readonly shadow: ShadowRepo;
	private state: RedoState | undefined;

	constructor(shadow: ShadowRepo) {
		this.shadow = shadow;
	}

	/** Save the files (work-tree-relative) and the leaf a rewind is about to replace, dropping an older redo. */
	async record(ctx: Pick<ExtensionCommandContext, "ui">, leafId: string | null, files: string[]): Promise<void> {
		await this.discard();
		const { workTree, shadowDir } = this.shadow;
		if (files.length === 0 || !workTree || !shadowDir) {
			this.state = { ref: undefined, absent: [], recreatedStamps: {}, leafId };
			return;
		}
		const safe = partitionSafeCheckpointFiles(workTree, files).safeFiles;
		const present = safe.filter((rel) => fs.existsSync(path.join(workTree, rel)));
		const ref = await this.commitCurrent(shadowDir, present);
		if (ref === undefined) {
			ctx.ui.notify("Não foi possível guardar o estado atual para /redo", "warning");
			return;
		}
		this.state = { ref, absent: safe.filter((rel) => !present.includes(rel)), recreatedStamps: {}, leafId };
	}

	/** Called once the rewind has restored the files: remember what it recreated, as it was left. */
	markRecreated(): void {
		const { workTree } = this.shadow;
		if (!this.state || !workTree) return;
		for (const rel of this.state.absent) {
			const stamp = fileStamp(path.join(workTree, rel));
			if (stamp !== "absent") this.state.recreatedStamps[rel] = stamp;
		}
	}

	/** Restore what the last rewind overwrote: the files, then the conversation leaf. */
	async apply(
		ctx: ExtensionCommandContext,
		withRewinding: <T>(navigate: () => Promise<T>) => Promise<T>,
	): Promise<void> {
		const state = this.state;
		if (!state) {
			ctx.ui.notify("Nada para refazer", "info");
			return;
		}
		if (state.ref && !(await this.restoreFiles(ctx, state.ref))) return;
		await this.removeRecreated(ctx, state);
		const targetLeafId = state.leafId;
		if (targetLeafId !== null && targetLeafId !== ctx.sessionManager.getLeafId()) {
			const navigated = await withRewinding(() => restoreConversation(ctx, targetLeafId));
			if (!navigated) return;
		}
		await this.discard();
		ctx.ui.notify("✓ Refeito · o estado de antes do /rewind foi restaurado", "info");
	}

	/** Forget the saved state; called when a new checkpoint makes it stale. */
	async discard(): Promise<void> {
		if (!this.state) return;
		const hadRef = this.state.ref !== undefined;
		this.state = undefined;
		if (hadRef) await this.shadow.gitShadow(["update-ref", "-d", REDO_REF]);
	}

	/** The commit of `present` as they are now, built on a side index so HEAD and the main index stay put. */
	private async commitCurrent(shadowDir: string, present: string[]): Promise<string | undefined> {
		const indexFile = path.join(shadowDir, REDO_INDEX);
		const env = { GIT_INDEX_FILE: indexFile };
		fs.rmSync(indexFile, { force: true });
		try {
			if (present.length > 0 && !(await this.addAll(present, env))) return undefined;
			const tree = await this.shadow.gitShadow(["write-tree"], env);
			if (tree.code !== 0) return undefined;
			const commit = await this.shadow.gitShadow(
				["-c", "commit.gpgsign=false", "commit-tree", "-m", "redo", tree.stdout.trim()],
				env,
			);
			if (commit.code !== 0) return undefined;
			const updated = await this.shadow.gitShadow(["update-ref", REDO_REF, commit.stdout.trim()]);
			return updated.code === 0 ? REDO_REF : undefined;
		} finally {
			fs.rmSync(indexFile, { force: true });
		}
	}

	/** --force: the checkpoint held these files, so an ignore rule that appeared since must not drop them. */
	private async addAll(files: string[], env: NodeJS.ProcessEnv): Promise<boolean> {
		if ((await this.shadow.gitShadow(["add", "--force", "--", ...files], env)).code === 0) return true;
		let added = 0;
		for (const file of files) {
			if ((await this.shadow.gitShadow(["add", "--force", "--", file], env)).code === 0) added++; // NOSONAR typescript:S9382 - one index file, one writer at a time
		}
		return added > 0;
	}

	private async restoreFiles(ctx: Pick<ExtensionCommandContext, "ui">, ref: string): Promise<boolean> {
		if (!this.shadow.workTree) return false;
		const listed = await this.shadow.gitShadow(["ls-tree", "-r", "-z", "--name-only", "--end-of-options", ref]);
		const files = listed.code === 0 ? listed.stdout.split("\0").filter(Boolean) : [];
		if (files.length === 0) return true;
		const { safeFiles } = partitionSafeCheckpointFiles(this.shadow.workTree, files, (message, level) =>
			ctx.ui.notify(message, level),
		);
		if (safeFiles.length === 0) return true;
		const result = await this.shadow.gitShadow(["checkout", "-f", "--end-of-options", ref, "--", ...safeFiles]);
		if (result.code === 0) return true;
		ctx.ui.notify(`Não foi possível refazer o código: ${result.stderr.trim() || "git checkout failed"}`, "warning");
		return false;
	}

	/** Files the rewind recreated did not exist before it; they go only after the user sees the list. */
	private async removeRecreated(ctx: ExtensionCommandContext, state: RedoState): Promise<void> {
		const { workTree } = this.shadow;
		if (!workTree || !ctx.hasUI) return;
		const present = state.absent.filter((rel) => fs.existsSync(path.join(workTree, rel)));
		if (present.length === 0) return;
		const choice = await ctx.ui.select(
			`Remover os arquivos que o /rewind recriou?\n${present.map((rel) => `  ${rel}`).join("\n")}`,
			[YES_REMOVE_FILES, NO_KEEP_FILES],
		);
		if (choice !== YES_REMOVE_FILES) return;
		// A file edited since the rewind recreated it, or reached through a symlink, stays.
		for (const rel of present) {
			const blocker = removalBlocker(workTree, rel, state.recreatedStamps[rel]);
			if (blocker) ctx.ui.notify(`Arquivo mantido (${blocker}): ${rel}`, "warning");
			else fs.rmSync(path.join(workTree, rel), { force: true });
		}
	}
}
