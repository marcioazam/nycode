import { existsSync } from "fs";
import { dirname } from "path";
import type { EntryByteLocation, FileEntry, LoadedSessionFile, SessionEntry } from "../entries/entry-types.ts";
import {
	appendEntryLine,
	createEntriesFile,
	rewriteEntriesFile,
	syncFileToDisk,
	terminateLastLine,
} from "./entry-file-writer.ts";
import { ensureSessionDir } from "./session-dirs.ts";
import { SessionLockHandle } from "./write-lock.ts";

/**
 * What a session knows about its file on disk: whether it exists yet, where every entry's line sits, how long the
 * file is, and the write lock. A session that does not persist (`persist: false`) never touches the file or the lock.
 */
export class SessionFileSync {
	readonly lock: SessionLockHandle;
	/** The file holds the session's entries: created by the first write, or loaded from disk. */
	flushed = false;
	locations = new Map<string, EntryByteLocation>();
	size = 0;
	readonly #persist: boolean;

	constructor(persist: boolean, exclusive: boolean) {
		this.#persist = persist;
		this.lock = new SessionLockHandle(exclusive);
	}

	/** Take (or share) the write lock for `file`; a file that cannot be locked for lack of permission is left unlocked. */
	acquire(file: string, sessionId: string): void {
		if (this.#persist) this.lock.acquire(file, sessionId, true);
	}

	/** Forget the byte map: the session now writes another file. */
	reset(): void {
		this.locations.clear();
		this.size = 0;
	}

	/**
	 * Adopt the byte map of a file just read. Reading never writes: a writer interrupted mid-line left no newline, and
	 * the first append of this session would join its line, so a session that writes (not readOnly) ends the line here,
	 * under the lock.
	 */
	adopt(file: string, loaded: LoadedSessionFile): void {
		const repair = loaded.missingFinalNewline && this.#persist;
		if (repair) terminateLastLine(file);
		this.locations = new Map(loaded.locations);
		this.size = loaded.fileByteSize + (repair ? 1 : 0);
	}

	/** Write `entry`: the first write creates the file with all of `entries`, later ones append one line. */
	write(file: string, entries: readonly FileEntry[], entry: SessionEntry, sessionId: string): void {
		if (!this.flushed) {
			ensureSessionDir(dirname(file));
			const written = createEntriesFile(file, entries);
			this.locations = written.locations;
			this.size = written.size;
			this.flushed = true;
			this.acquire(file, sessionId);
		} else {
			this.acquire(file, sessionId);
			const { byteOffset, byteLength, size } = appendEntryLine(file, entry, this.size);
			this.locations.set(entry.id, { byteOffset, byteLength });
			this.size = size;
		}
	}

	/** Replace the file with `entries`; the byte map of the new file takes over once the rename succeeded. */
	rewrite(file: string, entries: readonly FileEntry[], sessionId: string, backupFromVersion?: number): void {
		ensureSessionDir(dirname(file));
		this.acquire(file, sessionId);
		const written = rewriteEntriesFile(file, entries, backupFromVersion);
		this.locations = written.locations;
		this.size = written.size;
	}

	/** Synchronize the written entries to disk. */
	flush(file: string): void {
		if (this.#persist && this.flushed && existsSync(file)) syncFileToDisk(file);
	}
}
