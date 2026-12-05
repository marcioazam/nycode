import { generateId } from "./entry-ids.ts";
import {
	type CompactionEntry,
	CURRENT_SESSION_VERSION,
	type FileEntry,
	type SessionHeader,
	type SessionMessageEntry,
} from "./entry-types.ts";

/** Migrate v1 → v2: add id/parentId tree structure. Mutates in place. */
function migrateV1ToV2(entries: FileEntry[]): void {
	const ids = new Set<string>();
	let prevId: string | null = null;

	for (const entry of entries) {
		if (entry.type === "session") {
			entry.version = 2;
			continue;
		}

		entry.id = generateId(ids);
		ids.add(entry.id);
		entry.parentId = prevId;
		prevId = entry.id;

		// Convert firstKeptEntryIndex to firstKeptEntryId for compaction
		if (entry.type === "compaction") {
			const comp = entry as CompactionEntry & { firstKeptEntryIndex?: number };
			if (typeof comp.firstKeptEntryIndex === "number") {
				const targetEntry = entries[comp.firstKeptEntryIndex];
				if (targetEntry && targetEntry.type !== "session") {
					comp.firstKeptEntryId = targetEntry.id;
				}
				delete comp.firstKeptEntryIndex;
			}
		}
	}
}

/** Migrate v2 → v3: rename hookMessage role to custom. Mutates in place. */
function migrateV2ToV3(entries: FileEntry[]): void {
	for (const entry of entries) {
		if (entry.type === "session") {
			entry.version = 3;
			continue;
		}

		// Update message entries with hookMessage role
		if (entry.type === "message") {
			const msgEntry = entry as SessionMessageEntry;
			if (msgEntry.message && (msgEntry.message as { role: string }).role === "hookMessage") {
				(msgEntry.message as { role: string }).role = "custom";
			}
		}
	}
}

export function validateSessionHeaderVersion(header: SessionHeader | undefined, source?: string): number {
	if (!header || header.version === undefined) return 1;
	const raw = header.version;
	const target = source ?? header.id;
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
		throw new Error(`Invalid session format version ${String(raw)} in ${target}`);
	}
	if (raw > CURRENT_SESSION_VERSION) {
		throw new Error(
			`Unsupported future session format v${raw} (max supported: v${CURRENT_SESSION_VERSION}) in ${target}`,
		);
	}
	return raw;
}

/**
 * Run all necessary migrations to bring entries to current version.
 * Mutates entries in place. Returns the original version if migrated, or null if already current.
 */
export function migrateToCurrentVersion(entries: FileEntry[], source?: string): number | null {
	const header = entries.find((e) => e.type === "session");
	const version = validateSessionHeaderVersion(header, source);

	if (version === CURRENT_SESSION_VERSION) return null;

	if (version < 2) migrateV1ToV2(entries);
	if (version < 3) migrateV2ToV3(entries);

	return version;
}

/** Exported for testing */
export function migrateSessionEntries(entries: FileEntry[]): void {
	migrateToCurrentVersion(entries);
}

/**
 * Parse one JSONL line. Null for blank or malformed text and for any JSON value that is not an object with a string
 * `type`: a bare `123`, `"x"` or `[]` is not an entry and must never reach the entry index.
 */
export function parseSessionEntryLine(line: string): FileEntry | null {
	if (!line.trim()) return null;
	try {
		// Trust boundary: `JSON.parse` yields `any`; the shape is checked before the value is used as an entry.
		const parsed = JSON.parse(line);
		if (typeof parsed !== "object" || parsed === null || typeof parsed.type !== "string") return null;
		// A message entry without a usable message object crashes `hasConversation` and the usage totals
		// on `entry.message.role` later, so it is dropped here.
		if (parsed.type === "message") {
			const message = parsed.message;
			if (typeof message !== "object" || message === null || typeof message.role !== "string") return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

/** Exported for compaction.test.ts and the file store. */
export function parseSessionEntries(content: string): FileEntry[] {
	const entries: FileEntry[] = [];
	for (const line of content.split("\n")) {
		const entry = parseSessionEntryLine(line);
		if (entry) entries.push(entry);
	}
	return entries;
}

/**
 * Drop entries without a string `id` once migrations ran (v1 entries only get theirs from the migration): an entry
 * without one would index under `undefined` and become the leaf of the tree. The header never has an id.
 */
export function retainIdentifiedEntries(entries: FileEntry[]): FileEntry[] {
	return entries.filter((entry) => entry.type === "session" || typeof entry.id === "string");
}
