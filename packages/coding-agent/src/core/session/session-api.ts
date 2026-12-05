import type { SessionManager } from "./session-manager.ts";

export type { PrRef } from "../worktree/manager.ts";
export { assertValidSessionId } from "./entries/entry-ids.ts";
export { migrateSessionEntries, parseSessionEntries } from "./entries/entry-parsing.ts";
// What session-manager.ts re-exports from the modules that define it (ADR-0039).
export type {
	BranchSummaryEntry,
	CompactionEntry,
	ContextEditableContent,
	ContextEditEntry,
	CustomEntry,
	CustomMessageEntry,
	FileEntry,
	LabelEntry,
	ModelChangeEntry,
	NewSessionOptions,
	ProjectedSessionEntry,
	SessionContext,
	SessionEntry,
	SessionEntryBase,
	SessionHeader,
	SessionInfo,
	SessionInfoEntry,
	SessionMessageEntry,
	SessionNameSource,
	SessionOpenOptions,
	SessionProjection,
	SessionTreeNode,
	ThinkingLevelChangeEntry,
	UsageEntry,
} from "./entries/entry-types.ts";
export { CURRENT_SESSION_VERSION } from "./entries/entry-types.ts";
export { SESSION_TITLE_MAX_BYTES, sanitizeSessionTitle } from "./entries/session-title.ts";
export { findMostRecentSession, loadEntriesFromFile } from "./file/entry-file.ts";
export { getDefaultSessionDir, getDefaultSessionDirPath } from "./file/session-dirs.ts";
export { removeStaleSessionLock, SessionLockError } from "./file/write-lock.ts";
export type { SessionListProgress } from "./listing/session-listing.ts";
export {
	buildContextEntries,
	buildSessionContext,
	buildSessionProjection,
	getLatestCompactionEntry,
	projectContextEntry,
	sessionEntryToContextMessages,
} from "./tree/context-projection.ts";

export type ReadonlySessionManager = Pick<
	SessionManager,
	| "getCwd"
	| "getSessionDir"
	| "getSessionId"
	| "getSessionFile"
	| "getLeafId"
	| "getLeafEntry"
	| "getEntry"
	| "getLabel"
	| "getBranch"
	| "buildContextEntries"
	| "buildSessionProjection"
	| "getHeader"
	| "getEntries"
	| "getTree"
	| "getSessionName"
	| "getSessionNameSource"
>;
