/** Checkpoint state, shadow-repo path helpers and rewind text for the git-checkpoint extension. */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { prepareCompactionUpTo } from "../../core/compaction/compaction.ts";
import type { CompactOptions, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import { type CompactUpToHandler, getCompactUpToHandler } from "../_shared/seams/rewind-files.ts";
import { readManagedSettings } from "../_shared/settings/managed-settings.ts";
import { claudeSettingsSources, readSettingsChain, readUserSetting } from "../_shared/settings/settings-chain.ts";
import { contentText, errorMessage } from "../_shared/util/values.ts";

export const CUSTOM_TYPE = "git-checkpoint";
/** Sidecar inside the bare shadow repo recording the work tree it snapshots. */
const WORK_TREE_FILE = "nycode-work-tree";
/** Nycode's tools that change a file. `read` is deliberately absent: checkpoint scope is
 * the set of files the session edited, and that set is what bounds the snapshot. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(["edit", "write"]);
/** A run's checkpoint commit is published under a ref rather than recorded as a raw
 * sha, so a file first edited in a later turn of the same run can still fold its
 * pre-edit baseline into that run's checkpoint by moving the ref. */
export const CHECKPOINT_REF_PREFIX = "refs/nycode/checkpoints";
const PROMPT_SNIPPET_LENGTH = 60;

/** The value the restore logic branches on; the label shown to the user is separate. */
export type RewindChoice = "code-and-conversation" | "conversation" | "code" | "summary" | "summarize_to_here";
type RestoreMode = RewindChoice;
/** What each mode does (runRestoreMode): navigateTree moves the session leaf, so later messages
 * stay in the session tree on another branch; code restore checks the snapshot out over the
 * edited files only (files created later are left in place); summarize_to_here compacts only
 * entries before the checkpoint while keeping recent messages and code untouched. */
export const RESTORE_CHOICES: ReadonlyArray<{ label: string; mode: RestoreMode }> = [
	{
		label: "Código e conversa · restaura os arquivos editados e volta a conversa a este ponto",
		mode: "code-and-conversation",
	},
	{ label: "Só a conversa · os arquivos ficam como estão", mode: "conversation" },
	{ label: "Só o código · a conversa fica como está", mode: "code" },
	{
		label: "Resumir daqui em diante · os arquivos ficam como estão; o que veio depois vira um resumo",
		mode: "summary",
	},
	{
		label: "Resumir até aqui · comprime o contexto anterior; mantém mensagens recentes e código",
		mode: "summarize_to_here",
	},
];
const RESTORED_TEXT: Record<RestoreMode, string> = {
	"code-and-conversation": "código e conversa",
	conversation: "só a conversa",
	code: "só o código",
	summary: "resumido",
	summarize_to_here: "contexto anterior resumido",
};
export const YES_RESTORE_CODE = "Sim, restaurar os arquivos";
export const NO_RESTORE_CODE = "Não, manter os arquivos como estão";
/** Answers of the question about files edited by hand between two runs. */
export const KEEP_MANUAL_EDITS = "Manter as edições manuais";
export const DISCARD_MANUAL_EDITS = "Restaurar também esses arquivos";
/** Answers of the dialogs that delete files (created by bash, or recreated by /rewind). */
export const YES_REMOVE_FILES = "Sim, remover os arquivos";
export const NO_KEEP_FILES = "Não, manter os arquivos";

export interface Checkpoint {
	entryId: string;
	ref: string;
	prompt: string;
	createdAt: string;
	/** The snapshot taken when the run ended (agent_end), set once it ends; `ref` is the one taken before it. */
	endRef?: string;
	/** Work-tree-relative files a bash command created during this run (experimental.checkpointShellChanges). */
	shellCreated?: string[];
	/** `fileStamp` of each shellCreated file right after the command that made it: removal needs it unchanged. */
	shellStamps?: Record<string, string>;
}

/** Claude deletes checkpoints after 30 days (cleanupPeriodDays). Shadow repos hold a
 * snapshot per edited file, so unbounded retention grows under $HOME for the life of
 * the machine. */
export const CHECKPOINT_RETENTION_DAYS = 30;

/** The message of a commit that records a file's content before its first edit. */
export const BASELINE_MESSAGE = "baseline";

/** Marks a commit header in ADDED_FILES_LOG output. Repo-relative paths from `--name-only`
 * never start with `/`, so a leading `/\x01` without a separator newline cannot collide with a filename. */
const COMMIT_MARK = "/\x01";
const COMMIT_HEADER = /^\/\x01([0-9a-f]{40,64}) (.*)$/;

/** `git log` arguments listing, oldest first, the files each commit added: with -z the
 * names arrive raw and NUL-terminated rather than C-quoted ("caf\303\251.md"), which no
 * checkout could name. */
export const ADDED_FILES_LOG = [
	"log",
	"-z",
	"--reverse",
	"--diff-filter=A",
	"--name-only",
	`--format=${COMMIT_MARK}%H %s`,
];

/** For each file ADDED_FILES_LOG lists, the first commit that added it, skipping files the
 * checkpoint already holds. */
export function firstAdditions(
	log: string,
	skip: ReadonlySet<string>,
): Map<string, { sha: string; baseline: boolean }> {
	const first = new Map<string, { sha: string; baseline: boolean }>();
	let commit: { sha: string; baseline: boolean } | undefined;
	let expectFirstFile = false;
	for (const raw of log.split("\0")) {
		if (raw === "") continue;
		// git separates a commit's header from its first filename with a leading newline;
		// a header itself never starts with one.
		if (!raw.startsWith("\n")) {
			const header = COMMIT_HEADER.exec(raw);
			if (header && header[1] !== undefined) {
				commit = { sha: header[1], baseline: header[2] === BASELINE_MESSAGE };
				expectFirstFile = true;
				continue;
			}
		}
		const token = expectFirstFile && raw.startsWith("\n") ? raw.slice(1) : raw;
		expectFirstFile = false;
		if (commit !== undefined && token !== "" && !skip.has(token) && !first.has(token)) {
			first.set(token, commit);
		}
	}
	return first;
}

/** The retention period in effect: Claude keeps checkpoints for 30 days and says to
 * "change the period with cleanupPeriodDays". Read from the user-level files (the user
 * file and the `--settings` flag), which is where a setting about the user's own disk
 * belongs; a non-positive or unreadable value keeps the default rather than sweeping
 * everything away. */
export function checkpointRetentionDays(): number {
	const declared = readUserSetting("cleanupPeriodDays");
	if (typeof declared === "number" && Number.isFinite(declared) && declared > 0) return declared;
	return CHECKPOINT_RETENTION_DAYS;
}

/** Claude keeps the 100 most recent checkpoints per session. Older ones drop off the
 * rewind list; their commits stay in the shadow repo until the retention sweep. A checkpoint
 * is one run's start/end pair (`ref` and `endRef`), so the cap counts pairs: 100 runs, 200 snapshots. */
export const MAX_CHECKPOINTS_PER_SESSION = 100;

/** The newest entries, up to the per-session cap, oldest first. */
export function capCheckpoints<T>(all: T[]): T[] {
	return all.length <= MAX_CHECKPOINTS_PER_SESSION ? all : all.slice(all.length - MAX_CHECKPOINTS_PER_SESSION);
}

/** Remove shadow repos untouched for longer than the retention window. The live
 * session's repo is always kept, whatever its age: a long session's directory mtime
 * can predate the window. Failures are ignored; this is housekeeping, not a gate. */
export function pruneCheckpointRepos(root: string, retentionDays: number, keepDir?: string): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch {
		return;
	}
	const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const dir = path.join(root, entry.name);
		if (keepDir && path.resolve(dir) === path.resolve(keepDir)) continue;
		try {
			const st = fs.lstatSync(dir);
			if (!st.isDirectory() || st.mtimeMs >= cutoff) continue;
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// a repo we cannot stat or remove stays; housekeeping must not break startup
		}
	}
}

export function sessionSlug(sessionFile: string | undefined): string {
	if (!sessionFile) return `ephemeral-${process.pid}`;
	const slug = path.basename(sessionFile).replace(/[^\w.-]+/g, "_");
	return slug === "" || slug === "." || slug === ".." ? `ephemeral-${process.pid}` : slug;
}

/** Whether a `path.relative(...)` result points outside its base directory (without rejecting valid names like `..env`). */
export function isOutsideBase(rel: string): boolean {
	return rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../") || path.isAbsolute(rel);
}

/** Whether `rel` is a safe, strictly relative POSIX path confined inside a work tree. */
export function isSafeWorkTreeRelPath(rel: string): boolean {
	if (rel === "" || rel.includes("\0") || rel.includes("\\") || rel.startsWith("/") || path.isAbsolute(rel)) {
		return false;
	}
	for (const segment of rel.split("/")) {
		if (segment === "" || segment === "." || segment === "..") return false;
	}
	return true;
}

/** A stable per-directory key, so a session resumed elsewhere gets its own shadow. */
export function cwdSlug(cwd: string): string {
	const resolved = path.resolve(cwd);
	const hash = createHash("sha256").update(resolved).digest("hex").slice(0, 8);
	return `${path.basename(resolved).replace(/[^\w.-]+/g, "_")}-${hash}`;
}

/** The work tree a shadow repo was created against, or undefined for a repo that
 * predates the sidecar or does not exist yet. */
export function recordedWorkTree(shadowDir: string): string | undefined {
	try {
		return fs.readFileSync(path.join(shadowDir, WORK_TREE_FILE), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

export function rememberWorkTree(shadowDir: string, cwd: string): void {
	try {
		fs.writeFileSync(path.join(shadowDir, WORK_TREE_FILE), `${cwd}\n`);
	} catch {
		// best effort: without the marker the next resume simply cannot detect a move
	}
}

function promptSnippet(content: unknown): string {
	const text = contentText(content, " ").replace(/\s+/g, " ").trim();
	if (text.length <= PROMPT_SNIPPET_LENGTH) return text;
	return `${text.slice(0, PROMPT_SNIPPET_LENGTH)}…`;
}

export function findLastUserMessage(ctx: ExtensionContext): { entryId: string; prompt: string } | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry?.type === "message" && entry.message.role === "user") {
			return { entryId: entry.id, prompt: promptSnippet(entry.message.content) };
		}
	}
	return undefined;
}

/** A stored ref is empty (no code snapshot), a commit id, or one of this extension's checkpoint refs. */
const STORED_REF = new RegExp(`^(?:[0-9a-f]{40}(?:[0-9a-f]{24})?|${CHECKPOINT_REF_PREFIX}/[a-z0-9-]+)$`);
const isStoredRef = (ref: unknown): ref is string => typeof ref === "string" && (ref === "" || STORED_REF.test(ref));

function parseStoredCheckpoint(raw: unknown): Checkpoint | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const { entryId, ref, endRef, prompt, createdAt, shellCreated, shellStamps } = record;
	if (typeof entryId !== "string" || entryId === "" || !isStoredRef(ref)) return undefined;
	if (endRef !== undefined && !isStoredRef(endRef)) return undefined;
	const parsed: Checkpoint = {
		entryId,
		ref,
		prompt: typeof prompt === "string" ? prompt : "",
		createdAt: typeof createdAt === "string" ? createdAt : "",
	};
	if (endRef !== undefined && endRef !== "") parsed.endRef = endRef;
	if (Array.isArray(shellCreated)) {
		const safeCreated = shellCreated.filter(
			(item): item is string => typeof item === "string" && isSafeWorkTreeRelPath(item),
		);
		if (safeCreated.length > 0) parsed.shellCreated = safeCreated;
	}
	if (typeof shellStamps === "object" && shellStamps !== null && !Array.isArray(shellStamps)) {
		const safeEntries: Array<[string, string]> = [];
		for (const [key, value] of Object.entries(shellStamps)) {
			if (isSafeWorkTreeRelPath(key) && typeof value === "string") safeEntries.push([key, value]);
		}
		if (safeEntries.length > 0) parsed.shellStamps = Object.fromEntries(safeEntries);
	}
	return parsed;
}

/** The checkpoints recorded in the session, in entry order. A session file is untrusted input: a checkpoint whose
 * `ref` or `endRef` is not a commit id or checkpoint ref is dropped, and unsafe `shellCreated`/`shellStamps` paths
 * are stripped so they can never reach git or disk deletion outside the work tree. */
export function storedCheckpoints(ctx: {
	sessionManager: Pick<ExtensionContext["sessionManager"], "getEntries">;
}): Checkpoint[] {
	// A run's checkpoint is appended again when its end snapshot or shell changes arrive: the later entry wins, so
	// the cap counts runs (pairs), not entries.
	const stored = new Map<string, Checkpoint>();
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== CUSTOM_TYPE) continue;
		const checkpoint = parseStoredCheckpoint(entry.data);
		if (checkpoint) stored.set(checkpoint.entryId, checkpoint);
	}
	return [...stored.values()];
}

/** `HH:MM · agora|há N min|há N h|há N d`, local 24h clock; `now` is injectable for tests. */
export function checkpointWhen(createdAt: string, now = Date.now()): string {
	const at = new Date(createdAt);
	if (Number.isNaN(at.getTime())) return "--:--";
	const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
	const minutes = Math.max(0, Math.floor((now - at.getTime()) / 60_000));
	if (minutes < 1) return `${clock} · agora`;
	if (minutes < 60) return `${clock} · há ${minutes} min`;
	if (minutes < 1440) return `${clock} · há ${Math.floor(minutes / 60)} h`;
	return `${clock} · há ${Math.floor(minutes / 1440)} d`;
}

export function checkpointLabel(checkpoint: Checkpoint, index: number): string {
	const marker = checkpoint.ref ? "" : " [sem snapshot de código]";
	return `${index + 1}. ${checkpointWhen(checkpoint.createdAt)}  ${checkpoint.prompt || "(prompt vazio)"}${marker}`;
}

export function rewindResult(prompt: string, mode: RestoreMode, promptInEditor: boolean): string {
	if (mode === "summarize_to_here") {
		return `✓ Resumiu até “${prompt || "(prompt vazio)"}” · ${RESTORED_TEXT[mode]}`;
	}
	const tail = promptInEditor && mode !== "code" ? " · o prompt está no campo" : "";
	return `✓ Voltou para “${prompt || "(prompt vazio)"}” · ${RESTORED_TEXT[mode]}${tail}`;
}

type CompactUpToOptions = CompactOptions & { firstKeptEntryId?: string };

type ExtensionCommandContextWithCompactUpTo = ExtensionCommandContext & {
	compactUpTo?: CompactUpToHandler;
};

/**
 * Summarize entries strictly before `checkpoint.entryId`, preserving recent messages and code.
 * Uses `ctx.compactUpTo`, the registered `compactUpToHandler` seam, or `ctx.compact` fallback.
 */
export async function summarizeUpToCheckpoint(
	ctx: ExtensionCommandContext,
	checkpoint: Checkpoint,
): Promise<{ ok: boolean; cancelled: boolean }> {
	let customInstructions: string | undefined;
	if (typeof ctx.ui.input === "function") {
		const raw = await ctx.ui.input("Instruções opcionais para o resumo (Enter para pular):", "");
		if (raw === undefined) return { ok: false, cancelled: true };
		customInstructions = raw.trim() || undefined;
	}

	const branch = ctx.sessionManager.getBranch();
	if (branch.length > 0 && !prepareCompactionUpTo(branch, checkpoint.entryId)) {
		ctx.ui.notify("Nada antes deste ponto para resumir", "info");
		return { ok: false, cancelled: false };
	}

	const ctxWithCompactUpTo = ctx as ExtensionCommandContextWithCompactUpTo;
	const directHandler = ctxWithCompactUpTo.compactUpTo ?? getCompactUpToHandler();
	try {
		if (directHandler) {
			await directHandler(checkpoint.entryId, customInstructions);
			return { ok: true, cancelled: false };
		}
		if (typeof ctx.compact === "function") {
			await new Promise<void>((resolve, reject) => {
				const options: CompactUpToOptions = {
					...(customInstructions !== undefined ? { customInstructions } : {}),
					firstKeptEntryId: checkpoint.entryId,
					onComplete: () => resolve(),
					onError: (error) => reject(error),
				};
				ctx.compact(options);
			});
			return { ok: true, cancelled: false };
		}
		ctx.ui.notify("Não foi possível resumir até este ponto: compactação indisponível", "error");
		return { ok: false, cancelled: false };
	} catch (error) {
		ctx.ui.notify(`Não foi possível resumir até este ponto: ${errorMessage(error)}`, "error");
		return { ok: false, cancelled: false };
	}
}

export async function restoreConversation(
	ctx: ExtensionCommandContext,
	entryId: string,
	summarize = false,
): Promise<{ promptInEditor: boolean } | undefined> {
	try {
		// navigateTree's published type omits editorText, but it is present at runtime (docs/extensions.md)
		const result = (await ctx.navigateTree(entryId, { summarize })) as { cancelled: boolean; editorText?: string };
		if (result.cancelled) return undefined;
		if (typeof result.editorText === "string") ctx.ui.setEditorText(result.editorText);
		return { promptInEditor: typeof result.editorText === "string" && result.editorText !== "" };
	} catch (error) {
		const message = errorMessage(error);
		ctx.ui.notify(`Não foi possível restaurar a conversa: ${message}`, "error");
		return undefined;
	}
}

/**
 * Determine whether file checkpointing is enabled under precedence:
 * 1. Explicit disable env vars (`CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING=1` or `NYCODE_DISABLE_FILE_CHECKPOINTING=1`)
 * 2. Managed settings (`managed-settings.json` / `managed-settings.d`)
 * 3. Settings chain (user -> project/local when trusted -> `--settings` flag)
 * 4. In-memory fallback settings.
 * Without any declaration the default is `true` with a UI. In a session without UI (print/json/rpc
 * `-p`), where /rewind cannot be used, checkpointing stays off unless explicitly opted in: a declared
 * `fileCheckpointingEnabled: true` in any layer above, or `NYCODE_ENABLE_SDK_FILE_CHECKPOINTING=1`.
 */
export function isFileCheckpointingEnabled(
	cwd: string,
	home: string = os.homedir(),
	trusted = false,
	fallbackSettings?: Record<string, unknown>,
	env: NodeJS.ProcessEnv = process.env,
	hasUI = true,
): boolean {
	if (env.CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING === "1" || env.NYCODE_DISABLE_FILE_CHECKPOINTING === "1") {
		return false;
	}
	const managed = readManagedSettings();
	if (typeof managed.fileCheckpointingEnabled === "boolean") {
		return managed.fileCheckpointingEnabled;
	}
	const sources = claudeSettingsSources(cwd, home, trusted);
	const files: string[] = [];
	let insertedProjectNycode = false;
	for (const source of sources) {
		if (trusted && !insertedProjectNycode && source.scope === "flag") {
			files.push(path.join(cwd, CONFIG_DIR_NAME, "settings.json"));
			insertedProjectNycode = true;
		}
		files.push(source.file);
	}
	if (trusted && !insertedProjectNycode) {
		files.push(path.join(cwd, CONFIG_DIR_NAME, "settings.json"));
	}

	let declared: boolean | undefined;
	for (const settings of readSettingsChain(files)) {
		if (typeof settings.fileCheckpointingEnabled === "boolean") {
			declared = settings.fileCheckpointingEnabled;
		}
	}
	if (declared !== undefined) return declared;
	if (typeof fallbackSettings?.fileCheckpointingEnabled === "boolean") {
		return fallbackSettings.fileCheckpointingEnabled;
	}
	if (!hasUI && env.NYCODE_ENABLE_SDK_FILE_CHECKPOINTING !== "1") return false;
	return true;
}

/**
 * Check whether a work-tree-relative path (or the raw absolute path targeted by an edit tool)
 * traverses a symlink inside `workTree` or resolves to a hard-linked file (`nlink > 1`).
 * Returns `"symlink"` or `"hard link"` when unsafe, or `undefined` when safe.
 */
export function isUnsafeCheckpointTarget(
	workTree: string,
	rel: string,
	rawAbsPath?: string,
): "symlink" | "hard link" | "caminho fora da árvore de trabalho" | undefined {
	if (!isSafeWorkTreeRelPath(rel)) return "caminho fora da árvore de trabalho";
	const resolvedWorkTree = path.resolve(workTree);
	const resolvedTarget = path.resolve(resolvedWorkTree, rel);
	const confined = path.relative(resolvedWorkTree, resolvedTarget);
	if (confined === "" || isOutsideBase(confined)) return "caminho fora da árvore de trabalho";

	if (rawAbsPath) {
		try {
			const rawStat = fs.lstatSync(rawAbsPath);
			if (rawStat.isSymbolicLink()) return "symlink";
			if (rawStat.isFile() && rawStat.nlink > 1) return "hard link";
		} catch {
			// File may not exist yet (e.g. write creating a new file).
		}
	}

	const segments = rel.split("/");
	let current = workTree;
	for (const [i, segment] of segments.entries()) {
		current = path.join(current, segment);
		try {
			const st = fs.lstatSync(current);
			if (st.isSymbolicLink()) return "symlink";
			if (i === segments.length - 1 && st.isFile() && st.nlink > 1) return "hard link";
		} catch {
			break;
		}
	}
	return undefined;
}

/** Parse `git diff --numstat` stdout into file list and insertion/deletion totals. */
export function parseNumstatSummary(stdout: string): {
	files: string[];
	insertions: number;
	deletions: number;
} {
	const files: string[] = [];
	let insertions = 0;
	let deletions = 0;
	for (const line of stdout.split("\n")) {
		const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
		const added = match?.[1];
		const deleted = match?.[2];
		const file = match?.[3];
		if (added === undefined || deleted === undefined || file === undefined) continue;
		files.push(file);
		if (added !== "-") insertions += Number(added) || 0;
		if (deleted !== "-") deletions += Number(deleted) || 0;
	}
	return { files, insertions, deletions };
}

/** Partition `files` into safe work-tree paths vs symlink/hard-link paths, notifying for each skipped path. */
export function partitionSafeCheckpointFiles(
	workTree: string | undefined,
	files: readonly string[],
	notify?: (message: string, level: "warning") => void,
): { safeFiles: string[]; skippedAny: boolean } {
	if (!workTree) return { safeFiles: [...files], skippedAny: false };
	const safeFiles: string[] = [];
	let skippedAny = false;
	for (const rel of files) {
		const reason = isUnsafeCheckpointTarget(workTree, rel);
		if (reason) {
			skippedAny = true;
			notify?.(`Arquivo ignorado no checkpoint/rewind por ser ${reason}: ${rel}`, "warning");
		} else {
			safeFiles.push(rel);
		}
	}
	return { safeFiles, skippedAny };
}

/** Stat stamp of a file (`absent`, or kind:mode:size:mtime): equal stamps mean nobody touched it in between. */
export function fileStamp(file: string): string {
	try {
		const st = fs.lstatSync(file);
		const kind = st.isFile() ? "f" : st.isSymbolicLink() ? "l" : "o";
		return `${kind}:${(st.mode & 0o111) !== 0 ? "100755" : "100644"}:${st.size}:${st.mtimeMs}`;
	} catch {
		return "absent";
	}
}

/**
 * Why a file a checkpoint attributed to Nycode must NOT be deleted now, or undefined when it may go: a symlink on its
 * path (the delete would land elsewhere), or content changed since `stamp` (another session or the user edited it).
 */
export function removalBlocker(workTree: string, rel: string, stamp: string | undefined): string | undefined {
	const unsafe = isUnsafeCheckpointTarget(workTree, rel);
	if (unsafe) return unsafe;
	if (stamp === undefined) return "sem registro de criação";
	return fileStamp(path.join(workTree, rel)) === stamp ? undefined : "alterado depois de criado";
}
