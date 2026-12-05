/**
 * Ring buffer for Emacs-style kill/yank operations.
 *
 * Tracks killed (deleted) text entries. Consecutive kills can accumulate
 * into a single entry. Supports yank (paste most recent) and yank-pop
 * (cycle through older entries).
 */
export class KillRing {
	private ring: string[] = [];
	private readonly maxEntries: number;

	/** @param maxEntries - Oldest kills are dropped past this many (Emacs `kill-ring-max` is 120). */
	constructor(maxEntries = 120) {
		this.maxEntries = maxEntries;
	}

	/**
	 * Add text to the kill ring.
	 *
	 * @param text - The killed text to add
	 * @param opts - Push options
	 * @param opts.prepend - If accumulating, prepend (backward deletion) or append (forward deletion)
	 * @param opts.accumulate - Merge with the most recent entry instead of creating a new one
	 */
	push(text: string, opts: { prepend: boolean; accumulate?: boolean }): void {
		if (!text) return;

		const last = this.ring.at(-1);
		if (opts.accumulate && last !== undefined) {
			this.ring[this.ring.length - 1] = opts.prepend ? text + last : last + text;
		} else {
			this.ring.push(text);
			if (this.ring.length > this.maxEntries) this.ring.shift();
		}
	}

	/** Get most recent entry without modifying the ring. */
	peek(): string | undefined {
		return this.ring.at(-1);
	}

	/** Move last entry to front (for yank-pop cycling). */
	rotate(): void {
		const last = this.ring.length > 1 ? this.ring.pop() : undefined;
		if (last !== undefined) this.ring.unshift(last);
	}

	get length(): number {
		return this.ring.length;
	}
}
