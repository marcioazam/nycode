import type { FileEntry } from "../entries/entry-types.ts";
import type { TranscriptMirrorBatcher } from "./mirror-batcher.ts";
import type { SessionKey, SessionWritesLostEvent } from "./types.ts";

/**
 * A session's link to an asynchronous `TranscriptMirrorBatcher`: which of its entries were already handed to the
 * batcher, and who listens for lost writes. Holds no entries itself; the session passes them in.
 */
export class SessionMirror {
	#batcher: TranscriptMirrorBatcher | undefined;
	#key: SessionKey | undefined;
	#mirroredCount = 0;
	readonly #writesLostListeners = new Set<(event: SessionWritesLostEvent) => void>();

	/** Attach `batcher` and hand it every entry not mirrored yet (a session with only a header has none). */
	attach(batcher: TranscriptMirrorBatcher, key: SessionKey, entries: readonly FileEntry[]): void {
		this.#batcher = batcher;
		this.#key = {
			projectKey: key.projectKey,
			sessionId: key.sessionId,
			...(key.subpath !== undefined ? { subpath: key.subpath } : {}),
		};
		if (entries.length > 1) this.enqueuePending(entries);
	}

	/** The entries up to `count` already live in the store this session was loaded from. */
	markMirrored(count: number): void {
		this.#mirroredCount = count;
	}

	/** The session now writes another transcript: nothing of it is mirrored yet. */
	switchSession(sessionId: string): void {
		this.#mirroredCount = 0;
		if (this.#key) this.#key = { ...this.#key, sessionId };
	}

	/** Enqueue the entries added since the last call. */
	enqueuePending(entries: readonly FileEntry[]): void {
		if (!this.#batcher || !this.#key) return;
		if (this.#mirroredCount >= entries.length) return;
		const pending = entries.slice(this.#mirroredCount);
		this.#mirroredCount = entries.length;
		this.#batcher.enqueue(this.#key, pending);
	}

	/** Flush all buffered and in-flight writes on the attached batcher, if any. */
	async flush(): Promise<void> {
		if (!this.#batcher || !this.#key) return;
		await this.#batcher.flush(this.#key);
	}

	onWritesLost(listener: (event: SessionWritesLostEvent) => void): () => void {
		this.#writesLostListeners.add(listener);
		return () => {
			this.#writesLostListeners.delete(listener);
		};
	}

	notifyWritesLost(event: SessionWritesLostEvent): void {
		for (const listener of this.#writesLostListeners) listener(event);
	}
}
