// The announcement of a store's commits to its `onCommitted` listeners (slice 6a §3): once per microtask, however many
// commits it covers, never inside a commit.

/** The `onCommitted` listeners of a store, and whether an announcement is queued. */
export class CommitAnnouncer {
	readonly #lastSeq: () => number;
	readonly #listeners = new Map<(lastSeq: number) => void, (error: unknown) => void>();
	#queued = false;

	/** `lastSeq` reads the store's seq as of the moment an announcement runs. */
	constructor(lastSeq: () => number) {
		this.#lastSeq = lastSeq;
	}

	/** Registers `listener`, whose throw removes it and goes to `onError`; returns its removal. */
	add(listener: (lastSeq: number) => void, onError: (error: unknown) => void): () => void {
		this.#listeners.set(listener, onError);
		return () => this.#listeners.delete(listener);
	}

	/** Queues one announcement of the store's `lastSeq` in a microtask of its own; none while one is queued. */
	announce(): void {
		if (this.#queued || this.#listeners.size === 0) return;
		this.#queued = true;
		queueMicrotask(() => {
			this.#queued = false;
			const seq = this.#lastSeq();
			for (const [listener, onError] of [...this.#listeners]) {
				try {
					listener(seq);
				} catch (error) {
					this.#listeners.delete(listener);
					onError(error);
				}
			}
		});
	}
}
