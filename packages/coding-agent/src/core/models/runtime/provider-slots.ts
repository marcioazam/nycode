/** In-process FIFO limits on concurrent requests per provider (`maxInFlightRequests`). */
export class ProviderSlots {
	#limits = new Map<string, number>();
	readonly #slots = new Map<string, { active: number; queue: Array<() => void> }>();

	/** Configure per-provider (or `"*"` fallback) limits. Entries that are not positive safe integers are dropped. */
	setLimits(limits: Record<string, number> | undefined): void {
		this.#limits = new Map();
		for (const [key, limit] of Object.entries(limits ?? {})) {
			if (Number.isSafeInteger(limit) && limit >= 1) {
				this.#limits.set(key, limit);
			}
		}
	}

	#limitFor(providerId: string): number | undefined {
		return this.#limits.get(providerId) ?? this.#limits.get("*");
	}

	/**
	 * Acquire one FIFO concurrency slot for `providerId` when a limit is configured. Resolves with the release
	 * function. Rejects immediately on abort without leaking slots.
	 */
	acquire(providerId: string, signal?: AbortSignal): Promise<() => void> {
		const limit = this.#limitFor(providerId);
		if (limit === undefined) return Promise.resolve(() => {});
		signal?.throwIfAborted();

		const state = this.#slots.get(providerId) ?? { active: 0, queue: [] };
		this.#slots.set(providerId, state);

		const makeRelease = (): (() => void) => {
			let released = false;
			return () => {
				if (released) return;
				released = true;
				const current = this.#slots.get(providerId);
				if (!current) return;
				const next = current.queue.shift();
				if (next) {
					next();
				} else {
					current.active = Math.max(0, current.active - 1);
					if (current.active === 0) this.#slots.delete(providerId);
				}
			};
		};

		if (state.active < limit) {
			state.active += 1;
			return Promise.resolve(makeRelease());
		}

		return new Promise<() => void>((resolve, reject) => {
			const grant = () => {
				signal?.removeEventListener("abort", onAbort);
				resolve(makeRelease());
			};
			const onAbort = () => {
				const idx = state.queue.indexOf(grant);
				if (idx !== -1) state.queue.splice(idx, 1);
				reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			state.queue.push(grant);
		});
	}
}
