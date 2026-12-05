/**
 * Git Checkpoint Extension — Claude Code style /rewind on a per-session shadow git repo.
 *
 * Commits files touched by this session's edit tools (honoring .gitignore and .git/info/exclude)
 * into a bare repo under <agent dir>/checkpoints/<session> without touching the project's git state.
 * Each user prompt gets one checkpoint {entryId, ref, prompt, createdAt} persisted in the session file; when its run
 * ends the checkpoint gains `endRef` (a start/end pair, which MAX_CHECKPOINTS_PER_SESSION counts). A rewind lists the
 * files edited by hand between a run's end and the next run's start and offers to keep them (manual-edits.ts).
 * The shadow repo operations live in shadow.ts; /redo in redo.ts; bash-made changes in bash-changes.ts.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { parsePatch } from "../_shared/patch/parser.ts";
import { isProjectApprovedSilently } from "../_shared/project/project-approval.ts";
import { fileToolTarget } from "../_shared/rules/tool-target.ts";
import {
	getRewindFilesHandler,
	type RewindFilesFn,
	type RewindFilesOptions,
	type RewindFilesResult,
	setRewindFilesHandler,
} from "../_shared/seams/rewind-files.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { removeShellCreated, ShellChanges } from "./bash-changes.ts";
import {
	type Checkpoint,
	CUSTOM_TYPE,
	capCheckpoints,
	checkpointLabel,
	EDIT_TOOLS,
	findLastUserMessage,
	isFileCheckpointingEnabled,
	isUnsafeCheckpointTarget,
	MAX_CHECKPOINTS_PER_SESSION,
	NO_RESTORE_CODE,
	RESTORE_CHOICES,
	restoreConversation,
	rewindResult,
	storedCheckpoints,
	summarizeUpToCheckpoint,
	YES_RESTORE_CODE,
} from "./checkpoints.ts";
import { restoreCodeKeepingManualEdits } from "./manual-edits.ts";
import { RedoStore, rewindFileSet } from "./redo.ts";
import { ShadowRepo } from "./shadow.ts";

export default function gitCheckpointExtension(nycode: ExtensionAPI) {
	const checkpoints = new Map<string, Checkpoint>();
	const shadow = new ShadowRepo(nycode);
	const redo = new RedoStore(shadow);
	const shell = new ShellChanges(shadow);
	let pending: { ref: string; createdAt: string } | undefined;
	// A run (one user message) needs a single pre-run snapshot, no matter how many
	// assistant turns it drives. before_agent_start starts a run; the first turn_start
	// then snapshots and clears this, so turns 2..n skip the wasted git work.
	let runNeedsSnapshot = true;
	/** Whether the run about to start came from a prompt (see before_agent_start below). */
	let promptedRun = false;
	/** Whether the current turn already took (or attempted) a pre-turn snapshot. */
	let turnSnapshotted = false;
	// True while /rewind drives navigateTree itself, so session_before_tree does not ask the
	// code question a second time (the rewind mode already answered it).
	let rewinding = false;
	let sessionTrusted = false;
	// The current session's ui, refreshed at every session_start, for the one warning a git
	// timeout raises. Capturing the ui object (not the ctx) is safe across replacements.
	let sessionUI: ExtensionContext["ui"] | undefined;
	shadow.onDisabled = () =>
		sessionUI?.notify("Checkpoints desligados nesta sessão: o git não respondeu dentro de 30 segundos", "warning");

	function shellChangesEnabled(): boolean {
		return experimentalEnabled(nycode.getSettings?.() ?? {}, process.env, "checkpointShellChanges");
	}

	/** Run `navigate` with session_before_tree told that the extension itself drives the navigation. */
	async function withRewinding<T>(navigate: () => Promise<T>): Promise<T> {
		rewinding = true;
		try {
			return await navigate();
		} finally {
			rewinding = false;
		}
	}

	/** Files bash created in this checkpoint's run and in every later one, with their stamps: what rewinding to it would remove. */
	function shellCreatedSince(checkpoint: Checkpoint): { files: string[]; stamps: Record<string, string> } {
		const all = [...checkpoints.values()];
		const start = all.findIndex((c) => c.entryId === checkpoint.entryId);
		if (start < 0) return { files: [], stamps: {} };
		const later = all.slice(start);
		const stamps: Record<string, string> = {};
		for (const item of later) {
			if (item.shellStamps) Object.assign(stamps, item.shellStamps);
		}
		return {
			files: [...new Set(later.flatMap((c) => c.shellCreated ?? []))],
			stamps,
		};
	}

	function checkpointingEnabled(cwd: string, trusted = sessionTrusted, hasUI = true): boolean {
		const fallback = nycode.getSettings?.() as Record<string, unknown> | undefined;
		return isFileCheckpointingEnabled(cwd, os.homedir(), trusted, fallback, process.env, hasUI);
	}

	const rewindFiles: RewindFilesFn = async (
		entryId: string,
		options?: RewindFilesOptions,
	): Promise<RewindFilesResult> => {
		if (!shadow.workTree || !shadow.shadowDir || !checkpointingEnabled(shadow.workTree)) {
			return { canRewind: false, restored: false, restoredFiles: 0, error: "File checkpointing is disabled" };
		}
		const checkpoint = checkpoints.get(entryId);
		if (!checkpoint?.ref) {
			return {
				canRewind: false,
				restored: false,
				restoredFiles: 0,
				error: `No checkpoint found for entry: ${entryId}`,
			};
		}
		const stats = await shadow.diffStatsForRewind(checkpoint.ref);
		if (options?.dryRun) {
			return { canRewind: true, restored: false, restoredFiles: 0, ...stats };
		}
		const res = await shadow.restoreCode(undefined, checkpoint);
		if (!res.ok) {
			return {
				canRewind: false,
				restored: false,
				restoredFiles: res.restoredFiles,
				...stats,
				error: res.error ?? "Failed to restore files",
			};
		}
		return { canRewind: true, restored: res.changed, restoredFiles: res.restoredFiles, ...stats };
	};

	/** Restore the checkpoint's code, keeping files edited by hand between runs when the user agrees. */
	function restoreCode(ctx: Pick<ExtensionContext, "ui" | "hasUI">, checkpoint: Checkpoint) {
		return restoreCodeKeepingManualEdits(shadow, ctx, [...checkpoints.values()], checkpoint);
	}

	async function runRestoreMode(ctx: ExtensionCommandContext, checkpoint: Checkpoint): Promise<void> {
		const chosen = await ctx.ui.select(
			`Voltar para “${checkpoint.prompt || "(prompt vazio)"}” · o que desfazer:`,
			RESTORE_CHOICES.map((choice) => choice.label),
		);
		const mode = RESTORE_CHOICES.find((choice) => choice.label === chosen)?.mode;
		if (!mode) return;
		if (mode === "summarize_to_here") {
			const summarized = await summarizeUpToCheckpoint(ctx, checkpoint);
			if (summarized.ok) ctx.ui.notify(rewindResult(checkpoint.prompt, mode, false), "info");
			return;
		}
		const restoresCode = mode !== "conversation" && mode !== "summary";
		const shellCreated = restoresCode ? shellCreatedSince(checkpoint) : { files: [], stamps: {} };
		// What this rewind is about to overwrite or delete, kept for /redo: the files bash created go too.
		const overwritten = restoresCode && checkpoint.ref ? await rewindFileSet(shadow, checkpoint.ref) : [];
		await redo.record(ctx, ctx.sessionManager.getLeafId(), [...new Set([...overwritten, ...shellCreated.files])]);
		if (restoresCode) {
			const res = await restoreCode(ctx, checkpoint);
			if (!res.ok) return;
			redo.markRecreated();
			if (shadow.workTree) {
				await removeShellCreated(ctx, shadow.workTree, shellCreated.files, shellCreated.stamps);
			}
		}
		let promptInEditor = false;
		if (mode !== "code") {
			const restored = await withRewinding(() => restoreConversation(ctx, checkpoint.entryId, mode === "summary"));
			if (!restored) return;
			promptInEditor = restored.promptInEditor;
		}
		ctx.ui.notify(rewindResult(checkpoint.prompt, mode, promptInEditor), "info");
	}

	nycode.on("session_start", async (event, ctx) => {
		// Nycode's CLI builds a fresh extension instance per session replacement; only RPC mode can
		// reuse one across sessions. A mid-turn /new there fires session_start on
		// the same instance after turn_start took the pre-run snapshot but before turn_end saved
		// it; that pending ref belongs to the previous session and must not attach to the next
		// session's first turn_end. Re-arm runNeedsSnapshot too, so the next run snapshots its
		// own tree even though the prior run left it false.
		pending = undefined;
		runNeedsSnapshot = true;
		promptedRun = false;
		turnSnapshotted = false;
		shadow.runRef = undefined;
		shell.reset();
		sessionTrusted = isProjectApprovedSilently(ctx);
		sessionUI = ctx.ui;
		shadow.workTree = ctx.cwd;
		setRewindFilesHandler(rewindFiles);
		checkpoints.clear();
		shadow.touched.clear();
		shadow.disabled = false;
		if (!checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI)) {
			shadow.shadowDir = undefined;
			return;
		}
		await shadow.ensureShadow(ctx);
		const forkedFrom = event.reason === "fork" ? event.previousSessionFile : undefined;
		if (forkedFrom) await shadow.inheritCheckpointRefs(forkedFrom);
		for (const rel of await shadow.committedPaths()) shadow.touched.add(path.resolve(ctx.cwd, rel));
		// The same cap the append path enforces: a resumed long session must not
		// rebuild a rewind list beyond the per-session limit.
		for (const checkpoint of capCheckpoints(storedCheckpoints(ctx))) checkpoints.set(checkpoint.entryId, checkpoint);
		if (event.reason === "fork") {
			const latestUser = findLastUserMessage(ctx);
			if (latestUser && !checkpoints.has(latestUser.entryId)) {
				const snap = await shadow.snapshot();
				if (snap) {
					const checkpoint: Checkpoint = {
						entryId: latestUser.entryId,
						ref: snap.ref,
						prompt: latestUser.prompt,
						createdAt: snap.createdAt,
					};
					checkpoints.set(checkpoint.entryId, checkpoint);
					nycode.appendEntry(CUSTOM_TYPE, checkpoint);
				}
			}
		}
	});

	// Only a real quit eagerly removes an ephemeral (--no-session) shadow repo;
	// new/resume/reload keep the process alive, and fork fetches refs from it at session_start.
	nycode.on("session_shutdown", (event) => {
		if (event.reason === "quit" && getRewindFilesHandler() === rewindFiles) {
			setRewindFilesHandler(undefined);
		}
		if (shadow.ephemeral && shadow.shadowDir && event.reason === "quit")
			fs.rmSync(shadow.shadowDir, { recursive: true, force: true });
	});

	// A new agent loop starts a run: the next turn_start snapshots the pre-run tree.
	// agent_start, not before_agent_start: before_agent_start does not fire for a queued
	// follow-up message delivered through agent.continue, so gating on it would leave that
	// follow-up's user message with no checkpoint. agent_start re-fires per agent.continue
	// (a retry, a compaction, or a follow-up), and the extra snapshot a retry produces is
	// discarded at turn_end, since that user message already has its checkpoint.
	nycode.on("agent_start", () => {
		runNeedsSnapshot = true;
	});

	// Snapshot code state before the LLM acts, once per run. The user message that
	// started the turn is not persisted yet at turn_start (it lands on message_end), so
	// the checkpoint is only keyed and saved at turn_end. The snapshot is awaited here so
	// it captures the shadow.touched files before the model's first edit; turn_end reads the
	// resolved value.
	// Only a prompt fires before_agent_start. A provider retry, an overflow recovery and a
	// queued follow-up all re-enter through agent.continue(), with agent_start alone.
	nycode.on("before_agent_start", () => {
		promptedRun = true;
	});

	/** The checkpoint a continued run is still working under: it re-entered with no new user
	 * message, so its prompt already has one. A snapshot taken there stages every tracked
	 * file at its MID-run content into the index the recorded checkpoint is later extended
	 * from (a baseline captured afterwards moved the checkpoint onto that content), and a
	 * file first edited in that turn had its baseline folded into the discarded ref. */
	function continuedCheckpoint(ctx: ExtensionContext): Checkpoint | undefined {
		// A queued follow-up is a new user message and needs its own snapshot. Optional: the
		// supported Nycode range reaches runtimes that may not have the method.
		if (ctx.hasPendingMessages?.()) return undefined;
		const target = findLastUserMessage(ctx);
		return target ? checkpoints.get(target.entryId) : undefined;
	}

	nycode.on("turn_start", async (_event, ctx) => {
		turnSnapshotted = false;
		if (!runNeedsSnapshot) return;
		runNeedsSnapshot = false;
		const prompted = promptedRun;
		promptedRun = false;
		// Claude: "Set to 1 to disable file checkpointing. The /rewind command will not be
		// able to restore code changes." No snapshot means turn_end's `if (!snap) return`
		// always fires, so no checkpoint is ever recorded.
		if (!checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI)) return;
		const continued = prompted ? undefined : continuedCheckpoint(ctx);
		if (continued) {
			shadow.runRef = continued.ref;
			return;
		}
		turnSnapshotted = true;
		pending = await shadow.snapshot();
	});

	// Steering/follow-up user messages arrive mid-run without re-firing agent_start; snapshot before the model acts.
	nycode.on("message_start", async (event, ctx) => {
		if (event.message.role !== "user") return;
		if (turnSnapshotted || pending) return;
		if (!checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI)) return;
		turnSnapshotted = true;
		pending = await shadow.snapshot();
	});

	// A checkpoint covers the files the session edited, so the tracked set grows as the
	// model works. The baseline is taken here, before the tool writes, because once the
	// tool has run the pre-edit content is gone.
	nycode.on("tool_call", async (event, ctx) => {
		if (event.toolName === "bash") {
			if (shellChangesEnabled() && checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI))
				await shell.before(event.toolCallId, ctx.cwd);
			return;
		}
		const targets = event.toolName === "apply_patch" ? patchTargets(event.input) : editTargets(event);
		if (targets.length === 0 || !checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI)) return;
		for (const target of targets) await trackTarget(target, ctx); // NOSONAR typescript:S9382 - git index lock forbids parallel index writes
	});

	/** The file an edit or write call names. */
	function editTargets(event: { toolName: string; input?: unknown }): string[] {
		const target = EDIT_TOOLS.has(event.toolName) ? fileToolTarget(event) : undefined;
		return target === undefined ? [] : [target];
	}

	/**
	 * Every path an apply_patch call adds, updates, deletes or moves to. An unparsable patch yields none: the tool
	 * rejects it before writing anything.
	 */
	function patchTargets(input: unknown): string[] {
		if (
			typeof input !== "object" ||
			input === null ||
			!("patchText" in input) ||
			typeof input.patchText !== "string"
		) {
			return [];
		}
		try {
			return parsePatch(input.patchText).flatMap((op) =>
				op.kind === "update" && op.moveTo ? [op.path, op.moveTo] : [op.path],
			);
		} catch {
			return [];
		}
	}

	/** Join one file to the tracked set and take its pre-edit baseline. */
	async function trackTarget(target: string, ctx: ExtensionContext): Promise<void> {
		const rawAbsPath = path.resolve(ctx.cwd, target);
		const file = shadow.throughSymlinks(rawAbsPath);
		const rel = shadow.workTreePath(file);
		if (shadow.workTree && rel !== undefined) {
			const unsafeReason = isUnsafeCheckpointTarget(shadow.workTree, rel, rawAbsPath);
			if (unsafeReason) {
				ctx.ui.notify(`Arquivo ignorado no checkpoint/rewind por ser ${unsafeReason}: ${rel}`, "warning");
				return;
			}
		}
		if (shadow.touched.has(file)) return;
		shadow.touched.add(file);
		await shadow.captureBaseline(file, rawAbsPath, ctx);
	}

	// A bash call's fingerprint is compared here, once the command has run.
	nycode.on("tool_result", async (event, ctx) => {
		if (event.toolName === "bash") await shell.after(event.toolCallId, ctx.cwd);
	});

	nycode.on("turn_end", async (_event, ctx) => {
		const snap = pending;
		pending = undefined;
		const target = snap || shell.hasCreated() ? findLastUserMessage(ctx) : undefined;
		const recorded = target ? checkpoints.get(target.entryId) : undefined;
		if (recorded && shell.hasCreated()) {
			// Files bash created after the checkpoint was recorded: append the entry again, the later one wins on load.
			const taken = shell.takeCreated();
			const updated: Checkpoint = {
				...recorded,
				shellCreated: [...new Set([...(recorded.shellCreated ?? []), ...Object.keys(taken)])],
				shellStamps: { ...recorded.shellStamps, ...taken },
			};
			checkpoints.set(updated.entryId, updated);
			nycode.appendEntry(CUSTOM_TYPE, updated);
		}
		if (!snap || !target) return;
		if (recorded) {
			// A retry or follow-up re-ran agent_start and took a fresh snapshot, but this user
			// message already has its checkpoint. Discard the new one and keep folding later
			// baselines into the checkpoint that is actually recorded.
			shadow.runRef = recorded.ref;
			return;
		}

		const checkpoint: Checkpoint = {
			entryId: target.entryId,
			ref: snap.ref,
			prompt: target.prompt,
			createdAt: snap.createdAt,
		};
		if (shell.hasCreated()) {
			const taken = shell.takeCreated();
			checkpoint.shellCreated = Object.keys(taken);
			checkpoint.shellStamps = taken;
		}
		checkpoints.set(checkpoint.entryId, checkpoint);
		// A new checkpoint makes the saved /redo state stale.
		await redo.discard();
		// Bound the rewind list the way Claude does, dropping the oldest first.
		for (const stale of [...checkpoints.keys()].slice(
			0,
			Math.max(0, checkpoints.size - MAX_CHECKPOINTS_PER_SESSION),
		)) {
			checkpoints.delete(stale);
		}
		nycode.appendEntry(CUSTOM_TYPE, checkpoint);
	});

	// The run ended: snapshot again, so the files changed before the next run's start are the user's own edits.
	nycode.on("agent_end", async (_event, ctx) => {
		if (!checkpointingEnabled(ctx.cwd, sessionTrusted, ctx.hasUI)) return;
		const target = findLastUserMessage(ctx);
		const recorded = target ? checkpoints.get(target.entryId) : undefined;
		if (!recorded?.ref) return;
		const runRef = shadow.runRef; // snapshot() publishes a run ref; the next run takes its own
		const end = await shadow.snapshot();
		shadow.runRef = runRef;
		if (!end) return;
		const updated: Checkpoint = { ...recorded, endRef: end.ref };
		checkpoints.set(updated.entryId, updated);
		nycode.appendEntry(CUSTOM_TYPE, updated);
	});

	nycode.registerCommand("rewind", {
		description: "Voltar o código e/ou a conversa a um ponto anterior",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			const ordered = [...checkpoints.values()].reverse();
			if (ordered.length === 0) {
				ctx.ui.notify("Nenhum checkpoint registrado ainda", "info");
				return;
			}
			const labels = ordered.map((checkpoint, index) => checkpointLabel(checkpoint, index));
			const choice = await ctx.ui.select("Voltar para:", labels);
			if (!choice) return;
			const checkpoint = ordered[labels.indexOf(choice)];
			if (checkpoint) await runRestoreMode(ctx, checkpoint);
		},
	});

	nycode.registerCommand("redo", {
		description: "Desfazer o último /rewind (um nível)",
		handler: (_args, ctx) => redo.apply(ctx, withRewinding),
	});

	// /tree (Esc Esc with doubleEscapeAction 'tree') is the unified rewind. A checkpoint is keyed
	// by the user message entry that started its run, which is exactly what /tree selects when
	// rewinding to a prompt; any other target (an assistant reply, a tool result) has no snapshot
	// of its own state, so only an exact match asks. Declining or cancelling keeps the code and
	// never blocks the navigation.
	nycode.on("session_before_tree", async (event, ctx) => {
		// A retract is Esc dropping an unanswered prompt: the run edited nothing, so there are no files to ask about.
		if (rewinding || event.preparation.reason === "retract" || !ctx.hasUI) return;
		const checkpoint = checkpoints.get(event.preparation.targetId);
		if (!checkpoint?.ref) return;
		const choice = await ctx.ui.select(
			"Restaurar os arquivos para este ponto? As mudanças feitas depois dele se perdem.",
			[YES_RESTORE_CODE, NO_RESTORE_CODE],
		);
		if (choice !== YES_RESTORE_CODE) return;
		try {
			const res = await restoreCode(ctx, checkpoint);
			if (res.ok && res.changed) ctx.ui.notify("Código restaurado para este ponto", "info");
		} catch (error) {
			ctx.ui.notify(`Não foi possível restaurar o código: ${errorMessage(error)}`, "warning");
		}
	});

	nycode.on("session_before_fork", async (event, ctx) => {
		const checkpoint = checkpoints.get(event.entryId);
		if (!checkpoint?.ref || !ctx.hasUI) return;

		const choice = await ctx.ui.select(
			"Restaurar os arquivos para este ponto? As mudanças feitas depois dele se perdem.",
			[YES_RESTORE_CODE, NO_RESTORE_CODE],
		);
		if (choice !== YES_RESTORE_CODE) return;
		try {
			const res = await restoreCode(ctx, checkpoint);
			if (res.ok && res.changed) ctx.ui.notify("Código restaurado para este ponto", "info");
		} catch (error) {
			ctx.ui.notify(`Não foi possível restaurar o código: ${errorMessage(error)}`, "warning");
		}
	});
}
