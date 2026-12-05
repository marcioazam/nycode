import type { ImageContent, Message, TextContent, Usage } from "@nycode/ai";
import { getCurrentSystemMessage } from "@nycode/ai";
import { existsSync, statSync } from "fs";
import { APP_NAME } from "../../config.ts";
import { resolvePath } from "../../fs/paths.ts";
import { type FinderTarget, installCwdFinders } from "../cwd-switch/finders.ts";
import type { PrRef } from "../worktree/pr-ref.ts";
import { DEFAULT_EVICT_COLD_MIN_BYTES } from "./entries/cold-payloads.ts";
import * as build from "./entries/entry-builders.ts";
import { type NewEntryBase, sessionHeader } from "./entries/entry-builders.ts";
import { assertValidSessionId, createSessionId, generateId } from "./entries/entry-ids.ts";
import {
	migrateToCurrentVersion,
	retainIdentifiedEntries,
	validateSessionHeaderVersion,
} from "./entries/entry-parsing.ts";
import {
	findSessionHeader,
	hasConversation,
	latestPrRef,
	latestSessionName,
	latestSessionNameSource,
} from "./entries/entry-queries.ts";
import type {
	ContextEditEntry,
	FileEntry,
	LoadedSessionFile,
	NewSessionOptions,
	SessionContext,
	SessionEntry,
	SessionHeader,
	SessionInfo,
	SessionManagerInit,
	SessionNameSource,
	SessionOpenFromStoreOptions,
	SessionOpenOptions,
	SessionProjection,
	SessionTreeNode,
	UsageEntry,
} from "./entries/entry-types.ts";
import { sanitizeSessionTitle } from "./entries/session-title.ts";
import { loadEntriesFromFileWithLocations } from "./file/entry-file.ts";
import { PayloadCache } from "./file/payload-cache.ts";
import { getDefaultSessionDirPath, resolveCustomSessionDir, sessionFilePath } from "./file/session-dirs.ts";
import { SessionFileSync } from "./file/session-file-sync.ts";
import {
	findRecentSessionFile,
	loadStoreSession,
	resolveSessionOpen,
	writeForkedSession,
} from "./file/session-open.ts";
import {
	findSessionFileById,
	findSessionInfosByPr,
	listAllSessionInfos,
	listSessionInfos,
	type SessionListProgress,
} from "./listing/session-listing.ts";
import type { BashExecutionMessage, CustomMessage } from "./messages.ts";
import type { TranscriptMirrorBatcher } from "./store/mirror-batcher.ts";
import { SessionMirror } from "./store/session-mirror.ts";
import { listSessionSummariesFromStore } from "./store/summary.ts";
import type { SessionKey, SessionStore, SessionSummaryRecord, SessionWritesLostEvent } from "./store/types.ts";
import { buildContextEntries, buildSessionContext, buildSessionProjection } from "./tree/context-projection.ts";
import { buildSessionTree, indexEntries, rebuildPathWithLabels, walkToRoot } from "./tree/entry-tree.ts";

// The session API defined in entries/, file/, listing/ and tree/ keeps this module as its import path (ADR-0039).
export * from "./session-api.ts";

/**
 * Manages conversation sessions as append-only trees stored in JSONL files.
 *
 * Each session entry has an id and parentId forming a tree structure. The "leaf"
 * pointer tracks the current position. Appending creates a child of the current leaf.
 * Branching moves the leaf to an earlier entry, allowing new branches without
 * modifying history.
 *
 * Use buildSessionContext() to get the resolved message list for the LLM, which
 * handles compaction summaries and follows the path from root to current leaf.
 *
 * File I/O, locking, the tree views and listing live in `./file`, `./tree`, `./entries` and `./listing`; this class
 * keeps the in-memory session state and the public surface.
 */
export class SessionManager {
	private sessionId: string = "";
	private sessionFile: string | undefined;
	private sessionDir: string;
	private customSessionDir: string | undefined;
	// `cwd` and `fileEntries` stay `private` (not `#`): core/cwd-switch reads and rewrites them structurally.
	private cwd: string;
	private persist: boolean;
	private fileEntries: FileEntry[] = [];
	private byId: Map<string, SessionEntry> = new Map();
	private fileIndexById: Map<string, number> = new Map();
	private labelsById: Map<string, string> = new Map();
	private labelTimestampsById: Map<string, string> = new Map();
	private leafId: string | null = null;
	readonly #file: SessionFileSync;
	readonly #mirror = new SessionMirror();
	readonly #payloads = new PayloadCache({
		entry: (id) => this.byId.get(id),
		replace: (id, entry) => this._replaceEntry(id, entry),
		locations: () => this.#file.locations,
		file: () => this.sessionFile,
		branch: () => this._getRawBranch(),
	});

	private constructor(init: SessionManagerInit) {
		this.cwd = resolvePath(init.cwd);
		this.customSessionDir = resolveCustomSessionDir(this.cwd, init.customSessionDir);
		this.persist = init.openOptions?.readOnly ? false : init.persist;
		this.sessionDir = this.persist ? (this.customSessionDir ?? getDefaultSessionDirPath(this.cwd)) : "";
		this.#file = new SessionFileSync(this.persist, init.openOptions?.exclusive === true);

		if (init.sessionFile) {
			this._setSessionFile(init.sessionFile, init.preloaded);
		} else if (init.entries?.length) {
			this._loadEntries(init.entries, init.newSessionOptions);
		} else {
			this.newSession(init.newSessionOptions);
		}
	}

	/** Switch to a different session file (used for resume and branching) */
	setSessionFile(sessionFile: string): void {
		this._setSessionFile(sessionFile);
	}

	/** Release this instance's share of the session write lock; the lock file goes when the last sharer releases. */
	releaseWriteLock(): void {
		this.#file.lock.release();
	}

	/** Flush pending OS page-cache writes and release the session write lock. */
	dispose(): void {
		try {
			this.flush();
		} catch {
			// Best-effort flush on dispose
		}
		this.releaseWriteLock();
	}

	/** Synchronize persisted JSONL entries to disk before side-effecting operations. */
	flush(): void {
		if (this.sessionFile) this.#file.flush(this.sessionFile);
	}

	private _setSessionFile(sessionFile: string, preloaded?: LoadedSessionFile): void {
		const nextPath = resolvePath(sessionFile);
		if (this.#file.lock.file !== undefined && this.#file.lock.file !== nextPath) this.releaseWriteLock();
		this.sessionFile = nextPath;
		if (!existsSync(nextPath)) {
			this.newSession();
			this.sessionFile = nextPath; // preserve explicit path from --session flag
			return;
		}
		const loaded = preloaded ?? loadEntriesFromFileWithLocations(nextPath);

		// If file was empty, initialize it with a valid session header. If it was
		// non-empty but did not parse as a nycode session, fail without modifying it.
		if (loaded.entries.length === 0) {
			if (statSync(nextPath).size > 0) {
				throw new Error(`Session file is not a valid ${APP_NAME} session: ${nextPath}`);
			}
			this.#file.acquire(nextPath, this.sessionId);
			this.newSession();
			this.sessionFile = nextPath;
			this._rewriteFile();
			this.#file.flushed = true;
			return;
		}

		// Validate version before taking the lock so unsupported future files fail cleanly without side effects.
		validateSessionHeaderVersion(findSessionHeader(loaded.entries), nextPath);
		this.#file.acquire(nextPath, this.sessionId);
		this.#file.adopt(nextPath, loaded);
		this.#payloads.clear();
		this._loadEntries(loaded.entries);
		this.#file.flushed = true;
	}

	/** The in-memory state tied to one session file: evicted payloads, byte locations, mirror position. */
	private _resetFileState(): void {
		this.#payloads.clear();
		this.#file.reset();
		this.#mirror.switchSession(this.sessionId);
	}

	newSession(options?: NewSessionOptions): string | undefined {
		if (options?.id !== undefined) {
			assertValidSessionId(options.id);
		}
		this.releaseWriteLock();
		this.sessionId = options?.id ?? createSessionId();
		const timestamp = new Date().toISOString();
		this.fileEntries = [
			sessionHeader({
				id: this.sessionId,
				timestamp,
				cwd: this.cwd,
				parentSession: options?.parentSession,
				prRef: options?.prRef,
			}),
		];
		this._buildIndex();
		this.#file.flushed = false;
		this._resetFileState();

		if (this.persist) {
			this.sessionFile = sessionFilePath(this.getSessionDir(), timestamp, this.sessionId);
		}
		return this.sessionFile;
	}

	private _loadEntries(entries: FileEntry[], options?: NewSessionOptions): void {
		const header = findSessionHeader(entries);

		if (header) {
			this.sessionId = header.id;
			const migratedFrom = migrateToCurrentVersion(entries, this.sessionFile);
			// After migration (v1 entries only get their ids there): a line without an id cannot be indexed.
			this.fileEntries = retainIdentifiedEntries(entries);
			if (migratedFrom !== null) {
				this._rewriteFile(migratedFrom);
			}
		} else {
			this.newSession(options);
			this.fileEntries = this.fileEntries.concat(retainIdentifiedEntries(entries));
		}

		this._buildIndex();
	}

	private _buildIndex(): void {
		({
			byId: this.byId,
			fileIndexById: this.fileIndexById,
			labelsById: this.labelsById,
			labelTimestampsById: this.labelTimestampsById,
			leafId: this.leafId,
		} = indexEntries(this.fileEntries));
	}

	private _rewriteFile(backupFromVersion?: number): void {
		if (!this.persist || !this.sessionFile) return;
		this.#file.acquire(this.sessionFile, this.sessionId);
		this.#payloads.rehydrateAll();
		this.#file.rewrite(this.sessionFile, this.fileEntries, this.sessionId, backupFromVersion);
	}

	isPersisted(): boolean {
		return this.persist;
	}

	getCwd(): string {
		return this.cwd;
	}

	/** Directory where /new, /fork and /clone create session files: the custom directory or the cwd's default. */
	getSessionDir(): string {
		return this.sessionDir;
	}

	/** The custom session directory (--session-dir, env or setting), or undefined when using the cwd's default. */
	getCustomSessionDir(): string | undefined {
		return this.customSessionDir;
	}

	/** True when sessions use the cwd's default directory rather than a custom session directory. */
	usesDefaultSessionDir(): boolean {
		return this.customSessionDir === undefined;
	}

	getSessionId(): string {
		return this.sessionId;
	}

	getSessionFile(): string | undefined {
		return this.sessionFile;
	}

	/**
	 * Setup entries alone (model, thinking level, system prompt) stay in memory so opening and closing nycode
	 * without chatting leaves no file behind. The file is created at the first user message (not the first assistant
	 * reply), which keeps the prompt on disk if the first turn never completes (#10000).
	 */
	_persist(entry: SessionEntry): void {
		if (!this.persist || !this.sessionFile) return;
		if (!this.#file.flushed && !hasConversation(this.fileEntries)) return;
		this.#file.write(this.sessionFile, this.fileEntries, entry, this.sessionId);
	}

	/** Attach an asynchronous `TranscriptMirrorBatcher` to mirror appended transcript entries. */
	attachMirrorBatcher(batcher: TranscriptMirrorBatcher, key: SessionKey): void {
		this.#mirror.attach(batcher, key, this.fileEntries);
	}

	/** Flush all buffered and in-flight writes on the attached mirror batcher, if any. */
	async flushMirror(): Promise<void> {
		await this.#mirror.flush();
	}

	/** Subscribe to `session_writes_lost` notifications forwarded from an attached mirror batcher. */
	onWritesLost(listener: (event: SessionWritesLostEvent) => void): () => void {
		return this.#mirror.onWritesLost(listener);
	}

	/** Forward a `session_writes_lost` event to registered session listeners. */
	notifyWritesLost(event: SessionWritesLostEvent): void {
		this.#mirror.notifyWritesLost(event);
	}

	private _appendEntry(entry: SessionEntry): void {
		const previousLeafId = this.leafId;
		const index = this.fileEntries.length;
		this.fileEntries.push(entry);
		this.byId.set(entry.id, entry);
		this.fileIndexById.set(entry.id, index);
		this.leafId = entry.id;
		try {
			this._persist(entry);
		} catch (error) {
			// Keep memory in line with the file: an entry that was not written must not become the
			// parent of later entries, or the file would hold entries pointing to a missing parent.
			this.fileEntries.pop();
			this.byId.delete(entry.id);
			this.fileIndexById.delete(entry.id);
			this.#file.locations.delete(entry.id);
			this.leafId = previousLeafId;
			throw error;
		}
		this.#mirror.enqueuePending(this.fileEntries);
	}

	/** A fresh id and the current leaf as parent: the shared start of every appended entry. */
	private _newEntryBase(parentId: string | null = this.leafId): NewEntryBase {
		return { id: generateId(this.byId), parentId, timestamp: new Date().toISOString() };
	}

	private _append<E extends SessionEntry>(entry: E): E {
		this._appendEntry(entry);
		return entry;
	}

	/**
	 * Append a message as child of current leaf, then advance leaf. Returns entry id. Compaction and branch summaries
	 * are top-level entries, easier to find: append them with appendCompaction() and branchWithSummary().
	 */
	appendMessage(message: Message | CustomMessage | BashExecutionMessage): string {
		return this._append(build.messageEntry(this._newEntryBase(), message)).id;
	}

	/** Append a thinking level change as child of current leaf, then advance leaf. Returns entry id. */
	appendThinkingLevelChange(thinkingLevel: string): string {
		return this._append(build.thinkingLevelEntry(this._newEntryBase(), thinkingLevel)).id;
	}

	/** Append a model change as child of current leaf, then advance leaf. Returns entry id. */
	appendModelChange(provider: string, modelId: string): string {
		return this._append(build.modelChangeEntry(this._newEntryBase(), provider, modelId)).id;
	}

	/** Append model-attributed usage that does not participate in LLM context. Returns the appended entry. */
	appendUsage(kind: string, provider: string, model: string, usage: Usage, note?: string): UsageEntry {
		return this._append(build.usageEntry(this._newEntryBase(), kind, provider, model, usage, note));
	}

	/** Append a compaction summary as child of current leaf, then advance leaf. Returns entry id. */
	appendCompaction<T = unknown>(
		summary: string,
		firstKeptEntryId: string | null,
		tokensBefore: number,
		details?: T,
		fromHook?: boolean,
		usage?: Usage,
	): string {
		const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
		const entry = build.compactionEntry(
			this._newEntryBase(),
			summary,
			firstKeptEntryId,
			tokensBefore,
			{ details, fromHook, usage },
			systemMessage,
		);
		return this._append(entry).id;
	}

	/** Append a custom entry (for extensions) as child of current leaf, then advance leaf. Returns entry id. */
	appendCustomEntry(customType: string, data?: unknown): string {
		return this._append(build.customEntry(this._newEntryBase(), customType, data)).id;
	}

	/** Append a session info entry (e.g., display name). Returns entry id. */
	appendSessionInfo(name: string, options?: { source?: SessionNameSource | undefined }): string {
		return this._append(build.sessionInfoEntry(this._newEntryBase(), sanitizeSessionTitle(name), options?.source)).id;
	}

	/** Append a session info entry linking this session to a PR/MR reference. Returns entry id. */
	appendPrRef(prRef: PrRef): string {
		return this._append(build.prRefEntry(this._newEntryBase(), this.getSessionName(), prRef)).id;
	}

	/** Get the latest PR/MR reference linked to this session, if any. */
	getPrRef(): PrRef | undefined {
		return latestPrRef(this.fileEntries);
	}

	/** Get the current session name from the latest session_info entry, if any. */
	getSessionName(): string | undefined {
		return latestSessionName(this.fileEntries);
	}

	/** Get the origin ("user" | "auto") of the active session name, treating legacy unnamed-source entries as "user". */
	getSessionNameSource(): SessionNameSource | undefined {
		return latestSessionNameSource(this.fileEntries);
	}

	/** Append a custom message entry (for extensions) that participates in LLM context. */
	appendCustomMessageEntry<T = unknown>(
		customType: string,
		content: string | (TextContent | ImageContent)[],
		display: boolean,
		details?: T,
	): string {
		return this._append(build.customMessageEntry(this._newEntryBase(), customType, content, display, details)).id;
	}

	/** Append a branch-local edit to an earlier model-visible entry. */
	appendContextEdit(targetId: string, replacement: ContextEditEntry["replacement"]): string {
		build.assertContextEditReplacement(replacement);
		const target = this.byId.get(targetId);
		if (!target) throw new Error(`Entry ${targetId} not found`);
		if (!this._getRawBranch().some((entry) => entry.id === targetId)) {
			throw new Error(`Entry ${targetId} is not on the active branch`);
		}
		const normalized = build.normalizeContextEdit(target, replacement);
		return this._append(build.contextEditEntry(this._newEntryBase(), targetId, normalized)).id;
	}

	private _getRawEntries(): SessionEntry[] {
		return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
	}

	/** Swap the in-memory entry for `id` in the index and the entry list. */
	private _replaceEntry(id: string, entry: SessionEntry): void {
		const fileIdx = this.fileIndexById.get(id);
		if (fileIdx !== undefined && fileIdx >= 0 && fileIdx < this.fileEntries.length) {
			this.fileEntries[fileIdx] = entry;
		}
		this.byId.set(id, entry);
	}

	/** Root-to-`fromId` (default: leaf) path over the raw index. A cyclic parent chain ends where it closes. */
	private _getRawBranch(fromId?: string): SessionEntry[] {
		return walkToRoot(fromId ?? this.leafId, (id) => this.byId.get(id));
	}

	/**
	 * Evict heavy in-memory payloads for cold entries (strictly before the latest compaction's
	 * `firstKeptEntryId`, or targeted by a `context_edit`) whose persisted JSONL size is `>= minBytes`.
	 * Never rewrites disk JSONL; evicted entries rehydrate on demand from their tracked byte offsets.
	 */
	evictColdPayloads(minBytes = DEFAULT_EVICT_COLD_MIN_BYTES): number {
		return this.persist && this.#file.flushed ? this.#payloads.evict(minBytes) : 0;
	}

	/** Rehydrate a previously evicted entry from its exact persisted byte slice on disk. */
	rehydrateEntry(id: string): SessionEntry | undefined {
		return this.#payloads.rehydrate(id);
	}

	getLeafId(): string | null {
		return this.leafId;
	}

	getLeafEntry(): SessionEntry | undefined {
		return this.leafId ? this.getEntry(this.leafId) : undefined;
	}

	getEntry(id: string): SessionEntry | undefined {
		if (this.#payloads.has(id)) {
			return this.rehydrateEntry(id);
		}
		return this.byId.get(id);
	}

	/** Get all direct children of an entry. */
	getChildren(parentId: string): SessionEntry[] {
		const children: SessionEntry[] = [];
		for (const entry of this.byId.values()) {
			if (entry.parentId === parentId) {
				children.push(this.#payloads.has(entry.id) ? (this.rehydrateEntry(entry.id) ?? entry) : entry);
			}
		}
		return children;
	}

	/** Get the label for an entry, if any. */
	getLabel(id: string): string | undefined {
		return this.labelsById.get(id);
	}

	/**
	 * Set or clear a label on an entry.
	 * Labels are user-defined markers for bookmarking/navigation.
	 * Pass undefined or empty string to clear the label.
	 */
	appendLabelChange(targetId: string, label: string | undefined): string {
		if (!this.byId.has(targetId)) {
			throw new Error(`Entry ${targetId} not found`);
		}
		const entry = this._append(build.labelEntry(this._newEntryBase(), targetId, label));
		if (label) {
			this.labelsById.set(targetId, label);
			this.labelTimestampsById.set(targetId, entry.timestamp);
		} else {
			this.labelsById.delete(targetId);
			this.labelTimestampsById.delete(targetId);
		}
		return entry.id;
	}

	/**
	 * Walk from entry to root, returning all entries in path order.
	 * Includes all entry types (messages, compaction, model changes, etc.).
	 * Use buildSessionContext() to get the resolved messages for the LLM.
	 */
	getBranch(fromId?: string): SessionEntry[] {
		return walkToRoot(fromId ?? this.leafId, (id) => this.getEntry(id));
	}

	/**
	 * Build the active, compaction-aware entry list for context/rendering.
	 * Uses tree traversal from current leaf.
	 */
	buildContextEntries(): SessionEntry[] {
		const entries = buildContextEntries(this._getRawEntries(), this.leafId, this.byId);
		if (this.#payloads.size === 0) return entries;
		this.#payloads.rehydrateActive(entries);
		return entries.map((entry) => this.byId.get(entry.id) ?? entry);
	}

	/**
	 * Build the session context (what gets sent to the LLM).
	 * Uses tree traversal from current leaf.
	 */
	buildSessionProjection(): SessionProjection {
		if (this.#payloads.size > 0) {
			this.#payloads.rehydrateActive(buildContextEntries(this._getRawEntries(), this.leafId, this.byId));
		}
		return buildSessionProjection(this._getRawEntries(), this.leafId, this.byId);
	}

	buildSessionContext(): SessionContext {
		return buildSessionContext(this._getRawEntries(), this.leafId, this.byId);
	}

	/** Get session header. */
	getHeader(): SessionHeader | null {
		return findSessionHeader(this.fileEntries) ?? null;
	}

	/** Number of session entries (excludes header), without copying them like `getEntries()`. */
	getEntryCount(): number {
		return this.byId.size;
	}

	/**
	 * Get all session entries (excludes header). Returns a shallow copy.
	 * The session is append-only: use appendXXX() to add entries, branch() to
	 * change the leaf pointer. Entries cannot be modified or deleted.
	 */
	getEntries(): SessionEntry[] {
		this.#payloads.rehydrateAll();
		return this._getRawEntries();
	}

	/**
	 * Get the session as a tree structure. Returns a shallow defensive copy of all entries.
	 * A well-formed session has exactly one root (first entry with parentId === null).
	 * Orphaned entries (broken parent chain) are also returned as roots.
	 */
	getTree(): SessionTreeNode[] {
		return buildSessionTree(this.getEntries(), this.labelsById, this.labelTimestampsById);
	}

	/**
	 * Start a new branch from an earlier entry.
	 * Moves the leaf pointer to the specified entry. The next appendXXX() call
	 * will create a child of that entry, forming a new branch. Existing entries
	 * are not modified or deleted.
	 */
	branch(branchFromId: string): void {
		if (!this.byId.has(branchFromId)) {
			throw new Error(`Entry ${branchFromId} not found`);
		}
		this.leafId = branchFromId;
	}

	/**
	 * Reset the leaf pointer to null (before any entries).
	 * The next appendXXX() call will create a new root entry (parentId = null).
	 * Use this when navigating to re-edit the first user message.
	 */
	resetLeaf(): void {
		this.leafId = null;
	}

	/**
	 * Start a new branch with a summary of the abandoned path.
	 * Same as branch(), but also appends a branch_summary entry that captures
	 * context from the abandoned conversation path.
	 */
	branchWithSummary(
		branchFromId: string | null,
		summary: string,
		details?: unknown,
		fromHook?: boolean,
		usage?: Usage,
	): string {
		if (branchFromId !== null && !this.byId.has(branchFromId)) {
			throw new Error(`Entry ${branchFromId} not found`);
		}
		const fromId = this.leafId ?? "root";
		this.leafId = branchFromId;
		const entry = build.branchSummaryEntry(this._newEntryBase(branchFromId), fromId, summary, {
			details,
			fromHook,
			usage,
		});
		return this._append(entry).id;
	}

	/**
	 * Create a new session file containing only the path from root to the specified leaf.
	 * Useful for extracting a single conversation path from a branched session.
	 * Returns the new session file path, or undefined if not persisting.
	 */
	createBranchedSession(leafId: string): string | undefined {
		const previousSessionFile = this.sessionFile;
		const path = this.getBranch(leafId);
		if (path.length === 0) {
			throw new Error(`Entry ${leafId} not found`);
		}
		const entries = rebuildPathWithLabels(path, this.labelsById, this.labelTimestampsById);

		const newSessionId = createSessionId();
		const timestamp = new Date().toISOString();
		const newSessionFile = sessionFilePath(this.getSessionDir(), timestamp, newSessionId);

		const parentSession = this.persist ? previousSessionFile : undefined;
		const header = sessionHeader({ id: newSessionId, timestamp, cwd: this.cwd, parentSession });
		this.fileEntries = [header, ...entries];
		this.sessionId = newSessionId;
		if (this.persist) {
			// The branch writes a new file; keeping the source locked would block resuming it elsewhere.
			this.releaseWriteLock();
			this.sessionFile = newSessionFile;
		}
		this._resetFileState();
		this._buildIndex();
		if (this.persist) {
			// Use the same rule as _persist(): write now if the branched path already
			// has a conversation, otherwise let _persist() create the file later.
			if (hasConversation(this.fileEntries)) {
				this._rewriteFile();
				this.#file.flushed = true;
			} else {
				this.#file.flushed = false;
			}
		}
		if (this.fileEntries.length > 1) {
			this.#mirror.enqueuePending(this.fileEntries);
		}

		return this.persist ? newSessionFile : undefined;
	}

	/** Create a new session. */
	static create(cwd: string, sessionDir?: string, options?: NewSessionOptions): SessionManager {
		return new SessionManager({ cwd, customSessionDir: sessionDir, persist: true, newSessionOptions: options });
	}

	/** Open a specific session file. */
	static open(path: string, sessionDir?: string, cwdOverride?: string, options?: SessionOpenOptions): SessionManager {
		const target = resolveSessionOpen(path, cwdOverride);
		return new SessionManager({
			cwd: target.cwd,
			customSessionDir: sessionDir,
			sessionFile: target.path,
			persist: true,
			preloaded: target.preloaded,
			openOptions: options,
		});
	}

	/** Continue the most recent session, or create new if none. */
	static continueRecent(cwd: string, sessionDir?: string): SessionManager {
		return new SessionManager({
			cwd,
			customSessionDir: sessionDir,
			sessionFile: findRecentSessionFile(cwd, sessionDir),
			persist: true,
		});
	}

	/** Create an in-memory session (no file persistence), optionally from entries held outside the filesystem. */
	static inMemory(cwd: string = process.cwd(), options?: NewSessionOptions, entries?: FileEntry[]): SessionManager {
		return new SessionManager({ cwd, persist: false, newSessionOptions: options, entries });
	}

	/**
	 * Load a session from a pluggable `SessionStore` into an in-memory hydrated `SessionManager`,
	 * optionally attaching a `TranscriptMirrorBatcher` for subsequent writes.
	 */
	static async openFromStore(
		store: SessionStore,
		key: SessionKey,
		options?: SessionOpenFromStoreOptions,
	): Promise<SessionManager> {
		const { entries, cwd, sessionDir } = await loadStoreSession(store, key, options);
		const manager = new SessionManager({
			cwd,
			customSessionDir: sessionDir,
			persist: false,
			newSessionOptions: { id: key.sessionId },
			entries,
		});
		if (entries.length > 0) manager.#mirror.markMirrored(manager.fileEntries.length);
		if (options?.mirrorBatcher) manager.attachMirrorBatcher(options.mirrorBatcher, key);
		return manager;
	}

	/**
	 * List session summaries for `projectKey` from a pluggable `SessionStore`.
	 * Uses `listSessionSummaries()` when implemented, falling back to `listSessions()` + `load()` + `foldSessionSummary()`.
	 */
	static listFromStore(store: SessionStore, projectKey: string): Promise<SessionSummaryRecord[]> {
		return listSessionSummariesFromStore(store, projectKey);
	}

	/** Find sessions linked to a PR/MR URL, number, or branch query via `matchesPrRef`. */
	static findSessionsByPr(query: string | number, cwd?: string, sessionDir?: string): Promise<SessionInfo[]> {
		return findSessionInfosByPr(query, cwd, sessionDir);
	}

	/**
	 * Fork a session from another project directory into the current project.
	 * Creates a new session in the target cwd with the full history from the source session.
	 */
	static forkFrom(
		sourcePath: string,
		targetCwd: string,
		sessionDir?: string,
		options?: NewSessionOptions,
	): SessionManager {
		const forked = writeForkedSession(sourcePath, targetCwd, sessionDir, options);
		return new SessionManager({
			cwd: forked.cwd,
			customSessionDir: sessionDir,
			sessionFile: forked.file,
			persist: true,
		});
	}

	/** Find an exact session ID without loading transcript bodies. */
	static findById(cwd: string, id: string, sessionDir?: string): string | undefined {
		return findSessionFileById(cwd, id, sessionDir);
	}

	/** List all sessions for a directory. */
	static async list(
		cwd: string,
		sessionDir?: string,
		onProgress?: SessionListProgress,
		signal?: AbortSignal,
	): Promise<SessionInfo[]> {
		return listSessionInfos(cwd, sessionDir, onProgress, signal);
	}

	/** List all sessions across all project directories. */
	static async listAll(onProgress?: SessionListProgress, signal?: AbortSignal): Promise<SessionInfo[]>;
	static async listAll(
		sessionDir?: string,
		onProgress?: SessionListProgress,
		signal?: AbortSignal,
	): Promise<SessionInfo[]>;
	static async listAll(
		sessionDirOrOnProgress?: string | SessionListProgress,
		onProgressOrSignal?: SessionListProgress | AbortSignal,
		signal?: AbortSignal,
	): Promise<SessionInfo[]> {
		return listAllSessionInfos(sessionDirOrOnProgress, onProgressOrSignal, signal);
	}
}

installCwdFinders(SessionManager as unknown as FinderTarget); // nycode: K23
