/**
 * The per-session shadow git repo behind /rewind: a bare repo under <agent dir>/checkpoints/<session> that
 * snapshots the files this session edited, plus capture, restore and diff-stat operations on it.
 * Never touches the project's own git state.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "../../config.ts";
import type { ExtensionAPI, ExtensionContext } from "../../core/extensions/types.ts";
import { buildSafeGitArgs, cleanGitEnv } from "../../git/hardened-git.ts";
import { errorMessage } from "../_shared/util/values.ts";
import {
	ADDED_FILES_LOG,
	BASELINE_MESSAGE,
	CHECKPOINT_REF_PREFIX,
	type Checkpoint,
	checkpointRetentionDays,
	cwdSlug,
	firstAdditions,
	isOutsideBase,
	isUnsafeCheckpointTarget,
	parseNumstatSummary,
	partitionSafeCheckpointFiles,
	pruneCheckpointRepos,
	recordedWorkTree,
	rememberWorkTree,
	sessionSlug,
} from "./checkpoints.ts";

/** Claude Code 2.1.333 continues after 30 s when a git call stalls; the checkpoint git gets the same bound. */
export const GIT_TIMEOUT_MS = 30_000;

const DISABLED_RESULT = {
	stdout: "",
	stderr: "checkpoints disabled after a git timeout",
	code: 1,
	killed: false,
	truncated: false,
};

export class ShadowRepo {
	readonly nycode: Pick<ExtensionAPI, "exec">;
	shadowDir: string | undefined;
	workTree: string | undefined;
	// Latched when a git process is killed on the timeout: checkpoints stay off for the rest of the
	// session rather than letting one stalled git stall every later turn. Reset at session_start.
	disabled = false;
	/** Fired once, when the timeout latch flips; the extension turns it into the session's one warning. */
	onDisabled: (() => void) | undefined;
	// Set in ensureShadow: whether the live session has no session file (--no-session),
	// whose shadow repo session_shutdown then knows is safe to remove on a real quit.
	ephemeral = false;
	// Absolute paths this session's edit tools targeted: the whole of what a checkpoint
	// captures. Seeded on resume from the last commit, so a resumed session keeps
	// snapshotting the files it was already tracking.
	readonly touched = new Set<string>();
	// The ref holding the in-flight run's checkpoint, moved as later baselines arrive.
	runRef: string | undefined;
	refSeq = 0;

	constructor(nycode: Pick<ExtensionAPI, "exec">) {
		this.nycode = nycode;
	}

	/** git with the repository's hooks and fsmonitor off and inherited `GIT_*` redirections dropped.
	 * Every call carries GIT_TIMEOUT_MS: a stalled git (an NFS mount, a credential prompt) used to
	 * pin the session's startup or turn. A kill flips the session's disabled latch. */
	async git(args: string[], cwd: string, extraEnv?: NodeJS.ProcessEnv): ReturnType<ExtensionAPI["exec"]> {
		if (this.disabled) return DISABLED_RESULT;
		const result = await this.nycode.exec("git", buildSafeGitArgs(args), {
			cwd,
			env: { ...cleanGitEnv(), ...extraEnv },
			timeout: GIT_TIMEOUT_MS,
		});
		if (result.killed && !this.disabled) {
			this.disabled = true;
			this.onDisabled?.();
		}
		return result;
	}

	/** `extraEnv` is for a side index (`GIT_INDEX_FILE`), never for redirecting the repository. */
	gitShadow(args: string[], extraEnv?: NodeJS.ProcessEnv): ReturnType<ExtensionAPI["exec"]> {
		if (!this.shadowDir || !this.workTree)
			return Promise.resolve({
				stdout: "",
				stderr: "shadow repo not initialized",
				code: 1,
				killed: false,
				truncated: false,
			});
		// A snapshot layer must be byte-faithful: with the host's autocrlf (the
		// Windows default) the shadow checkout would rewrite every restored file's
		// line endings, so conversion is pinned off for every shadow operation.
		return this.git(
			["-c", "core.autocrlf=false", "--git-dir", this.shadowDir, "--work-tree", this.workTree, ...args],
			this.workTree,
			extraEnv,
		);
	}

	async ensureShadow(ctx: ExtensionContext): Promise<void> {
		this.workTree = ctx.cwd;
		const sessionFile = (ctx.sessionManager as { getSessionFile?: () => string | undefined }).getSessionFile?.();
		this.ephemeral = sessionFile === undefined;
		const checkpointsRoot = path.join(getAgentDir(), "checkpoints");
		this.shadowDir = path.join(checkpointsRoot, sessionSlug(sessionFile));
		// A resumed session can arrive from a different directory than the one the shadow
		// snapshotted; restoring those commits here would silently overwrite unrelated
		// same-named files. Key a fresh shadow to this directory instead of ever checking
		// one tree out into another. Resuming back in the recorded directory takes the
		// original shadow again, so its checkpoints stay restorable there.
		const recorded = recordedWorkTree(this.shadowDir);
		if (recorded && path.resolve(recorded) !== path.resolve(ctx.cwd)) {
			this.shadowDir = path.join(checkpointsRoot, `${sessionSlug(sessionFile)}-${cwdSlug(ctx.cwd)}`);
			ctx.ui.notify(
				`Os checkpoints desta sessão foram gravados em ${recorded}; começando checkpoints novos para ${ctx.cwd} (os anteriores não podem ser restaurados aqui)`,
				"warning",
			);
		}
		pruneCheckpointRepos(checkpointsRoot, checkpointRetentionDays(), this.shadowDir);
		const check = await this.git(["--git-dir", this.shadowDir, "rev-parse", "--git-dir"], ctx.cwd);
		if (this.disabled) return; // the timeout warning already fired; do not retry init against a stalled git
		if (check.code !== 0) {
			const init = await this.git(["init", "--bare", "-b", "main", this.shadowDir], ctx.cwd);
			if (init.code !== 0) {
				// Every later snapshot fails against the missing repo, so without this the
				// user first learns /rewind is dead at the moment they need it.
				ctx.ui.notify(`Checkpoints desligados: ${init.stderr.trim() || "git init failed"}`, "warning");
				return;
			}
			await this.git(["--git-dir", this.shadowDir, "config", "user.email", "checkpoint@nycode"], ctx.cwd);
			await this.git(["--git-dir", this.shadowDir, "config", "user.name", "nycode-checkpoint"], ctx.cwd);
		}
		// Written on every start, so repos that predate the sidecar pick it up too.
		rememberWorkTree(this.shadowDir, ctx.cwd);
		await this.mirrorLocalExcludes(ctx);
	}

	/** /fork writes a new session file and copies the branch's checkpoint entries into it,
	 * while the shadow repository is keyed to the session file: the refs those entries name
	 * live in the parent's shadow, and a restore from the fork's own answered "invalid
	 * reference". A local bare-to-bare fetch brings them across. Best effort: a parent
	 * shadow already pruned leaves those checkpoints unrestorable, as they were. */
	async inheritCheckpointRefs(previousSessionFile: string): Promise<void> {
		const parentShadow = path.join(getAgentDir(), "checkpoints", sessionSlug(previousSessionFile));
		if (parentShadow === this.shadowDir || !fs.existsSync(parentShadow)) return;
		await this.gitShadow([
			"fetch",
			"--quiet",
			parentShadow,
			`+${CHECKPOINT_REF_PREFIX}/*:${CHECKPOINT_REF_PREFIX}/*`,
		]);
	}

	/** git reads ignore rules from the tree's .gitignore files, the user's global excludes,
	 * and $GIT_DIR/info/exclude. The shadow is the GIT_DIR here, so the repo's own
	 * .git/info/exclude (where secrets and scratch that must never be committed live)
	 * would be snapshotted and restored. Mirror it into the shadow on every start; the
	 * global excludes stay untouched (core.excludesFile is single-valued, so pointing it
	 * at the repo file would replace them). */
	async mirrorLocalExcludes(ctx: ExtensionContext): Promise<void> {
		const cwd = ctx.cwd;
		if (!this.shadowDir) return;
		// Resolved through git so a linked worktree maps to its common dir; outside a repo
		// git exits 128 and there is nothing to mirror.
		const located = await this.git(["rev-parse", "--git-path", "info/exclude"], cwd);
		const target = path.join(this.shadowDir, "info", "exclude");
		try {
			const source = located.code === 0 ? path.resolve(cwd, located.stdout.trim()) : undefined;
			if (source && fs.existsSync(source)) {
				fs.mkdirSync(path.dirname(target), { recursive: true });
				fs.copyFileSync(source, target);
			} else {
				fs.rmSync(target, { force: true });
			}
		} catch (error) {
			// Without the mirror, files the user excluded locally are snapshotted into the
			// checkpoint store and restored by /rewind, so this is not a silent fallback.
			ctx.ui.notify(
				`Os checkpoints não conseguem respeitar o .git/info/exclude deste repositório: ${errorMessage(error)}`,
				"warning",
			);
		}
	}

	/** A tracked file as git names it: a work-tree-relative slash-separated path, or
	 * undefined for anything outside the work tree, which git refuses as a pathspec.
	 * Paths are compared in this form throughout, never as absolutes: git echoes a
	 * pathspec back verbatim, while the same file can spell its absolute path two ways
	 * on Windows (a short 8.3 temp directory against its long form). */
	workTreePath(file: string): string | undefined {
		if (!this.workTree) return undefined;
		const rel = path.relative(this.workTree, file);
		if (rel === "" || isOutsideBase(rel)) return undefined;
		return rel.split(path.sep).join("/");
	}

	/** The paths the last checkpoint commit holds. A tracked file deleted since then still
	 * matches a pathspec through this, so its removal is staged instead of the stale index
	 * entry silently riding along into the next checkpoint. */
	async committedPaths(): Promise<Set<string>> {
		// -z: without it git quotes and octal-escapes a non-ASCII name, and the quoted form
		// is a pathspec that matches nothing, which fails every later add of the session.
		const listed = await this.gitShadow(["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
		if (listed.code !== 0) return new Set();
		return new Set(listed.stdout.split("\0").filter(Boolean));
	}

	/** git rejects the whole pathspec when one entry is ignored, so the ignored paths are
	 * dropped before the add rather than costing the run its checkpoint. */
	async withoutIgnored(files: string[]): Promise<string[]> {
		const checked = await this.gitShadow(["-c", "core.quotePath=false", "check-ignore", "--", ...files]);
		if (checked.code !== 0) return files;
		const ignored = new Set(checked.stdout.split("\n").filter(Boolean));
		return files.filter((file) => !ignored.has(file));
	}

	/** The tracked files git will accept: inside the work tree, and either on disk or in
	 * the last commit. A pathspec matching neither aborts the entire add, taking the
	 * checkpoint with it. */
	async addablePaths(): Promise<string[]> {
		if (!this.workTree) return [];
		const inside: Array<{ file: string; rel: string }> = [];
		for (const file of this.touched) {
			const rel = this.workTreePath(file);
			if (rel !== undefined && !isUnsafeCheckpointTarget(this.workTree, rel, file)) {
				inside.push({ file, rel });
			}
		}
		if (inside.length === 0) return [];
		const committed = await this.committedPaths();
		const live = inside.filter(({ file, rel }) => fs.existsSync(file) || committed.has(rel)).map(({ rel }) => rel);
		return live.length === 0 ? [] : this.withoutIgnored(live);
	}

	/** Point this run's ref at the commit. Publishing a ref rather than the raw sha lets a
	 * baseline captured later in the run move the checkpoint forward without rewriting a
	 * commit that an earlier checkpoint may share. */
	async publishRun(sha: string, createdAt: string): Promise<{ ref: string; createdAt: string }> {
		const ref = `${CHECKPOINT_REF_PREFIX}/${Date.now().toString(36)}-${++this.refSeq}`;
		const update = await this.gitShadow(["update-ref", ref, sha]);
		if (update.code !== 0) return { ref: sha, createdAt };
		this.runRef = ref;
		return { ref, createdAt };
	}

	/** Fold a file's pre-edit content into the run's checkpoint. A file first edited part
	 * way through a run is absent from that run's pre-run snapshot, so without this its
	 * checkpoint holds no baseline and /rewind cannot undo that first edit. */
	/** `file` named by the real directory it sits in, when a symlink inside the work tree
	 * leads there. git refuses a pathspec that passes through a symlink ("beyond a symbolic
	 * link"), so the file has to be tracked where it really is. The real directory is mapped
	 * back under the work tree as the session spells it: a cwd that is itself a symlinked
	 * path (macOS /var) must not push every file outside the tree. */
	throughSymlinks(file: string): string {
		if (!this.workTree) return file;
		try {
			const realTree = fs.realpathSync(this.workTree);
			const realDir = fs.realpathSync(path.dirname(file));
			const inside = path.relative(realTree, realDir);
			if (isOutsideBase(inside)) return file;
			return path.join(this.workTree, inside, path.basename(file));
		} catch {
			return file;
		}
	}

	async captureBaseline(file: string, rawAbsPath?: string, ctx?: Pick<ExtensionContext, "ui">): Promise<void> {
		const rel = this.workTreePath(file);
		if (!this.workTree || !this.runRef || rel === undefined || !fs.existsSync(file)) return;
		const unsafeReason = isUnsafeCheckpointTarget(this.workTree, rel, rawAbsPath ?? file);
		if (unsafeReason) {
			ctx?.ui.notify(`Arquivo ignorado no checkpoint/rewind por ser ${unsafeReason}: ${rel}`, "warning");
			return;
		}
		if ((await this.withoutIgnored([rel])).length === 0) return;
		if (!(await this.addPaths([rel]))) return;
		// A commit, never an amend: the run's checkpoint can be a commit an earlier
		// checkpoint also points at, and rewriting it would strand that one. Its own message
		// lets a rewind to an earlier checkpoint find the file's content there.
		const commit = await this.commitShadow([], BASELINE_MESSAGE);
		if (commit.code !== 0) return;
		const sha = await this.gitShadow(["rev-parse", "HEAD"]);
		if (sha.code === 0) await this.gitShadow(["update-ref", this.runRef, sha.stdout.trim()]);
	}

	/** Stage what `git add` silently skipped. For a path under another repository (a
	 * workspace of clones, a submodule, $HOME) it exits 0 and stages nothing, so the edit
	 * was never snapshotted while /rewind still reported success. Such a file is written to
	 * the index directly, which `checkout` restores like any other entry. A deletion needs
	 * nothing here: `git add` does stage the removal of an entry the index already holds. */
	async stageSkippedPaths(paths: string[]): Promise<void> {
		if (!this.workTree) return;
		const listed = await this.gitShadow(["ls-files", "-z", "--", ...paths]);
		if (listed.code !== 0) return;
		const indexed = new Set(listed.stdout.split("\0").filter(Boolean));
		for (const rel of paths) {
			if (!indexed.has(rel) && fs.existsSync(path.join(this.workTree, rel))) await this.indexDirectly(rel); // NOSONAR typescript:S9382 - git index lock forbids parallel index writes
		}
	}

	async indexDirectly(rel: string): Promise<void> {
		if (!this.workTree) return;
		const blob = await this.gitShadow(["hash-object", "-w", "--", rel]);
		if (blob.code !== 0) return;
		let executable = false;
		try {
			const st = fs.lstatSync(path.join(this.workTree, rel));
			if (!st.isFile() || st.nlink > 1) return;
			executable = (st.mode & 0o111) !== 0;
		} catch {
			return;
		}
		await this.gitShadow([
			"update-index",
			"--add",
			"--cacheinfo",
			`${executable ? "100755" : "100644"},${blob.stdout.trim()},${rel}`,
		]);
	}

	/** Stage the tracked paths. git fails the whole add when one pathspec is refused, which
	 * used to end checkpointing for the session over a single path. On a failure each path
	 * is added alone and one git still refuses is dropped from the edit set, so it costs
	 * its own checkpoint and nobody else's. False only when nothing could be staged. */
	async addPaths(paths: string[]): Promise<boolean> {
		if ((await this.gitShadow(["add", "--", ...paths])).code === 0) {
			await this.stageSkippedPaths(paths);
			return true;
		}
		let staged = 0;
		for (const rel of paths) {
			const added = (await this.gitShadow(["add", "--", rel])).code === 0; // NOSONAR typescript:S9382 - git index lock forbids parallel adds
			if (added) staged++;
			else if (this.workTree) this.touched.delete(path.resolve(this.workTree, rel));
		}
		return staged > 0;
	}

	async snapshot(): Promise<{ ref: string; createdAt: string } | undefined> {
		const createdAt = new Date().toISOString();
		const paths = await this.addablePaths();
		if (paths.length > 0 && !(await this.addPaths(paths))) return undefined;
		// Decide "nothing changed" from the index, not from the commit exit code: a commit can
		// also fail on the user's global signing or hooks config, and reusing HEAD then would
		// record a ref that predates the current tree, so /rewind restores the wrong state.
		// Untracked files are excluded because the work tree is full of files this session
		// never edited; counting them would make every run look changed.
		const status = await this.gitShadow(["status", "--porcelain", "--untracked-files=no"]);
		const nothingChanged = status.code === 0 && status.stdout.trim() === "";
		if (nothingChanged) {
			const head = await this.gitShadow(["rev-parse", "HEAD"]);
			if (head.code === 0) return this.publishRun(head.stdout.trim(), createdAt);
		}
		const commit = await this.commitShadow(nothingChanged ? ["--allow-empty"] : []);
		if (commit.code !== 0) return undefined; // real failure: do not record a stale ref
		const sha = await this.gitShadow(["rev-parse", "HEAD"]);
		return sha.code === 0 ? this.publishRun(sha.stdout.trim(), createdAt) : undefined;
	}

	/** Commit in the shadow repo, isolated from the user's global signing and hook config. */
	commitShadow(extra: string[], message = "checkpoint"): ReturnType<ExtensionAPI["exec"]> {
		return this.gitShadow([
			"-c",
			"commit.gpgsign=false",
			"-c",
			"core.hooksPath=/dev/null",
			"commit",
			...extra,
			"-m",
			message,
		]);
	}

	/** A file first edited after this checkpoint has its pre-edit content in its baseline commit. */
	async collectLaterBaselines(ref: string): Promise<Map<string, string[]>> {
		const inRef = await this.gitShadow(["ls-tree", "-r", "-z", "--name-only", "--end-of-options", ref]);
		const added = await this.gitShadow([...ADDED_FILES_LOG, "--end-of-options", `${ref}..HEAD`]);
		const bySha = new Map<string, string[]>();
		if (inRef.code !== 0 || added.code !== 0) return bySha;
		const atCheckpoint = new Set(inRef.stdout.split("\0").filter(Boolean));
		for (const [file, commit] of firstAdditions(added.stdout, atCheckpoint)) {
			if (commit.baseline) bySha.set(commit.sha, [...(bySha.get(commit.sha) ?? []), file]);
		}
		return bySha;
	}

	async restoreLaterBaselines(
		ref: string,
		ctx?: Pick<ExtensionContext, "ui">,
	): Promise<{ restored: number; error?: string }> {
		const bySha = await this.collectLaterBaselines(ref);
		let restored = 0;
		const notify = ctx ? (m: string, l: "warning") => ctx.ui.notify(m, l) : undefined;
		for (const [sha, files] of bySha) {
			const { safeFiles } = partitionSafeCheckpointFiles(this.workTree, files, notify);
			if (safeFiles.length === 0) continue;
			// Sequential on purpose: each checkout takes the shadow repo's index lock.
			const result = await this.gitShadow(["checkout", "-f", "--end-of-options", sha, "--", ...safeFiles]); // NOSONAR typescript:S9382 - git's index lock forbids parallel checkouts
			if (result.code !== 0) return { restored, error: result.stderr.trim() || "git checkout failed" };
			restored += safeFiles.length;
		}
		return { restored };
	}

	async restoreCode(
		ctx: Pick<ExtensionContext, "ui"> | undefined,
		checkpoint: Checkpoint,
	): Promise<{ ok: boolean; changed: boolean; restoredFiles: number; error?: string }> {
		if (!checkpoint.ref) {
			ctx?.ui.notify("Este ponto não tem snapshot de código · o código não foi alterado", "warning");
			return { ok: true, changed: false, restoredFiles: 0 };
		}
		const listed = await this.gitShadow(["ls-tree", "-r", "-z", "--name-only", "--end-of-options", checkpoint.ref]);
		const refFiles = listed.code === 0 ? listed.stdout.split("\0").filter(Boolean) : undefined;
		const empty = refFiles !== undefined && refFiles.length === 0;
		const notify = ctx ? (m: string, l: "warning") => ctx.ui.notify(m, l) : undefined;
		let restoredFiles = 0;

		if (!empty) {
			let checkoutArgs: string[] | undefined = ["checkout", "-f", "--end-of-options", checkpoint.ref, "--", "."];
			let checkedCount = refFiles?.length ?? 1;
			if (refFiles !== undefined) {
				const { safeFiles, skippedAny } = partitionSafeCheckpointFiles(this.workTree, refFiles, notify);
				if (skippedAny) {
					checkoutArgs =
						safeFiles.length > 0
							? ["checkout", "-f", "--end-of-options", checkpoint.ref, "--", ...safeFiles]
							: undefined;
					checkedCount = safeFiles.length;
				}
			}
			if (checkoutArgs) {
				const result = await this.gitShadow(checkoutArgs);
				if (result.code !== 0) {
					const err = result.stderr.trim() || "git checkout failed";
					ctx?.ui.notify(`Não foi possível restaurar o código: ${err}`, "warning");
					return { ok: false, changed: false, restoredFiles: 0, error: err };
				}
				restoredFiles += checkedCount;
			}
		}

		const later = await this.restoreLaterBaselines(checkpoint.ref, ctx);
		if (later.error) {
			ctx?.ui.notify(`Não foi possível restaurar o código: ${later.error}`, "warning");
			return { ok: false, changed: false, restoredFiles, error: later.error };
		}
		restoredFiles += later.restored;

		if (empty && later.restored === 0) {
			ctx?.ui.notify("Este ponto não tem arquivos · o código não foi alterado", "warning");
			return { ok: true, changed: false, restoredFiles: 0 };
		}
		return { ok: true, changed: true, restoredFiles };
	}

	async diffStatsForRewind(ref: string): Promise<{
		filesChanged: string[];
		insertions: number;
		deletions: number;
	}> {
		const filesChanged = new Set<string>();
		let insertions = 0;
		let deletions = 0;
		const collect = (stdout: string) => {
			const parsed = parseNumstatSummary(stdout);
			for (const f of parsed.files) filesChanged.add(f);
			insertions += parsed.insertions;
			deletions += parsed.deletions;
		};
		const refDiff = await this.gitShadow(["-c", "core.quotepath=off", "diff", "--numstat", "--end-of-options", ref]);
		if (refDiff.code === 0) collect(refDiff.stdout);
		for (const [sha, files] of await this.collectLaterBaselines(ref)) {
			const laterDiff = await this.gitShadow([
				"-c",
				"core.quotepath=off",
				"diff",
				"--numstat",
				"--end-of-options",
				sha,
				"--",
				...files,
			]);
			if (laterDiff.code === 0) collect(laterDiff.stdout);
		}
		return { filesChanged: [...filesChanged], insertions, deletions };
	}
}
