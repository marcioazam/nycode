/** `setTimeout` runs a delay above this (about 24.8 days) after 1 ms, so a longer wait would end at once. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Wait `ms` (at most 2^31 - 1), or reject with the signal's reason as soon as it aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const onAbort = () => {
			clearTimeout(timeout);
			reject(signal.reason);
		};
		const timeout = setTimeout(
			() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			},
			Math.min(ms, MAX_TIMER_DELAY_MS),
		);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
