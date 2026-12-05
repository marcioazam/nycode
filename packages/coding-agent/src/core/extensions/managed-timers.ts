import type { ExtensionAPI } from "./types.ts";

/**
 * Lifecycle-managed timer collection for extensions.
 *
 * Calls `.unref?.()` on every timer so background polling never keeps the Node.js event loop
 * alive at exit, and clears all active timeouts and intervals automatically on `session_shutdown`.
 */
export class ManagedTimers {
	readonly #timeouts = new Set<ReturnType<typeof setTimeout>>();
	readonly #intervals = new Set<ReturnType<typeof setInterval>>();

	setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
		const handle = setTimeout(() => {
			this.#timeouts.delete(handle);
			callback();
		}, ms);
		handle.unref?.();
		this.#timeouts.add(handle);
		return handle;
	}

	setInterval(callback: () => void, ms: number): ReturnType<typeof setInterval> {
		const handle = setInterval(callback, ms);
		handle.unref?.();
		this.#intervals.add(handle);
		return handle;
	}

	clearTimeout(handle: ReturnType<typeof setTimeout> | undefined): void {
		if (handle === undefined) return;
		this.#timeouts.delete(handle);
		clearTimeout(handle);
	}

	clearInterval(handle: ReturnType<typeof setInterval> | undefined): void {
		if (handle === undefined) return;
		this.#intervals.delete(handle);
		clearInterval(handle);
	}

	clearAll(): void {
		for (const handle of this.#timeouts) clearTimeout(handle);
		for (const handle of this.#intervals) clearInterval(handle);
		this.#timeouts.clear();
		this.#intervals.clear();
	}

	get activeCount(): number {
		return this.#timeouts.size + this.#intervals.size;
	}
}

/** Create a `ManagedTimers` instance bound to `nycode`'s `session_shutdown` event. */
export function createManagedTimers(nycode?: Pick<ExtensionAPI, "on">): ManagedTimers {
	const timers = new ManagedTimers();
	nycode?.on("session_shutdown", () => {
		timers.clearAll();
	});
	return timers;
}
